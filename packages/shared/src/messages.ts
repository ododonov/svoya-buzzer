import { z } from 'zod';
import { PLAYER_NAME_MAX, PLAYER_NAME_MIN } from './constants';
import { GameSettingsPatchSchema, GameSettingsSchema, ValueSchema } from './settings';
import { BoardViewSchema, HostViewSchema, PlayerIdSchema, PlayerViewSchema } from './state';
import { WifiSchema } from './wifi';

/** Имя игрока: обрезаются пробелы по краям, 1–20 символов (F2). */
export const PlayerNameSchema = z.string().trim().min(PLAYER_NAME_MIN).max(PLAYER_NAME_MAX);

const TokenSchema = z.string().min(16).max(128);

/* ───────────── Игрок → сервер ───────────── */

export const JoinMsg = z.object({
  type: z.literal('join'),
  name: PlayerNameSchema,
  token: TokenSchema.optional(),
  /**
   * Автоматический повторный вход (переподключение): только вернуться на своё место.
   * Если места нет (например, ведущий создал новую игру), сервер отвечает new_game,
   * а игрок сам решает, входить ли в новую игру.
   */
  rejoin: z.boolean().optional(),
});

/** Игрок меняет своё имя, оставаясь тем же игроком со своим счётом. */
export const RenameSelfMsg = z.object({
  type: z.literal('renameSelf'),
  name: PlayerNameSchema,
});

export const PingMsg = z.object({
  type: z.literal('ping'),
  /** Время отправки по часам клиента (performance.now()), мс. */
  t0: z.number(),
  /** Текущая оценка пинга клиентом (минимальный из последних замеров), мс. */
  rtt: z.number().nonnegative().max(60_000).optional(),
});

export const BuzzMsg = z.object({
  type: z.literal('buzz'),
  questionId: z.string(),
  /** Момент нажатия, приведённый к серверному времени, мс. */
  tServer: z.number(),
});

/** Табло на проекторе: подписаться на снимки для зала (без авторизации, только чтение). */
export const WatchMsg = z.object({ type: z.literal('watch') });

/* ───────────── Ведущий → сервер ───────────── */

/** Ссылка для подключения игроков, выбранная на пульте, — чтобы QR на табло совпадал. */
export const SetJoinUrlMsg = z.object({
  type: z.literal('setJoinUrl'),
  url: z.url({ protocol: /^https?$/ }).max(200),
});

/** Wi-Fi для QR-кода на пульте и табло; null — убрать. Хранится только в памяти сервера. */
export const SetWifiMsg = z.object({
  type: z.literal('setWifi'),
  wifi: WifiSchema.nullable(),
});

/** Авторизация пульта: токен выдаётся только по HTTP с localhost. */
export const HostAuthMsg = z.object({
  type: z.literal('hostAuth'),
  token: TokenSchema,
});

export const CreateGameMsg = z.object({
  type: z.literal('createGame'),
  title: z.string().trim().min(1).max(100),
  settings: GameSettingsSchema.partial().optional(),
});

export const UpdateSettingsMsg = z.object({
  type: z.literal('updateSettings'),
  settings: GameSettingsPatchSchema,
});

/** Лобби → между вопросами («начать» на схеме автомата). */
export const StartGameMsg = z.object({ type: z.literal('startGame') });

export const RenamePlayerMsg = z.object({
  type: z.literal('renamePlayer'),
  playerId: PlayerIdSchema,
  name: PlayerNameSchema,
});

export const KickPlayerMsg = z.object({
  type: z.literal('kickPlayer'),
  playerId: PlayerIdSchema,
});

/**
 * Выбор номинала. Между вопросами — сразу открывает вопрос: кнопки активны,
 * пока ведущий читает (F5). Во время вопроса — меняет его номинал.
 */
export const SetValueMsg = z.object({
  type: z.literal('setValue'),
  value: ValueSchema,
});

/** Вопрос прочитан: запустить отсчёт времени на нажатие (F6). */
export const StartCountdownMsg = z.object({ type: z.literal('startCountdown') });

export const VerdictSchema = z.enum(['correct', 'wrong', 'void']);
export type Verdict = z.infer<typeof VerdictSchema>;

export const JudgeMsg = z.object({
  type: z.literal('judge'),
  verdict: VerdictSchema,
});

export const CloseQuestionMsg = z.object({ type: z.literal('closeQuestion') });

export const AdjustScoreMsg = z.object({
  type: z.literal('adjustScore'),
  playerId: PlayerIdSchema,
  delta: z.number().int().refine((d) => d !== 0, 'delta не может быть 0'),
  note: z.string().max(200).optional(),
});

export const UndoMsg = z.object({ type: z.literal('undo') });

export const FinishGameMsg = z.object({ type: z.literal('finishGame') });

/** Отменить игру в лобби: удалить её и вернуться к экрану «Новая игра». */
export const CancelGameMsg = z.object({ type: z.literal('cancelGame') });

export const PlayerMessageSchema = z.discriminatedUnion('type', [JoinMsg, RenameSelfMsg, PingMsg, BuzzMsg, WatchMsg]);
export type PlayerMessage = z.infer<typeof PlayerMessageSchema>;

export const HostMessageSchema = z.discriminatedUnion('type', [
  HostAuthMsg,
  SetJoinUrlMsg,
  SetWifiMsg,
  CreateGameMsg,
  UpdateSettingsMsg,
  StartGameMsg,
  RenamePlayerMsg,
  KickPlayerMsg,
  SetValueMsg,
  StartCountdownMsg,
  JudgeMsg,
  CloseQuestionMsg,
  AdjustScoreMsg,
  UndoMsg,
  FinishGameMsg,
  CancelGameMsg,
]);
export type HostMessage = z.infer<typeof HostMessageSchema>;

/** Любое сообщение от клиента. Пинг шлёт и пульт — чтобы мерить свою задержку. */
export const ClientMessageSchema = z.discriminatedUnion('type', [
  JoinMsg,
  RenameSelfMsg,
  PingMsg,
  BuzzMsg,
  WatchMsg,
  HostAuthMsg,
  SetJoinUrlMsg,
  SetWifiMsg,
  CreateGameMsg,
  UpdateSettingsMsg,
  StartGameMsg,
  RenamePlayerMsg,
  KickPlayerMsg,
  SetValueMsg,
  StartCountdownMsg,
  JudgeMsg,
  CloseQuestionMsg,
  AdjustScoreMsg,
  UndoMsg,
  FinishGameMsg,
  CancelGameMsg,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ClientMessageType = ClientMessage['type'];

/** Типы сообщений, которые принимаются только от авторизованного пульта. */
export const HOST_ONLY_TYPES: ReadonlySet<ClientMessageType> = new Set<Exclude<HostMessage['type'], 'hostAuth'>>([
  'setJoinUrl',
  'setWifi',
  'createGame',
  'updateSettings',
  'startGame',
  'renamePlayer',
  'kickPlayer',
  'setValue',
  'startCountdown',
  'judge',
  'closeQuestion',
  'adjustScore',
  'undo',
  'finishGame',
  'cancelGame',
]);

/* ───────────── Сервер → клиенты ───────────── */

export const JoinedMsg = z.object({
  type: z.literal('joined'),
  playerId: PlayerIdSchema,
  token: TokenSchema,
});

export const PongMsg = z.object({
  type: z.literal('pong'),
  t0: z.number(),
  /** Серверное время в момент ответа, мс. */
  ts: z.number(),
});

export const ArmMsg = z.object({
  type: z.literal('arm'),
  questionId: z.string(),
  /** Момент активации кнопки в серверном времени, мс. */
  tOpen: z.number(),
  /** Окончание таймера на нажатие; null — без таймера. */
  deadline: z.number().nullable(),
});

export const BuzzOutcomeSchema = z.enum(['won', 'late']);
export type BuzzOutcome = z.infer<typeof BuzzOutcomeSchema>;

export const BuzzResultMsg = z.object({
  type: z.literal('buzzResult'),
  questionId: z.string(),
  outcome: BuzzOutcomeSchema,
});

export const StateMsg = z.object({
  type: z.literal('state'),
  view: z.discriminatedUnion('role', [HostViewSchema, PlayerViewSchema, BoardViewSchema]),
});

export const ErrorCodeSchema = z.enum([
  'bad_message', // не прошло проверку схемы
  'unauthorized', // команда ведущего без токена ведущего
  'not_joined', // нажатие до входа в игру
  'name_taken', // имя уже занято (F2)
  'game_full', // достигнут MAX_PLAYERS
  'no_game', // нет активной игры
  'invalid_phase', // команда недопустима в текущем состоянии
  'rate_limited', // превышен лимит нажатий (N8)
  'kicked', // ведущий удалил игрока
  'new_game', // ведущий создал новую игру — игрок может войти в неё заново
  'game_cancelled', // ведущий отменил игру в лобби — ждём новую
  'not_found', // игрок не найден
  'not_implemented', // заглушка на время разработки
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorMsg = z.object({
  type: z.literal('error'),
  code: ErrorCodeSchema,
  message: z.string(),
});

export const ServerMessageSchema = z.discriminatedUnion('type', [
  JoinedMsg,
  PongMsg,
  ArmMsg,
  BuzzResultMsg,
  StateMsg,
  ErrorMsg,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

/* ───────────── Разбор ───────────── */

export type ParseResult<T> = { ok: true; msg: T } | { ok: false; error: string };

function parseWith<T>(schema: z.ZodType<T>, raw: string): ParseResult<T> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  const res = schema.safeParse(data);
  if (!res.success) {
    return { ok: false, error: res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, msg: res.data };
}

export const parseClientMessage = (raw: string) => parseWith(ClientMessageSchema, raw);
export const parseServerMessage = (raw: string) => parseWith(ServerMessageSchema, raw);
