import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** Последние копии хранятся все, даже если сделаны в один день. */
export const KEEP_LAST = 5;
/** Дальше — по одной, самой поздней, копии за день: столько последних дней с копиями. */
export const KEEP_DAYS = 30;

const NAME = /^svoya-(\d{4}-\d\d-\d\d)_\d\d-\d\d-\d\d\.db$/;

/** «svoya-2026-12-25_18-05-09.db» по местному времени: имена сортируются по дате. */
export function backupName(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
  return `svoya-${date}_${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}.db`;
}

/** Какие копии пора удалить. Чужие файлы в папке не трогаются. */
export function expiredBackups(files: readonly string[]): string[] {
  const copies = files.filter((f) => NAME.test(f)).sort().reverse();
  const days = new Set<string>();
  return copies.filter((f, i) => {
    const day = NAME.exec(f)![1]!;
    const latestOfDay = !days.has(day);
    days.add(day);
    return i >= KEEP_LAST && !(latestOfDay && days.size <= KEEP_DAYS);
  });
}

/**
 * Копия открытой базы в папку `dir`. VACUUM INTO пишет целостный файл вместе с тем, что
 * ещё лежит в журнале WAL, поэтому простое копирование svoya.db его не заменяет.
 * Сначала — во временный файл: оборванная копия не выдаст себя за готовую.
 */
export function backupDatabase(db: DatabaseSync, dir: string, at = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, backupName(at));
  const tmp = `${file}.tmp`;
  rmSync(tmp, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  for (const old of expiredBackups(readdirSync(dir))) {
    try {
      rmSync(join(dir, old), { force: true });
    } catch {
      // файл занят другой программой — удалим в следующий раз
    }
  }
  return file;
}
