import { randomBytes, randomUUID } from 'node:crypto';
import {
  ARM_DELAY_MS,
  DEFAULT_SETTINGS,
  GameSettingsSchema,
  MAX_PLAYERS,
  MIN_PLAYERS,
  penaltyFor,
  upgradeSettings,
  type BuzzLogEntry,
  type GameSettings,
  type GameSettingsInput,
  type GameSettingsPatch,
  type HostView,
  type Phase,
  type BoardView,
  type PlayerOutcome,
  type PlayerView,
  type Verdict,
  type Wifi,
} from '@svoya/shared';
import { buildLog, pickWinner, plausibleStamp, type BuzzRecord } from './buzz';
import {
  fail,
  ok,
  okVoid,
  type Clock,
  type EngineEvent,
  type PlayerResult,
  type Result,
  type Scheduler,
  type ScoreEvent,
  type ScoreReason,
} from './types';

interface Player {
  id: string;
  name: string;
  token: string;
  connected: boolean;
  rttMs: number | null;
}

/** Одно открытие кнопок. После «Неверно» создаётся новая попытка с новым questionId. */
interface Attempt {
  questionId: string;
  tOpen: number;
  buzzDeadline: number | null;
  buzzes: BuzzRecord[];
  answeringPlayerId: string | null;
  answerDeadline: number | null;
  answerTimedOut: boolean;
}

/** Вопрос: от выбора номинала до закрытия, включая повторные открытия после «Неверно». */
interface Question {
  value: number;
  answered: Set<string>;
  attempt: Attempt;
  /** Ведущий дочитал вопрос и запустил отсчёт; после «Неверно» отсчёт идёт сразу. */
  countdownStarted: boolean;
}

interface Game {
  id: string;
  title: string;
  settings: GameSettings;
  phase: Phase;
  value: number | null;
  players: Map<string, Player>;
  events: ScoreEvent[];
  question: Question | null;
  /** Протокол нажатий последней попытки; живёт до следующего открытия. */
  lastLog: BuzzLogEntry[];
  createdAt: number;
  finishedAt: number | null;
  nextPlayerNo: number;
  nextEventId: number;
  nextAttemptNo: number;
  /** Восстановлена после перезапуска; снимается при открытии следующего вопроса. */
  recovered: boolean;
  /** Итоги игроков по текущему или только что закрытому вопросу (+/− для табло). */
  outcomes: Map<string, PlayerOutcome>;
}

/** То, что пишется на диск после каждого изменения (раздел 9, таблица snapshots). */
export interface EngineSnapshot {
  format: 1;
  version: number;
  game: {
    id: string;
    title: string;
    settings: GameSettings;
    phase: Phase;
    players: { id: string; name: string; token: string }[];
    events: ScoreEvent[];
    nextPlayerNo: number;
    nextEventId: number;
    nextAttemptNo: number;
  };
}

/**
 * Игровой автомат (раздел 4). Чистый модуль: без сети, часы и таймеры
 * передаются извне. Сервер — единственный источник правды о фазе и счёте.
 */
export class GameEngine {
  private game: Game | null = null;
  private version = 0;
  private readonly listeners = new Set<(e: EngineEvent) => void>();
  private buzzTimer: unknown = null;
  private collectTimer: unknown = null;
  private answerTimer: unknown = null;

  constructor(
    private readonly clock: Clock,
    private readonly scheduler: Scheduler,
  ) {}

  /* ───────────── подписка ───────────── */

  on(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: EngineEvent): void {
    for (const l of this.listeners) l(e);
  }

  private changed(): void {
    this.version++;
    this.emit({ type: 'changed' });
  }

  /* ───────────── игра ───────────── */

  get phase(): Phase | null {
    return this.game?.phase ?? null;
  }

  get gameId(): string | null {
    return this.game?.id ?? null;
  }

  createGame(title: string, settings?: Partial<GameSettingsInput>): Result<{ gameId: string }> {
    if (this.game && this.game.phase !== 'finished') {
      return fail('invalid_phase', 'Сначала завершите текущую игру');
    }
    this.clearTimers();
    const id = randomUUID();
    this.game = {
      id,
      title: title.trim(),
      settings: GameSettingsSchema.parse(settings ?? {}),
      phase: 'lobby',
      value: null,
      players: new Map(),
      events: [],
      question: null,
      lastLog: [],
      createdAt: this.clock.now(),
      finishedAt: null,
      nextPlayerNo: 1,
      nextEventId: 1,
      nextAttemptNo: 1,
      recovered: false,
      outcomes: new Map(),
    };
    this.emit({ type: 'gameCreated', gameId: id });
    this.changed();
    return ok({ gameId: id });
  }

  updateSettings(patch: GameSettingsPatch): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'lobby' && g.phase !== 'idle') return fail('invalid_phase', 'Настройки меняются между вопросами');
    g.settings = GameSettingsSchema.parse({ ...g.settings, ...patch });
    this.changed();
    return okVoid();
  }

  startGame(): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'lobby') return fail('invalid_phase', 'Игра уже начата');
    if (g.players.size < MIN_PLAYERS) return fail('invalid_phase', `Нужно хотя бы ${MIN_PLAYERS} игрока`);
    g.phase = 'idle';
    this.changed();
    return okVoid();
  }

  /**
   * Отмена игры, которую создали, но не начали (лобби): игра пропадает совсем — без итогов
   * и без записи в базе, пульт возвращается к экрану «Новая игра».
   */
  cancelGame(): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'lobby') return fail('invalid_phase', 'Отменить можно только игру, которая ещё не началась');
    this.clearTimers();
    this.game = null;
    this.emit({ type: 'cancelled', gameId: g.id });
    this.changed();
    return okVoid();
  }

  finishGame(): Result<PlayerResult[]> {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'idle' && g.phase !== 'lobby') return fail('invalid_phase', 'Сначала закройте вопрос');
    g.phase = 'finished';
    g.finishedAt = this.clock.now();
    g.value = null;
    g.recovered = false;
    const results = this.results();
    this.emit({ type: 'finished', gameId: g.id, results });
    this.changed();
    return ok(results);
  }

  /* ───────────── снимок для восстановления (N5) ───────────── */

  /** Состояние игры для записи на диск; null — игры нет. */
  snapshot(): EngineSnapshot | null {
    const g = this.game;
    if (!g) return null;
    return {
      format: 1,
      version: this.version,
      game: {
        id: g.id,
        title: g.title,
        settings: g.settings,
        phase: g.phase,
        players: [...g.players.values()].map(({ id, name, token }) => ({ id, name, token })),
        events: g.events,
        nextPlayerNo: g.nextPlayerNo,
        nextEventId: g.nextEventId,
        nextAttemptNo: g.nextAttemptNo,
      },
    };
  }

  /**
   * Восстановление после перезапуска сервера. Вопрос, который шёл в момент сбоя,
   * сбрасывается: игра возвращается в «Между вопросами». Все игроки считаются
   * отключёнными, пока их телефоны не переподключатся.
   */
  restore(s: EngineSnapshot): void {
    this.clearTimers();
    const inQuestion = s.game.phase === 'armed' || s.game.phase === 'collecting' || s.game.phase === 'answering';
    this.game = {
      id: s.game.id,
      title: s.game.title,
      settings: GameSettingsSchema.parse(upgradeSettings(s.game.settings)),
      phase: inQuestion ? 'idle' : s.game.phase,
      value: null,
      players: new Map(s.game.players.map((p) => [p.id, { ...p, connected: false, rttMs: null }])),
      events: s.game.events.map((e) => ({ ...e })),
      question: null,
      lastLog: [],
      createdAt: this.clock.now(),
      finishedAt: null,
      nextPlayerNo: s.game.nextPlayerNo,
      nextEventId: s.game.nextEventId,
      nextAttemptNo: s.game.nextAttemptNo,
      recovered: true,
      outcomes: new Map(),
    };
    // Версия продолжает расти, чтобы клиенты не отбросили новые снимки как устаревшие.
    this.version = s.version + 1;
    this.changed();
  }

  /** Итоги: по убыванию счёта, равные очки делят место. */
  results(): PlayerResult[] {
    const g = this.game;
    if (!g) return [];
    const rows = [...g.players.values()]
      .map((p) => ({ playerId: p.id, name: p.name, score: this.scoreOf(p.id) }))
      .sort((a, b) => b.score - a.score);
    return rows.map((r) => ({ ...r, place: rows.findIndex((x) => x.score === r.score) + 1 }));
  }

  /* ───────────── игроки ───────────── */

  /**
   * Вход игрока. rejoin — автоматический повторный вход телефона: он только возвращает
   * на прежнее место и никогда не создаёт нового игрока, чтобы после «Создать игру»
   * телефоны прошлой игры не попадали в новое лобби сами (ответ new_game).
   */
  join(
    name: string,
    token?: string,
    rejoin = false,
  ): Result<{ playerId: string; token: string; reconnected: boolean }> {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра ещё не создана');

    const reconnect = (p: Player) => {
      p.connected = true;
      this.changed();
      return ok({ playerId: p.id, token: p.token, reconnected: true });
    };

    if (token) {
      const existing = [...g.players.values()].find((p) => p.token === token);
      if (existing) return reconnect(existing);
    }

    // Токен потерян (другой телефон, другой браузер, приватный режим): игрок, который
    // сейчас не на связи, возвращается на своё место по имени вместе со счётом.
    const clean = name.trim();
    const byName = this.playerByName(clean);
    if (byName && !byName.connected) return reconnect(byName);

    if (rejoin) return fail('new_game', 'Вас нет в текущей игре');
    if (g.phase === 'finished') return fail('invalid_phase', 'Игра завершена');
    if (byName) return fail('name_taken', 'Это имя уже занято игроком, который сейчас на связи');
    if (g.players.size >= MAX_PLAYERS) return fail('game_full', `В игре уже ${MAX_PLAYERS} игрока`);

    const player: Player = {
      id: `p${g.nextPlayerNo++}`,
      name: clean,
      token: randomBytes(16).toString('hex'),
      connected: true,
      rttMs: null,
    };
    g.players.set(player.id, player);
    this.changed();
    return ok({ playerId: player.id, token: player.token, reconnected: false });
  }

  disconnect(playerId: string): void {
    const p = this.game?.players.get(playerId);
    if (!p || !p.connected) return;
    p.connected = false;
    this.changed();
  }

  /** Пинг, который сообщил телефон. Нужен для проверки правдоподобия и для пульта. */
  reportRtt(playerId: string, rttMs: number): void {
    const p = this.game?.players.get(playerId);
    if (!p) return;
    const prev = p.rttMs;
    p.rttMs = rttMs;
    // Рассылаем пульту только заметные изменения, чтобы не слать снимок на каждый пинг.
    if (prev === null || Math.abs(prev - rttMs) >= Math.max(5, prev * 0.2)) this.changed();
  }

  renamePlayer(playerId: string, name: string): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    const p = g.players.get(playerId);
    if (!p) return fail('not_found', 'Игрок не найден');
    // Итоги завершённой игры уже записаны — имя в них не поменять.
    if (g.phase === 'finished') return fail('invalid_phase', 'Игра уже завершена');
    const clean = name.trim();
    if (this.nameTaken(clean, playerId)) return fail('name_taken', 'Это имя уже занято');
    p.name = clean;
    this.changed();
    return okVoid();
  }

  kickPlayer(playerId: string): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'lobby' && g.phase !== 'idle') return fail('invalid_phase', 'Удалять игроков можно между вопросами');
    if (!g.players.delete(playerId)) return fail('not_found', 'Игрок не найден');
    this.emit({ type: 'kicked', playerId });
    this.changed();
    return okVoid();
  }

  private playerByName(name: string): Player | undefined {
    const lower = name.toLocaleLowerCase('ru');
    return [...(this.game?.players.values() ?? [])].find((p) => p.name.toLocaleLowerCase('ru') === lower);
  }

  private nameTaken(name: string, exceptId?: string): boolean {
    const lower = name.toLocaleLowerCase('ru');
    return [...(this.game?.players.values() ?? [])].some(
      (p) => p.id !== exceptId && p.name.toLocaleLowerCase('ru') === lower,
    );
  }

  /* ───────────── вопрос ───────────── */

  /**
   * Выбор номинала (F4, F5). Между вопросами — открывает вопрос: кнопки становятся
   * активны сразу, пока ведущий читает, без ограничения времени. Во время вопроса —
   * исправляет номинал (например, ведущий ошибся кнопкой).
   */
  setValue(value: number): Result<{ questionId: string }> {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase === 'armed' || g.phase === 'collecting' || g.phase === 'answering') {
      const q = g.question!;
      q.value = value;
      g.value = value;
      this.changed();
      return ok({ questionId: q.attempt.questionId });
    }
    if (g.phase !== 'idle') return fail('invalid_phase', 'Номинал выбирается во время игры');
    g.value = value;
    g.recovered = false;
    g.outcomes.clear();
    const attempt = this.newAttempt(g, false);
    g.question = { value, answered: new Set(), attempt, countdownStarted: false };
    this.armAttempt(g, attempt);
    this.changed();
    return ok({ questionId: attempt.questionId });
  }

  /** Вопрос прочитан: запускается отсчёт времени на нажатие (F6). */
  startCountdown(): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    const q = g.question;
    if (g.phase !== 'armed' || !q) return fail('invalid_phase', 'Отсчёт запускается, пока кнопки открыты');
    if (q.countdownStarted) return fail('invalid_phase', 'Отсчёт уже идёт');
    q.countdownStarted = true;
    const a = q.attempt;
    if (g.settings.buzzTimeoutMs > 0) {
      a.buzzDeadline = Math.max(this.clock.now(), a.tOpen) + g.settings.buzzTimeoutMs;
      this.scheduleBuzzTimeout(a);
    }
    this.changed();
    return okVoid();
  }

  /**
   * Нажатие игрока. tStamp — момент нажатия по часам телефона, приведённый
   * к серверному времени. Время прихода берётся из часов сервера.
   */
  buzz(playerId: string, questionId: string, tStamp: number): Result<{ accepted: boolean }> {
    const g = this.game;
    const p = g?.players.get(playerId);
    if (!g || !p) return fail('not_joined', 'Игрок не в игре');
    const q = g.question;
    const a = q?.attempt;
    if (!q || !a || a.questionId !== questionId) return fail('invalid_phase', 'Вопрос уже закрыт');
    if (g.phase !== 'armed' && g.phase !== 'collecting' && g.phase !== 'answering') {
      return fail('invalid_phase', 'Кнопки закрыты');
    }
    if (q.answered.has(playerId)) return fail('invalid_phase', 'Вы уже отвечали на этот вопрос');
    if (a.buzzes.some((b) => b.playerId === playerId)) return ok({ accepted: false });

    const arrival = this.clock.now();
    const rtt = p.rttMs ?? 0;
    const { stamp, adjusted } = plausibleStamp(tStamp, arrival, rtt, a.tOpen);
    a.buzzes.push({ playerId, stamp, rawStamp: tStamp, arrival, rtt, adjusted });

    if (g.phase === 'armed') {
      // Первое нажатие: открываем окно сбора (5.3).
      g.phase = 'collecting';
      this.clear('buzz');
      const qid = a.questionId;
      this.collectTimer = this.scheduler.set(() => this.resolve(qid), g.settings.collectWindowMs);
    }

    if (g.phase === 'collecting') {
      // Все, кто мог нажать, уже нажали — ждать дальше незачем.
      if (this.eligibleIds(g).every((id) => a.buzzes.some((b) => b.playerId === id))) {
        this.resolve(a.questionId);
        return ok({ accepted: true });
      }
    } else {
      // Окно сбора закрыто: нажатие только попадает в протокол.
      g.lastLog = buildLog(a.buzzes, a.tOpen);
      this.emit({ type: 'buzzResult', playerId, questionId, outcome: 'late' });
    }
    this.changed();
    return ok({ accepted: true });
  }

  judge(verdict: Verdict): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    const q = g.question;
    const answering = q?.attempt.answeringPlayerId;
    if (g.phase !== 'answering' || !q || !answering) return fail('invalid_phase', 'Сейчас никто не отвечает');
    this.clear('answer');

    if (verdict === 'correct') {
      this.addEvent(g, answering, q.value, 'correct', q.value);
      g.outcomes.set(answering, { result: 'correct', delta: q.value });
      this.closeQuestion(g);
    } else if (verdict === 'void') {
      this.closeQuestion(g);
    } else {
      // Штраф по режиму минусов; при «без минусов» в журнал ничего не пишется.
      const penalty = penaltyFor(q.value, g.settings.penaltyMode);
      if (penalty > 0) this.addEvent(g, answering, -penalty, 'wrong', q.value);
      g.outcomes.set(answering, { result: 'wrong', delta: 0 - penalty });
      q.answered.add(answering);
      if (this.eligibleIds(g).length > 0) {
        // Кнопки открываются снова для тех, кто ещё не отвечал (F9). Если вопрос
        // уже дочитан (отсчёт был запущен), отсчёт начинается заново сразу.
        const attempt = this.newAttempt(g, q.countdownStarted);
        q.attempt = attempt;
        this.armAttempt(g, attempt);
      } else {
        this.closeQuestion(g);
      }
    }
    this.changed();
    return okVoid();
  }

  closeQuestionCmd(): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'armed' && g.phase !== 'collecting' && g.phase !== 'answering') {
      return fail('invalid_phase', 'Нет открытого вопроса');
    }
    this.closeQuestion(g);
    this.changed();
    return okVoid();
  }

  /* ───────────── счёт ───────────── */

  adjustScore(playerId: string, delta: number, note?: string): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'idle') return fail('invalid_phase', 'Счёт правится между вопросами');
    if (!g.players.has(playerId)) return fail('not_found', 'Игрок не найден');
    this.addEvent(g, playerId, delta, 'manual', null, note ?? null);
    this.changed();
    return okVoid();
  }

  /** Отмена последнего действия со счётом: компенсирующее событие, история сохраняется. */
  undo(): Result {
    const g = this.game;
    if (!g) return fail('no_game', 'Игра не создана');
    if (g.phase !== 'idle') return fail('invalid_phase', 'Отмена доступна между вопросами');
    const target = this.lastUndoable(g);
    if (!target) return fail('invalid_phase', 'Нечего отменять');
    const undo = this.addEvent(g, target.playerId, -target.delta, 'undo', target.value);
    undo.undoes = target.id;
    // Отменённый ответ больше не показываем как «плюс» или «минус».
    g.outcomes.delete(target.playerId);
    target.undoneBy = undo.id;
    this.changed();
    return okVoid();
  }

  scoreOf(playerId: string): number {
    let sum = 0;
    for (const e of this.game?.events ?? []) if (e.playerId === playerId) sum += e.delta;
    return sum;
  }

  get events(): readonly ScoreEvent[] {
    return this.game?.events ?? [];
  }

  /* ───────────── снимки ───────────── */

  hostView(): HostView {
    const g = this.game;
    if (!g) {
      return {
        role: 'host',
        version: this.version,
        gameId: null,
        title: '',
        phase: 'lobby',
        settings: DEFAULT_SETTINGS,
        value: null,
        players: [],
        question: null,
        buzzLog: [],
        canUndo: false,
        recovered: false,
      };
    }
    const q = g.question;
    const a = q?.attempt;
    return {
      role: 'host',
      version: this.version,
      gameId: g.id,
      title: g.title,
      phase: g.phase,
      settings: g.settings,
      value: g.value,
      players: [...g.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        score: this.scoreOf(p.id),
        connected: p.connected,
        rttMs: p.rttMs,
        answered: q?.answered.has(p.id) ?? false,
        outcome: g.outcomes.get(p.id) ?? null,
      })),
      question:
        q && a
          ? {
              questionId: a.questionId,
              value: q.value,
              tOpen: a.tOpen,
              countdownStarted: q.countdownStarted,
              buzzDeadline: a.buzzDeadline,
              answeringPlayerId: a.answeringPlayerId,
              answerDeadline: a.answerDeadline,
              answerTimedOut: a.answerTimedOut,
            }
          : null,
      buzzLog: g.lastLog,
      canUndo: g.phase === 'idle' && this.lastUndoable(g) !== null,
      recovered: g.recovered,
    };
  }

  /** Снимок для табло на проекторе (F14): то же, что у пульта, без служебных полей. */
  boardView(joinUrl: string | null, wifi: Wifi | null = null): BoardView {
    const h = this.hostView();
    return {
      role: 'board',
      version: h.version,
      gameId: h.gameId,
      title: h.title,
      phase: h.phase,
      joinUrl,
      wifi,
      players: h.players.map(({ rttMs: _rtt, ...p }) => p),
      question: h.question
        ? {
            value: h.question.value,
            countdownStarted: h.question.countdownStarted,
            buzzDeadline: h.question.buzzDeadline,
            answeringPlayerId: h.question.answeringPlayerId,
            answerDeadline: h.question.answerDeadline,
            answerTimedOut: h.question.answerTimedOut,
          }
        : null,
      buzzLog: h.buzzLog.map(({ playerId, lagMs }) => ({ playerId, lagMs })),
    };
  }

  playerView(playerId: string): PlayerView | null {
    const g = this.game;
    const p = g?.players.get(playerId);
    if (!g || !p) return null;
    const q = g.question;
    const a = q?.attempt;
    const answeringId = a?.answeringPlayerId ?? null;
    const answering = answeringId ? g.players.get(answeringId) : undefined;
    const armed = g.phase === 'armed' || g.phase === 'collecting';
    return {
      role: 'player',
      version: this.version,
      phase: g.phase,
      me: { id: p.id, name: p.name, score: this.scoreOf(p.id), answered: q?.answered.has(p.id) ?? false },
      value: q?.value ?? g.value,
      questionId: a?.questionId ?? null,
      tOpen: armed && a ? a.tOpen : null,
      answering: answering ? { id: answering.id, name: answering.name } : null,
      answerDeadline: a?.answerDeadline ?? null,
    };
  }

  /* ───────────── внутреннее ───────────── */

  private newAttempt(g: Game, withCountdown: boolean): Attempt {
    const tOpen = this.clock.now() + ARM_DELAY_MS;
    return {
      questionId: `${g.id.slice(0, 8)}-${g.nextAttemptNo++}`,
      tOpen,
      buzzDeadline: withCountdown && g.settings.buzzTimeoutMs > 0 ? tOpen + g.settings.buzzTimeoutMs : null,
      buzzes: [],
      answeringPlayerId: null,
      answerDeadline: null,
      answerTimedOut: false,
    };
  }

  private armAttempt(g: Game, a: Attempt): void {
    g.phase = 'armed';
    g.lastLog = [];
    this.scheduleBuzzTimeout(a);
    this.emit({
      type: 'arm',
      playerIds: this.eligibleIds(g),
      questionId: a.questionId,
      tOpen: a.tOpen,
      deadline: a.buzzDeadline,
    });
  }

  private scheduleBuzzTimeout(a: Attempt): void {
    this.clear('buzz');
    if (a.buzzDeadline === null) return;
    const qid = a.questionId;
    this.buzzTimer = this.scheduler.set(() => this.onBuzzTimeout(qid), a.buzzDeadline - this.clock.now());
  }

  /** Конец окна сбора: выбираем первого по метке (5.3). */
  private resolve(questionId: string): void {
    const g = this.game;
    const a = g?.question?.attempt;
    if (!g || !a || g.phase !== 'collecting' || a.questionId !== questionId) return;
    this.clear('collect');
    const winner = pickWinner(a.buzzes);
    if (!winner) return;

    g.phase = 'answering';
    a.answeringPlayerId = winner.playerId;
    if (g.settings.answerTimeoutMs > 0) {
      a.answerDeadline = this.clock.now() + g.settings.answerTimeoutMs;
      this.answerTimer = this.scheduler.set(() => this.onAnswerTimeout(questionId), g.settings.answerTimeoutMs);
    }
    g.lastLog = buildLog(a.buzzes, a.tOpen);
    for (const b of a.buzzes) {
      this.emit({
        type: 'buzzResult',
        playerId: b.playerId,
        questionId,
        outcome: b === winner ? 'won' : 'late',
      });
    }
    this.changed();
  }

  /** Никто не нажал: вопрос закрывается без изменения счёта (F6). */
  private onBuzzTimeout(questionId: string): void {
    const g = this.game;
    if (!g || g.phase !== 'armed' || g.question?.attempt.questionId !== questionId) return;
    this.closeQuestion(g);
    this.changed();
  }

  /** Время на ответ вышло: только сигнал, решение за ведущим (F7). */
  private onAnswerTimeout(questionId: string): void {
    const g = this.game;
    const a = g?.question?.attempt;
    if (!g || !a || g.phase !== 'answering' || a.questionId !== questionId) return;
    this.answerTimer = null;
    a.answerTimedOut = true;
    this.changed();
  }

  private closeQuestion(g: Game): void {
    this.clearTimers();
    g.question = null;
    g.phase = 'idle';
    g.value = null;
  }

  /** Кто может нажать: на связи и ещё не отвечал на этот вопрос. */
  private eligibleIds(g: Game): string[] {
    return [...g.players.values()]
      .filter((p) => p.connected && !g.question?.answered.has(p.id))
      .map((p) => p.id);
  }

  private addEvent(
    g: Game,
    playerId: string,
    delta: number,
    reason: ScoreReason,
    value: number | null,
    note: string | null = null,
  ): ScoreEvent {
    const e: ScoreEvent = {
      id: g.nextEventId++,
      playerId,
      delta,
      reason,
      value,
      note,
      at: this.clock.now(),
      undoes: null,
      undoneBy: null,
    };
    g.events.push(e);
    return e;
  }

  private lastUndoable(g: Game): ScoreEvent | null {
    for (let i = g.events.length - 1; i >= 0; i--) {
      const e = g.events[i]!;
      if (e.reason !== 'undo' && e.undoneBy === null) return e;
    }
    return null;
  }

  private clear(which: 'buzz' | 'collect' | 'answer'): void {
    const key = `${which}Timer` as const;
    if (this[key] !== null) this.scheduler.clear(this[key]);
    this[key] = null;
  }

  private clearTimers(): void {
    this.clear('buzz');
    this.clear('collect');
    this.clear('answer');
  }
}
