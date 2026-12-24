/** Токен ведущего: без него сервер не меняет данные по HTTP (выгрузка, удаление, настройки). */
export async function hostToken(): Promise<string> {
  const r = await fetch('/api/host-token');
  if (!r.ok) throw new Error('Нет доступа к токену ведущего');
  return ((await r.json()) as { token: string }).token;
}

/** POST с токеном ведущего; при ошибке — исключение с текстом от сервера. */
export async function hostPost(path: string, body: unknown): Promise<Response> {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-host-token': await hostToken() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(err?.error ?? `Сервер ответил ${r.status}`);
  }
  return r;
}

export interface SheetsConfig {
  ratingUrl: string;
  serviceEmail: string | null;
}

/** Проверка таблицы рейтинга по сохранённым настройкам; null — нет ссылки или ключа. */
export type SheetsCheck = {
  ok: boolean;
  message: string;
  /** Название таблицы в Google; null — прочитать не удалось. */
  title: string | null;
  problem: 'offline' | 'key' | 'api' | 'access' | 'notFound' | 'structure' | 'other' | null;
} | null;

export interface SheetsExportResult {
  games: number;
  rows: number;
  skipped: number;
  sheet: string;
}

/** Выгрузить игры в таблицу рейтинга (нерейтинговые сервер пропускает). */
export async function exportToRating(ids: string[]): Promise<SheetsExportResult> {
  const r = await hostPost('/api/sheets/export', { ids });
  return (await r.json()) as SheetsExportResult;
}

/** «Выгружено в таблицу рейтинга: игр 2, строк 12 (лист «Импорт»)». */
export function exportSummary(r: SheetsExportResult): string {
  const skipped = r.skipped > 0 ? `; нерейтинговых пропущено: ${r.skipped}` : '';
  return `Выгружено в таблицу рейтинга: игр ${r.games}, строк ${r.rows} (лист «${r.sheet}»)${skipped}`;
}

/** Скачать ответ сервера файлом с именем `name`. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
