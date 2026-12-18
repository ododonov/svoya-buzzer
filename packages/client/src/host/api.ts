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

export type SheetTarget = 'tournament' | 'rating';

export interface SheetsConfig {
  tournamentUrl: string;
  ratingUrl: string;
  serviceEmail: string | null;
}

/** Проверка структуры таблиц по сохранённым ссылкам. */
export type SheetsCheck = Partial<Record<SheetTarget, { ok: boolean; message: string }>>;

export interface SheetsExportResult {
  games: number;
  rows: number;
  skipped: number;
  sheet: string;
}

/** Выгрузить игры в таблицу турнира или в общую таблицу рейтинга. */
export async function exportToSheet(target: SheetTarget, ids: string[]): Promise<SheetsExportResult> {
  const r = await hostPost('/api/sheets/export', { target, ids });
  return (await r.json()) as SheetsExportResult;
}

export const SHEET_NAMES: Record<SheetTarget, string> = {
  tournament: 'таблицу турнира',
  rating: 'общую таблицу рейтинга',
};

/** «Выгружено в таблицу турнира: 2 игры, 12 строк (лист «Бои»)». */
export function exportSummary(target: SheetTarget, r: SheetsExportResult): string {
  const skipped = r.skipped > 0 ? `; нерейтинговых пропущено: ${r.skipped}` : '';
  return `Выгружено в ${SHEET_NAMES[target]}: игр ${r.games}, строк ${r.rows} (лист «${r.sheet}»)${skipped}`;
}
