import { z } from 'zod';
import { GameSettingsSchema, ValueSchema } from './settings';
import { WifiSchema } from './wifi';

/** Состояния игрового автомата (раздел 4). */
export const PhaseSchema = z.enum([
  'lobby', // LOBBY — подключение игроков
  'idle', // IDLE — между вопросами, выбор номинала
  'armed', // ARMED — кнопки открыты
  'collecting', // COLLECTING — окно сбора нажатий
  'answering', // ANSWERING — игрок отвечает
  'finished', // FINISHED — игра завершена
]);
export type Phase = z.infer<typeof PhaseSchema>;

export const PlayerIdSchema = z.string().min(1).max(64);

/** Строка протокола нажатий по текущему вопросу (F11). */
export const BuzzLogEntrySchema = z.object({
  playerId: PlayerIdSchema,
  /** Время реакции: метка − T_open, мс. */
  reactionMs: z.number(),
  /** Отставание от первого, мс (у первого 0). */
  lagMs: z.number(),
  /** Метка была заменена проверкой правдоподобия (5.3). */
  adjusted: z.boolean(),
});
export type BuzzLogEntry = z.infer<typeof BuzzLogEntrySchema>;

/** Игрок глазами ведущего (F3). */
export const HostPlayerSchema = z.object({
  id: PlayerIdSchema,
  name: z.string(),
  score: z.number().int(),
  connected: z.boolean(),
  /** Последний оценённый пинг, мс; null — ещё не измерен. */
  rttMs: z.number().nullable(),
  /** Уже отвечал на текущий вопрос (после «Неверно»). */
  answered: z.boolean(),
  /**
   * Итог игрока по текущему (или только что закрытому) вопросу: «плюсанулся» или
   * «минусанулся» и на сколько. Сбрасывается, когда открывается следующий вопрос.
   */
  outcome: z.object({ result: z.enum(['correct', 'wrong']), delta: z.number().int() }).nullable(),
});
export type HostPlayer = z.infer<typeof HostPlayerSchema>;
export type PlayerOutcome = NonNullable<HostPlayer['outcome']>;

/** Текущий вопрос; null между вопросами. */
export const QuestionViewSchema = z.object({
  /** Меняется при каждом открытии кнопок, в том числе после «Неверно». */
  questionId: z.string(),
  value: ValueSchema,
  /** Момент открытия кнопок в серверном времени, мс. */
  tOpen: z.number(),
  /**
   * Ведущий дочитал вопрос и нажал «Начать отсчёт». До этого кнопки уже активны,
   * но время на нажатие не ограничено.
   */
  countdownStarted: z.boolean(),
  /** Окончание отсчёта на нажатие; null — отсчёт не запущен или выключен. */
  buzzDeadline: z.number().nullable(),
  answeringPlayerId: PlayerIdSchema.nullable(),
  /** Окончание таймера на ответ; null — нет ответа или таймер выключен. */
  answerDeadline: z.number().nullable(),
  /** Таймер на ответ истёк: только сигнал, решение за ведущим (F7). */
  answerTimedOut: z.boolean(),
});
export type QuestionView = z.infer<typeof QuestionViewSchema>;

/** Итоги завершённых игр, которые не удалось записать в базу: они только в памяти сервера. */
export const UnsavedResultsSchema = z.object({
  games: z.array(z.object({ id: z.string(), title: z.string() })).min(1),
  /** Причина последней неудачи. */
  error: z.string(),
});
export type UnsavedResults = z.infer<typeof UnsavedResultsSchema>;

/** Полный снимок для пульта ведущего. */
export const HostViewSchema = z.object({
  role: z.literal('host'),
  version: z.number().int().nonnegative(),
  gameId: z.string().nullable(),
  title: z.string(),
  phase: PhaseSchema,
  settings: GameSettingsSchema,
  /** Выбранный номинал следующего вопроса. */
  value: ValueSchema.nullable(),
  players: z.array(HostPlayerSchema),
  question: QuestionViewSchema.nullable(),
  buzzLog: z.array(BuzzLogEntrySchema),
  canUndo: z.boolean(),
  /**
   * Игра восстановлена из снимка после перезапуска сервера (N5); вопрос, который шёл
   * в этот момент, сброшен. Флаг снимается при открытии следующего вопроса.
   */
  recovered: z.boolean(),
  /** Wi-Fi для QR-кода, если ведущий его сгенерировал (добавляет шлюз, в памяти сервера). */
  wifi: WifiSchema.nullable().optional(),
  /** Несохранённые итоги; null — всё в базе (добавляет шлюз). */
  unsaved: UnsavedResultsSchema.nullable().optional(),
});
export type HostView = z.infer<typeof HostViewSchema>;

/** Итоги игрового дня для табло: между боями и пока игра не создана. */
export const BoardDaySchema = z.object({
  /** ГГГГ-ММ-ДД по часам ноутбука. */
  date: z.string(),
  /** По очкам дня; пришедшие, но ещё не игравшие — в конце, без места. */
  players: z.array(
    z.object({
      place: z.number().int().nullable(),
      name: z.string(),
      games: z.number().int(),
      wins: z.number().int(),
      points: z.number(),
    }),
  ),
  /** Бои дня, новые сверху. */
  games: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      results: z.array(z.object({ place: z.number().int(), name: z.string(), score: z.number().int() })),
    }),
  ),
});
export type BoardDay = z.infer<typeof BoardDaySchema>;

/**
 * Снимок для табло на проекторе (/board, F14): только то, что видно всему залу —
 * без пингов игроков, настроек и служебных полей пульта.
 */
export const BoardViewSchema = z.object({
  role: z.literal('board'),
  version: z.number().int().nonnegative(),
  gameId: z.string().nullable(),
  title: z.string(),
  phase: PhaseSchema,
  /** Ссылка для QR-кода, выбранная на пульте; null — табло выберет адрес само. */
  joinUrl: z.string().nullable(),
  /** Wi-Fi для второго QR-кода «сначала подключитесь к сети»; null — не задан. */
  wifi: WifiSchema.nullable(),
  players: z.array(HostPlayerSchema.omit({ rttMs: true })),
  question: QuestionViewSchema.omit({ questionId: true, tOpen: true }).nullable(),
  buzzLog: z.array(BuzzLogEntrySchema.pick({ playerId: true, lagMs: true })),
  /** Итоги дня: только пока игры нет или она завершена, и сегодня уже были бои (добавляет шлюз). */
  day: BoardDaySchema.nullable().optional(),
});
export type BoardView = z.infer<typeof BoardViewSchema>;

/** Урезанный снимок для телефона игрока. */
export const PlayerViewSchema = z.object({
  role: z.literal('player'),
  version: z.number().int().nonnegative(),
  phase: PhaseSchema,
  me: z.object({
    id: PlayerIdSchema,
    name: z.string(),
    score: z.number().int(),
    answered: z.boolean(),
  }),
  value: ValueSchema.nullable(),
  questionId: z.string().nullable(),
  /**
   * Момент открытия кнопок, пока они открыты; иначе null. Дублирует arm, чтобы
   * телефон, переподключившийся посреди вопроса, мог открыть кнопку по снимку.
   */
  tOpen: z.number().nullable(),
  /** Кто отвечает сейчас; null — никто. */
  answering: z.object({ id: PlayerIdSchema, name: z.string() }).nullable(),
  answerDeadline: z.number().nullable(),
});
export type PlayerView = z.infer<typeof PlayerViewSchema>;
