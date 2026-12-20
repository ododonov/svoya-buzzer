import { useEffect, useState } from "react";
import {
  exportSummary,
  exportToRating,
  hostPost,
  saveBlob,
  type SheetsCheck,
  type SheetsConfig,
} from "./api";
import { Modal } from "./SettingsForm";

/** Метка файла настроек (как на сервере). */
const SETTINGS_FILE_TYPE = "svoya-buzzer-settings";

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
    if (
      typeof key?.client_email !== "string" ||
      typeof key.private_key !== "string"
    )
      return null;
    return {
      key: JSON.stringify(key),
      email: key.client_email,
      ...(settings &&
        typeof json.ratingUrl === "string" && { ratingUrl: json.ratingUrl }),
    };
  } catch {
    return null;
  }
}

/**
 * Настройки выгрузки в Google Таблицы: ссылка на общую таблицу рейтинга и JSON-ключ сервисного
 * аккаунта, от имени которого пишет программа. Администратор сохраняет их в файл настроек,
 * ведущий загружает этот файл — и ему не нужны ни Google Cloud, ни доступ к таблице.
 */
export function SheetsDialog({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<SheetsConfig | null>(null);
  const [ratingUrl, setRatingUrl] = useState("");
  /** Новый ключ из файла: undefined — не менять, null — удалить. */
  const [key, setKey] = useState<Picked | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Результат проверки таблицы после сохранения; пока он с ошибкой, окно не закрывается. */
  const [check, setCheck] = useState<SheetsCheck>(null);

  useEffect(() => {
    fetch("/api/sheets")
      .then(async (r) => {
        if (!r.ok) throw new Error(`Сервер ответил ${r.status}`);
        const c = (await r.json()) as SheetsConfig;
        setConfig(c);
        setRatingUrl(c.ratingUrl);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setNote(null);
    const picked = parsePicked(await file.text());
    if (!picked) {
      setError(
        "В файле нет ключа: нужен файл настроек программы или JSON-ключ, скачанный в Google Cloud.",
      );
      return;
    }
    setKey(picked);
    if (picked.ratingUrl !== undefined) {
      setRatingUrl(picked.ratingUrl);
      setNote(
        "Файл настроек прочитан: ключ и ссылка на таблицу рейтинга подставлены. Нажмите «Сохранить».",
      );
    }
  };

  // Сохранение, затем проверка таблицы по эталону: если что-то не так, окно остаётся открытым с причиной.
  const save = async () => {
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const r = await hostPost("/api/sheets", {
        ratingUrl,
        ...(key !== undefined && { serviceKey: key?.key ?? null }),
      });
      const saved = (await r.json()) as SheetsConfig;
      setConfig(saved);
      setKey(undefined);
      if (!saved.serviceEmail || !saved.ratingUrl) {
        onClose();
        return;
      }
      const result = (await (
        await hostPost("/api/sheets/check", {})
      ).json()) as SheetsCheck;
      if (!result || result.ok) onClose();
      else setCheck(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveSettingsFile = async () => {
    setError(null);
    try {
      const r = await hostPost("/api/sheets/settings-file", {});
      saveBlob(
        new Blob([JSON.stringify(await r.json(), null, 2)], {
          type: "application/json",
        }),
        "Своя игра — настройки.json",
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const email = key === undefined ? config?.serviceEmail : key?.email;
  // Файл настроек выдаётся по сохранённым настройкам — несохранённые правки в него не попадут.
  const canSaveFile =
    !!config?.serviceEmail &&
    !!config.ratingUrl &&
    key === undefined &&
    ratingUrl === config.ratingUrl;

  return (
    <Modal title="Google Таблицы" onClose={onClose}>
      {config === null && !error ? (
        <p className="muted">Загружаем настройки…</p>
      ) : (
        <div className="settings sheets-settings">
          <div className="sheets-field">
            <span>
              Файл настроек
              <small>
                получите его у администратора рейтинга — в нём ключ и ссылка на
                таблицу
              </small>
            </span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => void pickFile(e.target.files?.[0])}
            />
            {note && <p className="small sheets-ok">{note}</p>}
          </div>

          <label className="sheets-field">
            <span>
              Таблица рейтинга
              <small>
                сюда выгружаются рейтинговые игры; рейтинг Эло считают формулы в
                самой таблице
              </small>
            </span>
            <input
              value={ratingUrl}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              onChange={(e) => setRatingUrl(e.target.value)}
            />
          </label>

          <div className="sheets-field">
            <span>
              Сервисный аккаунт
              <small>от его имени программа пишет в таблицу</small>
            </span>
            {email ? (
              <p className="sheets-email">
                <b>{email}</b>{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => void navigator.clipboard?.writeText(email)}
                >
                  Скопировать
                </button>
                <button
                  type="button"
                  className="link danger"
                  onClick={() => setKey(null)}
                >
                  Удалить ключ
                </button>
              </p>
            ) : (
              <p className="small muted">
                Ключ не загружен. Без него можно играть — выгрузки в рейтинг не
                будет.
              </p>
            )}
          </div>

          <details className="small">
            <summary>Для администратора: ключ и файл настроек</summary>
            <ol>
              <li>
                Откройте console.cloud.google.com, создайте проект (или выберите
                свой).
              </li>
              <li>
                В «APIs &amp; Services → Library» включите Google Sheets API.
              </li>
              <li>
                В «IAM &amp; Admin → Service Accounts» создайте сервисный
                аккаунт, затем в его «Keys» добавьте ключ типа JSON — скачается
                файл.
              </li>
              <li>
                Загрузите этот файл выше, вставьте ссылку на таблицу рейтинга и
                откройте таблицу для e-mail аккаунта с правом редактора.
                Сохраните.
              </li>
              <li>
                Нажмите «Сохранить файл настроек» и передайте файл ведущим.
                Храните его как пароль: с ним можно писать в таблицу рейтинга.
                Отозвать доступ — удалить ключ в Google Cloud.
              </li>
            </ol>
            <button
              type="button"
              disabled={!canSaveFile}
              title={
                canSaveFile
                  ? undefined
                  : "Сначала сохраните ссылку на таблицу рейтинга и ключ"
              }
              onClick={() => void saveSettingsFile()}
            >
              Сохранить файл настроек
            </button>
          </details>
        </div>
      )}
      {error && <p className="past-games-error">{error}</p>}
      {check && (
        <div className="sheets-check">
          <p className="small muted">Настройки сохранены. Проверка таблицы:</p>
          <p className={check.ok ? "sheets-ok" : "past-games-error"}>
            {check.ok ? "✓" : "✗"} {check.message}
          </p>
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          {check ? "Закрыть" : "Отмена"}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || config === null}
          onClick={() => void save()}
        >
          {busy
            ? "Проверяем…"
            : check
              ? "Сохранить и проверить снова"
              : "Сохранить"}
        </button>
      </div>
    </Modal>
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
      disabled={ids.length === 0 || !rated || busy}
      title={
        rated
          ? undefined
          : "В таблицу рейтинга выгружаются только рейтинговые игры"
      }
      onClick={() => void run()}
    >
      {busy ? "Выгружаем…" : "В рейтинг"}
    </button>
  );
}
