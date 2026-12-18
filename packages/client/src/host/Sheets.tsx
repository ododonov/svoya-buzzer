import { useEffect, useState } from 'react';
import { exportSummary, exportToSheet, hostPost, type SheetsCheck, type SheetsConfig, type SheetTarget } from './api';
import { Modal } from './SettingsForm';

const CHECK_LABELS: Record<SheetTarget, string> = {
  tournament: 'Таблица турнира',
  rating: 'Общая таблица рейтинга',
};

/**
 * Настройки выгрузки в Google Таблицы: ссылки на таблицу текущего турнира и общую
 * таблицу рейтинга, JSON-ключ сервисного аккаунта, от имени которого пишет программа.
 */
export function SheetsDialog({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<SheetsConfig | null>(null);
  const [tournamentUrl, setTournamentUrl] = useState('');
  const [ratingUrl, setRatingUrl] = useState('');
  /** Новый ключ из файла: undefined — не менять, null — удалить. */
  const [key, setKey] = useState<{ text: string; email: string } | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Результат проверки таблиц после сохранения; пока он с ошибками, окно не закрывается. */
  const [check, setCheck] = useState<SheetsCheck | null>(null);

  useEffect(() => {
    fetch('/api/sheets')
      .then(async (r) => {
        if (!r.ok) throw new Error(`Сервер ответил ${r.status}`);
        const c = (await r.json()) as SheetsConfig;
        setConfig(c);
        setTournamentUrl(c.tournamentUrl);
        setRatingUrl(c.ratingUrl);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const pickKey = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const text = await file.text();
    try {
      const parsed = JSON.parse(text) as { client_email?: unknown; private_key?: unknown };
      if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') throw new Error();
      setKey({ text, email: parsed.client_email });
    } catch {
      setError('В файле нет ключа сервисного аккаунта: нужен JSON-ключ, скачанный в Google Cloud.');
    }
  };

  // Сохранение, затем проверка таблиц по эталону: если что-то не так, окно остаётся открытым с причиной.
  const save = async () => {
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const r = await hostPost('/api/sheets', {
        tournamentUrl,
        ratingUrl,
        ...(key !== undefined && { serviceKey: key?.text ?? null }),
      });
      const saved = (await r.json()) as SheetsConfig;
      setConfig(saved);
      setKey(undefined);
      if (!saved.serviceEmail || (!saved.tournamentUrl && !saved.ratingUrl)) {
        onClose();
        return;
      }
      const result = (await (await hostPost('/api/sheets/check', {})).json()) as SheetsCheck;
      if (Object.values(result).every((c) => c.ok)) onClose();
      else setCheck(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const email = key === undefined ? config?.serviceEmail : key?.email;

  return (
    <Modal title="Google Таблицы" onClose={onClose}>
      {config === null && !error ? (
        <p className="muted">Загружаем настройки…</p>
      ) : (
        <div className="settings sheets-settings">
          <label className="sheets-field">
            <span>
              Таблица текущего турнира
              <small>сюда выгружаются любые игры; ссылку меняйте к каждому турниру</small>
            </span>
            <input
              value={tournamentUrl}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              onChange={(e) => setTournamentUrl(e.target.value)}
            />
          </label>
          <label className="sheets-field">
            <span>
              Общая таблица рейтинга
              <small>только рейтинговые игры; рейтинг считают формулы в самой таблице</small>
            </span>
            <input
              value={ratingUrl}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              onChange={(e) => setRatingUrl(e.target.value)}
            />
          </label>
          <p className="small muted">
            Программа пишет только в таблицы эталонного образца: в таблице дня — на лист «Экспорт приложения», в
            таблице рейтинга — на лист «Импорт». Структура проверяется при сохранении и перед каждой выгрузкой;
            если она другая, запись отменяется. Повторная выгрузка игры заменяет её строки.
          </p>

          <div className="sheets-field">
            <span>
              Сервисный аккаунт
              <small>JSON-ключ из Google Cloud, от имени которого программа пишет в таблицы</small>
            </span>
            {email ? (
              <p className="sheets-email">
                Откройте обе таблицы для <b>{email}</b> с правом редактора.{' '}
                <button type="button" className="link" onClick={() => void navigator.clipboard?.writeText(email)}>
                  Скопировать
                </button>
                <button type="button" className="link danger" onClick={() => setKey(null)}>
                  Удалить ключ
                </button>
              </p>
            ) : (
              <p className="small muted">Ключ не загружен.</p>
            )}
            <input type="file" accept=".json,application/json" onChange={(e) => void pickKey(e.target.files?.[0])} />
          </div>

          <details className="small">
            <summary>Как получить ключ</summary>
            <ol>
              <li>Откройте console.cloud.google.com, создайте проект (или выберите свой).</li>
              <li>В «APIs &amp; Services → Library» включите Google Sheets API.</li>
              <li>
                В «IAM &amp; Admin → Service Accounts» создайте сервисный аккаунт, затем в его «Keys» добавьте ключ
                типа JSON — скачается файл.
              </li>
              <li>Загрузите этот файл сюда и откройте обе таблицы для e-mail аккаунта с правом редактора.</li>
            </ol>
          </details>
        </div>
      )}
      {error && <p className="past-games-error">{error}</p>}
      {check && (
        <div className="sheets-check">
          <p className="small muted">Настройки сохранены. Проверка таблиц:</p>
          {(Object.entries(check) as [SheetTarget, { ok: boolean; message: string }][]).map(([t, c]) => (
            <p key={t} className={c.ok ? 'sheets-ok' : 'past-games-error'}>
              {c.ok ? '✓' : '✗'} {CHECK_LABELS[t]}: {c.message}
            </p>
          ))}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          {check ? 'Закрыть' : 'Отмена'}
        </button>
        <button type="button" className="primary" disabled={busy || config === null} onClick={() => void save()}>
          {busy ? 'Проверяем…' : check ? 'Сохранить и проверить снова' : 'Сохранить'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Кнопки выгрузки выбранных игр в таблицу турнира и в общую таблицу рейтинга.
 * `rated` — есть ли среди игр рейтинговые: иначе в общую таблицу выгружать нечего.
 */
export function SheetsExportButtons({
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
  const [busy, setBusy] = useState<SheetTarget | null>(null);

  const run = async (target: SheetTarget) => {
    setBusy(target);
    onStatus(null);
    try {
      onStatus({ ok: true, text: exportSummary(target, await exportToSheet(target, ids)) });
      onDone?.();
    } catch (e) {
      onStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <button type="button" disabled={ids.length === 0 || busy !== null} onClick={() => void run('tournament')}>
        {busy === 'tournament' ? 'Выгружаем…' : 'В таблицу турнира'}
      </button>
      <button
        type="button"
        disabled={ids.length === 0 || !rated || busy !== null}
        title={rated ? undefined : 'В общую таблицу выгружаются только рейтинговые игры'}
        onClick={() => void run('rating')}
      >
        {busy === 'rating' ? 'Выгружаем…' : 'В общий рейтинг'}
      </button>
    </>
  );
}
