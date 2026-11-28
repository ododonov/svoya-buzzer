import type { StoredResult } from './Storage';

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
  const lines = [['место', 'имя', 'счёт'], ...rows.map((r) => [r.place, r.name, r.score])];
  return BOM + lines.map((cols) => cols.map(field).join(';')).join('\r\n') + '\r\n';
}

/** Имя файла: дата и название игры без символов, запрещённых в Windows. */
export function csvFileName(title: string, finishedAt: number | null): string {
  const date = new Date(finishedAt ?? Date.now()).toISOString().slice(0, 10);
  const safe = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'игра';
  return `${date} ${safe}.csv`;
}
