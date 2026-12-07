import type { StoredGameResult, StoredResult } from './Storage';

const BOM = '﻿';

/** Экранирование поля CSV с разделителем «;». */
function field(value: string | number): string {
  const s = String(value);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV итогов (раздел 9): `место;имя;счёт`, UTF-8 с BOM и разделитель «;»,
 * чтобы файл открывался в русском Excel без настройки.
 */
export function resultsCsv(rows: readonly StoredResult[]): string {
  return table([['место', 'имя', 'счёт'], ...rows.map((r) => [r.place, r.name, r.score])]);
}

/** Все игры в одном файле: `дата;игра;место;имя;счёт`, дата — по часам ноутбука. */
export function allResultsCsv(rows: readonly StoredGameResult[]): string {
  return table([
    ['дата', 'игра', 'место', 'имя', 'счёт'],
    ...rows.map((r) => [localDateTime(r.finishedAt), r.title, r.place, r.name, r.score]),
  ]);
}

function table(lines: (string | number)[][]): string {
  return BOM + lines.map((cols) => cols.map(field).join(';')).join('\r\n') + '\r\n';
}

/** «2026-12-07 18:30» в местном времени — Excel узнаёт это как дату. */
export function localDateTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Имя файла: дата и название игры без символов, запрещённых в Windows. */
export function csvFileName(title: string, finishedAt: number | null): string {
  const date = new Date(finishedAt ?? Date.now()).toISOString().slice(0, 10);
  const safe = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'игра';
  return `${date} ${safe}.csv`;
}
