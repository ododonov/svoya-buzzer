import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PlayerResult, ScoreEvent } from '../engine';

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
}

export interface StoredResult {
  place: number;
  name: string;
  score: number;
}

/** Строка общей выгрузки: итог игрока вместе с игрой. */
export interface StoredGameResult extends StoredResult {
  title: string;
  finishedAt: number;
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

  /** Список завершённых игр, новые сверху (экран «Игры»). */
  listFinished(limit = 50): GameSummary[] {
    const games = this.db
      .prepare(
        `SELECT id, title, created_at AS createdAt, finished_at AS finishedAt FROM games
         WHERE status = 'finished' ORDER BY finished_at DESC LIMIT ?`,
      )
      .all(limit) as { id: string; title: string; createdAt: number; finishedAt: number }[];
    const playersStmt = this.db.prepare(
      'SELECT name, final_score AS score, place FROM game_players WHERE game_id = ? ORDER BY place, name',
    );
    return games.map((g) => {
      const players = playersStmt.all(g.id) as { name: string; score: number; place: number }[];
      const winners = players.filter((p) => p.place === 1);
      return {
        ...g,
        players: players.length,
        winners: winners.map((p) => p.name),
        topScore: winners[0]?.score ?? null,
      };
    });
  }

  game(id: string): { title: string; finishedAt: number | null } | null {
    const row = this.db.prepare('SELECT title, finished_at AS finishedAt FROM games WHERE id = ?').get(id) as
      | { title: string; finishedAt: number | null }
      | undefined;
    return row ?? null;
  }

  results(gameId: string): StoredResult[] {
    return this.db
      .prepare('SELECT place, name, final_score AS score FROM game_players WHERE game_id = ? ORDER BY place, name')
      .all(gameId) as unknown as StoredResult[];
  }

  /** Итоги всех завершённых игр: по времени завершения, внутри игры — по месту. */
  allResults(): StoredGameResult[] {
    return this.db
      .prepare(
        `SELECT g.title AS title, g.finished_at AS finishedAt, p.place AS place, p.name AS name, p.final_score AS score
         FROM games g JOIN game_players p ON p.game_id = g.id
         WHERE g.status = 'finished'
         ORDER BY g.finished_at, g.id, p.place, p.name`,
      )
      .all() as unknown as StoredGameResult[];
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
