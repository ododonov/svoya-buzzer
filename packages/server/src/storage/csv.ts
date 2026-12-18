import type { ExportRow } from './Storage';

const BOM = '\ufeff';

/** Экранирование поля CSV с разделителем «;». */
function field(value: string | number): string {
  const s = String(value);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const RESULTS_HEADER = ['game_id', 'дата', 'игра', 'игроков', 'место', 'игрок', 'счёт', 'счёт без минусов'];

/**
 * CSV итогов (раздел 9): одна строка — игрок в игре. UTF-8 с BOM и разделитель «;» —
 * файл открывается в русском Excel без настройки, а оттуда копируется в Google Таблицы
 * уже по колонкам. Дата ГГГГ-ММ-ДД Excel узнаёт как дату. Одна игра и все игры
 * выгружаются в одном формате, чтобы их можно было дописывать в один лист;
 * game_id помогает найти дубли при повторной загрузке.
 */
export function resultsCsv(rows: readonly ExportRow[]): string {
  return table([
    RESULTS_HEADER,
    ...rows.map((r) => [r.gameId, localDate(r.finishedAt), r.title, r.players, r.place, r.name, r.score, r.plusScore]),
  ]);
}

function table(lines: (string | number)[][]): string {
  return BOM + lines.map((cols) => cols.map(field).join(';')).join('\r\n') + '\r\n';
}

/** «2026-12-07» в местном времени — Excel и Google Таблицы узнают это как дату. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Имя файла: дата и название игры без символов, запрещённых в Windows. */
export function csvFileName(title: string, finishedAt: number | null): string {
  const date = localDate(finishedAt ?? Date.now());
  const safe = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'игра';
  return `${date} ${safe}.csv`;
}
