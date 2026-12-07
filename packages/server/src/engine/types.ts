import type { BuzzOutcome, ErrorCode } from '@svoya/shared';

/** Источник серверного времени, мс. */
export interface Clock {
  now(): number;
}

/** Планировщик таймеров. Передаётся извне, чтобы тесты шли в виртуальном времени. */
export interface Scheduler {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** События движка для сетевого слоя. */
export type EngineEvent =
  /** Состояние изменилось: разослать снимки. */
  | { type: 'changed' }
  /** Открыть кнопки у перечисленных игроков в момент tOpen. */
  | { type: 'arm'; playerIds: string[]; questionId: string; tOpen: number; deadline: number | null }
  /** Итог нажатия для конкретного игрока. */
  | { type: 'buzzResult'; playerId: string; questionId: string; outcome: BuzzOutcome }
  /** Игрок удалён ведущим. */
  | { type: 'kicked'; playerId: string }
  /** Создана новая игра: прежние игроки должны войти заново. */
  | { type: 'gameCreated'; gameId: string }
  /** Ведущий отменил игру в лобби: её нужно удалить из базы, игроки выходят. */
  | { type: 'cancelled'; gameId: string }
  /** Игра завершена: итоги и журнал счёта можно сохранять. */
  | { type: 'finished'; gameId: string; results: PlayerResult[] };

export type Result<T = undefined> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const okVoid = (): Result => ({ ok: true, value: undefined });
export const fail = <T = undefined>(code: ErrorCode, message: string): Result<T> => ({ ok: false, code, message });

export type ScoreReason = 'correct' | 'wrong' | 'manual' | 'undo';

/** Запись журнала счёта (раздел 9): счёт игрока = сумма delta. */
export interface ScoreEvent {
  id: number;
  playerId: string;
  delta: number;
  reason: ScoreReason;
  /** Номинал вопроса для correct / wrong. */
  value: number | null;
  note: string | null;
  at: number;
  /** Для undo — id отменённого события. */
  undoes: number | null;
  /** Событие отменено событием с этим id. */
  undoneBy: number | null;
}

export interface PlayerResult {
  playerId: string;
  name: string;
  score: number;
  /** Место; при равенстве очков места делятся (1, 1, 3). */
  place: number;
}
