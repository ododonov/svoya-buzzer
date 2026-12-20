import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PlayerResult, ScoreEvent } from '../engine';
import { localDate } from './csv';

export interface GameMeta {
  id: string;
  title: string;
  settings: unknown;
}

export interface GameSummary {
  id: string;
  title: string;
  createdAt: number;
  finishedAt: number;
  players: number;
  /** Имена занявших первое место (при равенстве очков — несколько). */
  winners: string[];
  topScore: number | null;
  /** Все игроки по местам: счёт и счёт без минусов. */
  results: { place: number; name: string; score: number; plusScore: number }[];
  /** Рейтинговая игра (настройка `rated`). */
  rated: boolean;
  /** Выгружена ли игра в таблицу рейтинга, ссылка на которую указана сейчас. */
  exported: boolean;
}

/** Игровой день в списке прошлых игр: дата (ГГГГ-ММ-ДД, местное время) и его игры. */
export interface GameDay {
  date: string;
  ids: string[];
}

/** Выгрузки в таблицу рейтинга помечаются этим назначением (прежде была ещё таблица турнира). */
const RATING_TARGET = 'rating';

/**
 * Строка выгрузки итогов: один игрок в одной завершённой игре.
 * `plusScore` — счёт без минусов: финальный счёт без штрафов за неверные ответы
 * (отменённые ведущим штрафы не учитываются, ручные правки входят в оба счёта).
 */
export interface ExportRow {
  gameId: string;
  title: string;
  finishedAt: number;
  players: number;
  place: number;
  name: string;
  score: number;
  plusScore: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  settings TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'finished')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS game_players (
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  final_score INTEGER NOT NULL,
  place INTEGER NOT NULL,
  PRIMARY KEY (game_id, player_id)
);
CREATE TABLE IF NOT EXISTS score_events (
  game_id TEXT NOT NULL REFERENCES games(id),
  id INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  value INTEGER,
  note TEXT,
  undoes INTEGER,
  PRIMARY KEY (game_id, id)
);
CREATE TABLE IF NOT EXISTS snapshots (
  game_id TEXT PRIMARY KEY REFERENCES games(id),
  state TEXT NOT NULL,
  version INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sheet_exports (
  game_id TEXT NOT NULL REFERENCES games(id),
  target TEXT NOT NULL,
  spreadsheet_id TEXT NOT NULL,
  exported_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, target, spreadsheet_id)
);
`;

/**
 * Хранилище (раздел 9): один файл SQLite. Используется встроенный node:sqlite —
 * без нативных зависимостей, что упрощает упаковку в один исполняемый файл.
 */
export class Storage {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }

  /** Создать или обновить запись об активной игре вместе со снимком состояния (N5). */
  saveActive(meta: GameMeta, state: unknown, version: number, now = Date.now()): void {
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO games (id, title, settings, status, created_at) VALUES (?, ?, ?, 'active', ?)
           ON CONFLICT(id) DO UPDATE SET title = excluded.title, settings = excluded.settings`,
        )
        .run(meta.id, meta.title, JSON.stringify(meta.settings), now);
      this.db
        .prepare(
          `INSERT INTO snapshots (game_id, state, version, saved_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(game_id) DO UPDATE SET state = excluded.state, version = excluded.version, saved_at = excluded.saved_at`,
        )
        .run(meta.id, JSON.stringify(state), version, now);
    });
  }

  /** Последняя незавершённая игра со снимком — для восстановления после перезапуска. */
  loadActive(): { gameId: string; state: unknown } | null {
    const row = this.db
      .prepare(
        `SELECT s.game_id AS gameId, s.state AS state FROM snapshots s
         JOIN games g ON g.id = s.game_id
         WHERE g.status = 'active' ORDER BY g.created_at DESC LIMIT 1`,
      )
      .get() as { gameId: string; state: string } | undefined;
    return row ? { gameId: row.gameId, state: JSON.parse(row.state) as unknown } : null;
  }

  /** Завершение игры: итоги и журнал счёта в постоянные таблицы, снимок больше не нужен. */
  finish(meta: GameMeta, results: PlayerResult[], events: readonly ScoreEvent[], now = Date.now()): void {
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO games (id, title, settings, status, created_at, finished_at) VALUES (?, ?, ?, 'finished', ?, ?)
           ON CONFLICT(id) DO UPDATE SET status = 'finished', finished_at = excluded.finished_at,
             title = excluded.title, settings = excluded.settings`,
        )
        .run(meta.id, meta.title, JSON.stringify(meta.settings), now, now);
      const insPlayer = this.db.prepare(
        `INSERT OR REPLACE INTO game_players (game_id, player_id, name, final_score, place) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const r of results) insPlayer.run(meta.id, r.playerId, r.name, r.score, r.place);
      const insEvent = this.db.prepare(
        `INSERT OR REPLACE INTO score_events (game_id, id, player_id, delta, reason, value, note, undoes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const e of events) insEvent.run(meta.id, e.id, e.playerId, e.delta, e.reason, e.value, e.note, e.undoes);
      this.db.prepare('DELETE FROM snapshots WHERE game_id = ?').run(meta.id);
    });
  }

  /** Удалить незавершённую игру вместе со снимком (ведущий отменил её в лобби). */
  deleteActive(gameId: string): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM snapshots WHERE game_id = ?').run(gameId);
      this.db.prepare('DELETE FROM score_events WHERE game_id = ?').run(gameId);
      this.db.prepare('DELETE FROM game_players WHERE game_id = ?').run(gameId);
      this.db.prepare(`DELETE FROM games WHERE id = ? AND status = 'active'`).run(gameId);
    });
  }

  /** Страница списка завершённых игр, новые сверху (экран «Прошлые игры»). */
  listFinished(limit = 20, offset = 0, ratingSheetId: string | null = null): GameSummary[] {
    const games = this.db
      .prepare(
        `SELECT id, title, created_at AS createdAt, finished_at AS finishedAt,
           COALESCE(json_extract(settings, '$.rated'), 0) AS rated FROM games
         WHERE status = 'finished' ORDER BY finished_at DESC, id LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as { id: string; title: string; createdAt: number; finishedAt: number; rated: number }[];
    const playersStmt = this.db.prepare(
      'SELECT name, final_score AS score, place FROM game_players WHERE game_id = ? ORDER BY place, name',
    );
    const exportedStmt = this.db.prepare(
      'SELECT 1 FROM sheet_exports WHERE game_id = ? AND target = ? AND spreadsheet_id = ?',
    );
    const exported = (id: string) =>
      ratingSheetId !== null && exportedStmt.get(id, RATING_TARGET, ratingSheetId) !== undefined;
    return games.map((g) => {
      const players = playersStmt.all(g.id) as { name: string; score: number; place: number }[];
      const winners = players.filter((p) => p.place === 1);
      return {
        ...g,
        rated: g.rated === 1,
        players: players.length,
        winners: winners.map((p) => p.name),
        topScore: winners[0]?.score ?? null,
        results: this.exportRows([g.id]).map(({ place, name, score, plusScore }) => ({ place, name, score, plusScore })),
        exported: exported(g.id),
      };
    });
  }

  /** Отметить завершённые игры рейтинговыми или нет (если ведущий забыл отметить при старте). */
  setRated(gameIds: readonly string[], rated: boolean): number {
    let changed = 0;
    this.tx(() => {
      const upd = this.db.prepare(
        `UPDATE games SET settings = json_set(settings, '$.rated', json(?)) WHERE id = ? AND status = 'finished'`,
      );
      for (const id of new Set(gameIds)) changed += Number(upd.run(rated ? 'true' : 'false', id).changes);
    });
    return changed;
  }

  /** Какие из игр рейтинговые (в порядке запроса). */
  ratedIds(gameIds: readonly string[]): string[] {
    const stmt = this.db.prepare(`SELECT COALESCE(json_extract(settings, '$.rated'), 0) AS rated FROM games WHERE id = ?`);
    return gameIds.filter((id) => (stmt.get(id) as { rated: number } | undefined)?.rated === 1);
  }

  /** Запомнить, что игры выгружены в таблицу рейтинга. */
  markExported(gameIds: readonly string[], spreadsheetId: string, now = Date.now()): void {
    this.tx(() => {
      const ins = this.db.prepare(
        `INSERT OR REPLACE INTO sheet_exports (game_id, target, spreadsheet_id, exported_at) VALUES (?, ?, ?, ?)`,
      );
      for (const id of new Set(gameIds)) ins.run(id, RATING_TARGET, spreadsheetId, now);
    });
  }

  /** Значение настройки программы (ссылки на таблицы, ключ сервисного аккаунта). */
  getConfig(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  /** Записать настройку; null — удалить. */
  setConfig(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM config WHERE key = ?').run(key);
    else
      this.db
        .prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, value);
  }

  /** Id всех завершённых игр в порядке списка — для «Выделить все» и подсчёта страниц. */
  finishedIds(): string[] {
    return (
      this.db.prepare(`SELECT id FROM games WHERE status = 'finished' ORDER BY finished_at DESC, id`).all() as {
        id: string;
      }[]
    ).map((r) => r.id);
  }

  /** Завершённые игры по дням (по местной дате завершения), новые дни и игры сверху. */
  finishedDays(): GameDay[] {
    const rows = this.db
      .prepare(`SELECT id, finished_at AS finishedAt FROM games WHERE status = 'finished' ORDER BY finished_at DESC, id`)
      .all() as { id: string; finishedAt: number }[];
    const days: GameDay[] = [];
    for (const r of rows) {
      const date = localDate(r.finishedAt);
      if (days.at(-1)?.date === date) days.at(-1)!.ids.push(r.id);
      else days.push({ date, ids: [r.id] });
    }
    return days;
  }

  /** Итоги всех завершённых игр дня (ГГГГ-ММ-ДД): для очков дня и жеребьёвки. */
  dayResults(date: string): ExportRow[] {
    const ids = this.finishedDays().find((d) => d.date === date)?.ids ?? [];
    return ids.length === 0 ? [] : this.exportRows(ids);
  }

  /** Имена всех, кто играл в завершённых играх этого дня (ГГГГ-ММ-ДД), без повторов. */
  dayPlayerNames(date: string): string[] {
    const ids = this.finishedDays().find((d) => d.date === date)?.ids ?? [];
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare('SELECT DISTINCT name FROM game_players WHERE game_id IN (SELECT value FROM json_each(?)) ORDER BY name')
      .all(JSON.stringify(ids)) as { name: string }[];
    return rows.map((r) => r.name);
  }

  /** Удалить завершённые игры вместе с итогами и журналом счёта; незавершённые не трогаются. */
  deleteFinished(gameIds: readonly string[]): number {
    let deleted = 0;
    this.tx(() => {
      const finished = this.db.prepare(`SELECT 1 FROM games WHERE id = ? AND status = 'finished'`);
      const delEvents = this.db.prepare('DELETE FROM score_events WHERE game_id = ?');
      const delExports = this.db.prepare('DELETE FROM sheet_exports WHERE game_id = ?');
      const delPlayers = this.db.prepare('DELETE FROM game_players WHERE game_id = ?');
      const delGame = this.db.prepare('DELETE FROM games WHERE id = ?');
      for (const id of new Set(gameIds)) {
        if (!finished.get(id)) continue;
        delEvents.run(id);
        delExports.run(id);
        delPlayers.run(id);
        delGame.run(id);
        deleted++;
      }
    });
    return deleted;
  }

  game(id: string): { title: string; finishedAt: number | null } | null {
    const row = this.db.prepare('SELECT title, finished_at AS finishedAt FROM games WHERE id = ?').get(id) as
      | { title: string; finishedAt: number | null }
      | undefined;
    return row ?? null;
  }

  /**
   * Итоги для выгрузки: выбранных игр или всех завершённых — по времени завершения,
   * внутри игры по месту. Счёт без минусов считается по журналу счёта, поэтому
   * он есть и у игр, сыгранных до появления этой колонки.
   */
  exportRows(gameIds?: readonly string[]): ExportRow[] {
    return this.db
      .prepare(
        `SELECT g.id AS gameId, g.title AS title, g.finished_at AS finishedAt,
           (SELECT COUNT(*) FROM game_players c WHERE c.game_id = g.id) AS players,
           p.place AS place, p.name AS name, p.final_score AS score,
           p.final_score - COALESCE((
             SELECT SUM(e.delta) FROM score_events e
             WHERE e.game_id = p.game_id AND e.player_id = p.player_id AND e.reason = 'wrong'
               AND NOT EXISTS (SELECT 1 FROM score_events u WHERE u.game_id = e.game_id AND u.undoes = e.id)
           ), 0) AS plusScore
         FROM games g JOIN game_players p ON p.game_id = g.id
         WHERE g.status = 'finished' AND (? IS NULL OR g.id IN (SELECT value FROM json_each(?)))
         ORDER BY g.finished_at, g.id, p.place, p.name`,
      )
      .all(...(gameIds ? [1, JSON.stringify(gameIds)] : [null, null])) as unknown as ExportRow[];
  }

  close(): void {
    this.db.close();
  }

  private tx(fn: () => void): void {
    this.db.exec('BEGIN');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}
