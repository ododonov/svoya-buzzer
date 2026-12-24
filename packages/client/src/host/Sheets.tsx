import { useCallback, useEffect, useRef, useState } from 'react';
import { exportSummary, exportToRating, hostPost, saveBlob, type SheetsCheck, type SheetsConfig } from './api';
import { Modal } from './SettingsForm';

/** Метка файла настроек (как на сервере). */
const SETTINGS_FILE_TYPE = 'svoya-buzzer-settings';

/** Что нашлось в выбранном файле: ключ Google или файл настроек (ключ и ссылка на рейтинг). */
type Picked = { key: string; email: string; ratingUrl?: string };

/** Разобрать файл: файл настроек программы или JSON-ключ сервисного аккаунта из Google Cloud. */
function parsePicked(text: string): Picked | null {
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const settings = json.type === SETTINGS_FILE_TYPE;
    const key = (settings ? json.serviceKey : json) as {
      client_email?: unknown;
      private_key?: unknown;
    } | null;
    if (typeof key?.client_email !== 'string' || typeof key.private_key !== 'string') return null;
    return {
      key: JSON.stringify(key),
      email: key.client_email,
      ...(settings && typeof json.ratingUrl === 'string' && { ratingUrl: json.ratingUrl }),
    };
  } catch {
    return null;
  }
}

/** Id таблицы из ссылки (как на сервере). */
const sheetId = (url: string) => /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(url)?.[1] ?? null;

type Failed = Exclude<SheetsCheck, null>;

/** Заголовок и подсказка, что делать, — по виду неудачи. */
function describe(check: Failed): { title: string; hint: string } {
  switch (check.problem) {
    case 'offline':
      return { title: 'Нет связи с Google', hint: 'Подключите ноутбук к интернету. Настройки сохранены.' };
    case 'access':
      return {
        title: 'Нет доступа к таблице',
        hint: 'Откройте таблицу для адреса программы с правом «Редактор». Адрес — ниже, в разделе для администратора.',
      };
    case 'notFound':
      return { title: 'Таблица не найдена', hint: 'Проверьте ссылку ниже, в разделе для администратора.' };
    case 'key':
      return { title: 'Google не принял ключ', hint: check.message };
    case 'structure':
      return { title: 'Таблица не подходит для выгрузки', hint: check.message };
    default:
      return { title: 'Проверить таблицу не удалось', hint: check.message };
  }
}

/** Причины, которые чинятся в разделе администратора, — его сразу раскрываем. */
const ADMIN_PROBLEMS = ['access', 'notFound'];

/**
 * Окно «Google Таблицы»: сверху — есть ли связь с таблицей рейтинга (проверяется при каждом
 * открытии), ниже — какая таблица подключена и загружен ли файл настроек. Файл применяется сразу
 * после выбора. Ссылка, адрес сервисного аккаунта и выпуск файла для ведущих — в разделе
 * администратора: обычному ведущему они не нужны.
 */
export function SheetsDialog({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<SheetsConfig | null>(null);
  const [check, setCheck] = useState<SheetsCheck>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ratingUrl, setRatingUrl] = useState('');
  const [adminOpen, setAdminOpen] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Номер последней проверки: ответ по прежним настройкам не должен затереть новый. */
  const checkNo = useRef(0);

  const runCheck = useCallback(async () => {
    const no = ++checkNo.current;
    setChecking(true);
    setError(null);
    try {
      const result = (await (await hostPost('/api/sheets/check', {})).json()) as SheetsCheck;
      if (no !== checkNo.current) return;
      setCheck(result);
      setCheckedAt(new Date().toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' }));
      if (result?.problem && ADMIN_PROBLEMS.includes(result.problem)) setAdminOpen(true);
    } catch (e) {
      if (no !== checkNo.current) return;
      setCheck(null);
      setError((e as Error).message);
    } finally {
      if (no === checkNo.current) setChecking(false);
    }
  }, []);

  const applyConfig = useCallback(
    (c: SheetsConfig) => {
      setConfig(c);
      setRatingUrl(c.ratingUrl);
      setCheck(null);
      setCopied(null);
      if (c.serviceEmail && c.ratingUrl) {
        void runCheck();
      } else {
        checkNo.current++;
        setChecking(false);
        // Ключ есть, а ссылки нет (или наоборот) — настраивает администратор.
        if (c.serviceEmail || c.ratingUrl) setAdminOpen(true);
      }
    },
    [runCheck],
  );

  useEffect(() => {
    let alive = true;
    fetch('/api/sheets')
      .then(async (r) => {
        if (!r.ok) throw new Error(`Сервер ответил ${r.status}`);
        const c = (await r.json()) as SheetsConfig;
        if (alive) applyConfig(c);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [applyConfig]);

  /** Сохранить изменения и сразу проверить связь. */
  const save = async (patch: { ratingUrl?: string; serviceKey?: string | null }) => {
    setBusy(true);
    setError(null);
    try {
      applyConfig((await (await hostPost('/api/sheets', patch)).json()) as SheetsConfig);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pickFile = async (file: File | undefined) => {
    if (!file || !config) return;
    setError(null);
    const picked = parsePicked(await file.text());
    if (!picked) {
      setError('Это не файл настроек: в нём нет ключа. Попросите файл у администратора рейтинга.');
      return;
    }
    const current = sheetId(config.ratingUrl);
    if (picked.ratingUrl && current && sheetId(picked.ratingUrl) !== current) {
      const name = check?.title ? ` («${check.title}»)` : '';
      if (!window.confirm(`В файле указана другая таблица рейтинга. Подключить её вместо текущей${name}?`)) return;
    }
    await save({ serviceKey: picked.key, ...(picked.ratingUrl && { ratingUrl: picked.ratingUrl }) });
  };

  const disconnect = () => {
    if (
      window.confirm(
        'Отключить таблицу рейтинга?\n\nКлюч и ссылка удалятся с этого ноутбука, выгрузки в рейтинг не будет, пока вы снова не загрузите файл настроек. Игры и сама таблица останутся.',
      )
    ) {
      void save({ ratingUrl: '', serviceKey: null });
    }
  };

  const copyEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };

  const saveSettingsFile = async () => {
    setError(null);
    try {
      const r = await hostPost('/api/sheets/settings-file', {});
      saveBlob(
        new Blob([JSON.stringify(await r.json(), null, 2)], {
          type: 'application/json',
        }),
        'Своя игра — настройки.json',
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const email = config?.serviceEmail ?? null;
  const connected = !!email && !!config?.ratingUrl;
  const tableId = sheetId(config?.ratingUrl ?? '');

  return (
    <Modal title="Google Таблицы" onClose={onClose}>
      {config === null ? (
        !error && <p className="muted">Загружаем настройки…</p>
      ) : (
        <div className="sheets-settings">
          <SheetsStatus
            config={config}
            check={check}
            checking={checking}
            checkedAt={checkedAt}
            busy={busy}
            onCheck={() => void runCheck()}
          />

          {tableId && (
            <div className="sheets-row">
              <div>
                <small>Таблица рейтинга</small>
                <p>{check?.title ?? (checking ? 'Читаем название…' : 'Ссылка указана, название прочитать не удалось')}</p>
              </div>
              {/* Адрес собираем из id: ссылка из файла могла вести куда угодно. */}
              <a
                className="button small"
                href={`https://docs.google.com/spreadsheets/d/${tableId}/edit`}
                target="_blank"
                rel="noreferrer"
              >
                Открыть ↗
              </a>
            </div>
          )}

          <div className="sheets-row">
            <div>
              <small>Файл настроек</small>
              <p>
                {email ? (
                  <>
                    <span className="sheets-ok">✓</span> {connected ? 'Загружен' : 'Ключ загружен'}, хранится на этом
                    ноутбуке
                  </>
                ) : (
                  'Загрузите файл от администратора рейтинга. Связь проверится сразу.'
                )}
              </p>
            </div>
            <button
              type="button"
              className={email ? 'small' : 'primary'}
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              {email ? 'Заменить файл' : 'Выбрать файл'}
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              accept=".json,application/json"
              aria-label="Файл настроек"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Чтобы тот же файл можно было выбрать ещё раз.
                e.target.value = '';
                void pickFile(file);
              }}
            />
          </div>

          <details className="sheets-admin" open={adminOpen} onToggle={(e) => setAdminOpen(e.currentTarget.open)}>
            <summary>Для администратора</summary>
            <form
              className="sheets-link"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ ratingUrl });
              }}
            >
              <label htmlFor="sheets-url">Ссылка на таблицу рейтинга</label>
              <input
                id="sheets-url"
                value={ratingUrl}
                placeholder="https://docs.google.com/spreadsheets/d/…"
                onChange={(e) => setRatingUrl(e.target.value)}
              />
              <button type="submit" disabled={busy || !ratingUrl.trim() || ratingUrl.trim() === config.ratingUrl}>
                Сохранить
              </button>
            </form>

            {email && (
              <div className="sheets-row">
                <div>
                  <small>Адрес программы: откройте ему доступ к таблице с правом «Редактор»</small>
                  <p className="sheets-email">{email}</p>
                  {copied === 'failed' && <small>Не удалось скопировать — выделите адрес и скопируйте вручную.</small>}
                </div>
                <button type="button" className="small" onClick={() => void copyEmail(email)}>
                  {copied === 'yes' ? '✓ Скопировано' : 'Скопировать'}
                </button>
              </div>
            )}

            {(email || config.ratingUrl) && (
              <div className="sheets-admin-actions">
                {connected && (
                  <button type="button" className="small" onClick={() => void saveSettingsFile()}>
                    Скачать файл для ведущих
                  </button>
                )}
                <button type="button" className="small danger" disabled={busy} onClick={disconnect}>
                  Отключить таблицу
                </button>
              </div>
            )}

            <details>
              <summary>Как подключить таблицу впервые</summary>
              <ol>
                <li>Откройте console.cloud.google.com, создайте проект (или выберите свой).</li>
                <li>В «APIs &amp; Services → Library» включите Google Sheets API.</li>
                <li>
                  В «IAM &amp; Admin → Service Accounts» создайте сервисный аккаунт, затем в его «Keys» добавьте ключ
                  типа JSON — скачается файл.
                </li>
                <li>Загрузите этот файл кнопкой выше, вставьте ссылку на таблицу рейтинга и сохраните её.</li>
                <li>В таблице откройте «Настройки доступа» и добавьте адрес программы редактором.</li>
                <li>
                  Скачайте файл для ведущих и передайте им. Храните его как пароль: с ним можно писать в таблицу.
                  Отозвать доступ — удалить ключ в Google Cloud.
                </li>
              </ol>
            </details>
          </details>
        </div>
      )}
      {error && (
        <p className="past-games-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

/** Главная строка окна: есть ли связь с таблицей, и если нет — что сделать. */
function SheetsStatus({
  config,
  check,
  checking,
  checkedAt,
  busy,
  onCheck,
}: {
  config: SheetsConfig;
  check: SheetsCheck;
  checking: boolean;
  checkedAt: string | null;
  busy: boolean;
  onCheck: () => void;
}) {
  const connected = !!config.serviceEmail && !!config.ratingUrl;
  let kind = 'idle';
  let title = 'Таблица не подключена';
  let hint = 'Играть можно, но выгрузки в рейтинг не будет.';
  if (config.serviceEmail && !config.ratingUrl) hint = 'Ключ загружен. Осталось указать ссылку на таблицу рейтинга.';
  else if (!config.serviceEmail && config.ratingUrl) hint = 'Ссылка указана. Осталось загрузить файл настроек с ключом.';
  else if (connected && checking) {
    title = 'Проверяем связь с таблицей…';
    hint = 'Обычно это занимает пару секунд.';
  } else if (connected && check?.ok) {
    kind = 'ok';
    title = '✓ Связь с таблицей есть';
    hint = `Таблица открывается и подходит для выгрузки. Проверено в ${checkedAt}.`;
  } else if (connected && check) {
    kind = 'bad';
    ({ title, hint } = describe(check));
  } else if (connected) {
    title = 'Связь не проверена';
    hint = 'Нажмите «Проверить».';
  }
  return (
    <div className={`sheets-status is-${kind}`}>
      <div aria-live="polite" aria-atomic="true">
        <b>{title}</b>
        <p>{hint}</p>
      </div>
      {connected && (
        <button type="button" className="small" disabled={checking || busy} onClick={onCheck}>
          Проверить
        </button>
      )}
    </div>
  );
}

/**
 * Кнопка выгрузки выбранных игр в таблицу рейтинга.
 * `rated` — есть ли среди игр рейтинговые: иначе выгружать нечего.
 */
export function RatingExportButton({
  ids,
  rated,
  onDone,
  onStatus,
}: {
  ids: string[];
  rated: boolean;
  onDone?: () => void;
  onStatus: (s: { ok: boolean; text: string } | null) => void;
}) {
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    onStatus(null);
    try {
      onStatus({ ok: true, text: exportSummary(await exportToRating(ids)) });
      onDone?.();
    } catch (e) {
      onStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className="small"
      disabled={ids.length === 0 || !rated || busy}
      title={rated ? undefined : 'В таблицу рейтинга выгружаются только рейтинговые игры'}
      onClick={() => void run()}
    >
      {busy ? 'Выгружаем…' : 'В рейтинг'}
    </button>
  );
}
