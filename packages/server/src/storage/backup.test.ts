import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupName, expiredBackups, KEEP_DAYS, KEEP_LAST } from './backup';
import { MIGRATIONS, Storage } from './Storage';

let dir: string;
let file: string;
let backupDir: string;
const meta = { id: '11111111-2222-3333-4444-555555555555', title: 'Пятница', settings: {} };
const results = [{ playerId: 'p1', name: 'Аня', score: 10, place: 1 }];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'svoya-копии-'));
  file = join(dir, 'svoya.db');
  backupDir = join(dir, 'backups');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('резервные копии', () => {
  it('новая база не копируется; следующий запуск делает копию, из которой открываются игры', () => {
    const first = new Storage(file, { backupDir });
    first.finish(meta, results, [], 1000);
    expect(() => readdirSync(backupDir)).toThrow();
    first.close();

    const second = new Storage(file, { backupDir });
    const [copy] = readdirSync(backupDir);
    second.deleteFinished([meta.id]);
    second.close();

    const restored = new Storage(join(backupDir, copy!));
    expect(restored.exportRows().map((r) => r.name)).toEqual(['Аня']);
    restored.close();
  });

  it('копия работающей базы содержит только что записанную игру', () => {
    const storage = new Storage(file, { backupDir });
    storage.finish(meta, results, [], 1000);
    const copy = new Storage(storage.backup()!);
    expect(copy.finishedIds()).toEqual([meta.id]);
    copy.close();
    storage.close();
  });

  it('неудачная копия не мешает запуску', () => {
    new Storage(file).close();
    writeFileSync(backupDir, 'файл на месте папки');
    const log: string[] = [];
    const storage = new Storage(file, { backupDir, log: (m) => log.push(m) });
    expect(log.join()).toContain('Не удалось сделать резервную копию');
    storage.close();
  });

  it('хранятся последние копии и по одной за день, чужие файлы не трогаются', () => {
    const files = ['svoya.db', 'заметки.txt'];
    for (let day = 0; day < 40; day++) {
      for (const hour of [10, 20]) files.push(backupName(new Date(2026, 0, 1 + day, hour)));
    }
    const expired = new Set(expiredBackups(files));
    const kept = files.filter((f) => !expired.has(f));
    expect(kept.slice(0, 2)).toEqual(['svoya.db', 'заметки.txt']);
    const copies = kept.slice(2).sort().reverse();
    expect(new Set(copies.map((f) => f.slice(0, 16))).size).toBe(KEEP_DAYS);
    // Из пяти последних две — утренние; у остальных дней осталась только вечерняя.
    expect(copies).toHaveLength(KEEP_DAYS + Math.floor(KEEP_LAST / 2));
    expect(copies.slice(KEEP_LAST).every((f) => f.includes('_20-'))).toBe(true);
  });
});

describe('версия схемы', () => {
  it('база версии 0.7.4 (без номера) получает номер, игры остаются', () => {
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]!);
    old.exec(`INSERT INTO games VALUES ('${meta.id}', 'Старая', '{}', 'finished', 1, 2)`);
    old.close();
    const storage = new Storage(file);
    expect(storage.schemaVersion()).toBe(MIGRATIONS.length);
    expect(storage.game(meta.id)?.title).toBe('Старая');
    storage.close();
  });

  it('шаг применяется один раз, а копия сделана до него', () => {
    new Storage(file).close();
    const migrations = [...MIGRATIONS, 'ALTER TABLE games ADD COLUMN extra TEXT'];
    for (let i = 0; i < 2; i++) {
      const s = new Storage(file, { migrations, ...(i === 0 ? { backupDir } : {}) });
      expect(s.schemaVersion()).toBe(migrations.length);
      s.close();
    }
    const copy = new DatabaseSync(join(backupDir, readdirSync(backupDir)[0]!));
    expect(copy.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    copy.close();
  });

  it('сломанный шаг откатывается целиком', () => {
    new Storage(file).close();
    const broken = [...MIGRATIONS, 'ALTER TABLE games ADD COLUMN extra TEXT; SELECT * FROM нет_такой;'];
    expect(() => new Storage(file, { migrations: broken })).toThrow();
    const storage = new Storage(file);
    expect(storage.schemaVersion()).toBe(MIGRATIONS.length);
    storage.close();
    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT 1 FROM pragma_table_info('games') WHERE name = 'extra'").get()).toBeUndefined();
    db.close();
  });

  it('базу более новой программы не открывает и не меняет', () => {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    expect(() => new Storage(file)).toThrow(/более новой версией/);
  });
});
