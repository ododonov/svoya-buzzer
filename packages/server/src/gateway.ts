import {
  HOST_ONLY_TYPES,
  MAX_BUZZ_PER_SECOND,
  parseClientMessage,
  type BoardDay,
  type BoardView,
  type ClientMessage,
  type ErrorCode,
  type ServerMessage,
  type UnsavedResults,
  type Wifi,
} from '@svoya/shared';
import type { WebSocket, WebSocketServer } from 'ws';
import type { Clock, EngineEvent, GameEngine, Result } from './engine';

type Conn =
  | { role: 'anon'; buzzTimes: number[] }
  | { role: 'host'; buzzTimes: number[] }
  | { role: 'board'; buzzTimes: number[] }
  | { role: 'player'; playerId: string; buzzTimes: number[] };

/**
 * WebSocket-шлюз: проверяет сообщения, сопоставляет соединения с ролями,
 * передаёт команды движку и рассылает снимки состояния.
 */
export class Gateway {
  private readonly conns = new Map<WebSocket, Conn>();
  /** Ссылка для QR на табло, выбранная на пульте (сетевой адаптер). */
  private joinUrl: string | null = null;
  /** Wi-Fi для QR-кода: только в памяти, до перезапуска программы. */
  private wifi: Wifi | null = null;

  constructor(
    wss: WebSocketServer,
    private readonly engine: GameEngine,
    private readonly clock: Clock,
    private readonly hostToken: string,
    /** Итоги, которые не удалось записать в базу (для пульта). */
    private readonly unsaved: () => UnsavedResults | null = () => null,
    /** Итоги сегодняшнего дня для табло. */
    private readonly day: () => BoardDay | null = () => null,
  ) {
    engine.on((e) => this.onEngineEvent(e));
    wss.on('connection', (ws) => this.onConnection(ws));
  }

  private onConnection(ws: WebSocket): void {
    this.conns.set(ws, { role: 'anon', buzzTimes: [] });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return this.error(ws, 'bad_message', 'binary frames are not supported');
      const parsed = parseClientMessage(data.toString());
      if (!parsed.ok) return this.error(ws, 'bad_message', parsed.error);
      this.onMessage(ws, parsed.msg);
    });
    ws.on('close', () => {
      const conn = this.conns.get(ws);
      this.conns.delete(ws);
      if (conn?.role === 'player' && !this.socketsOf(conn.playerId).length) {
        this.engine.disconnect(conn.playerId);
      }
    });
  }

  private onMessage(ws: WebSocket, msg: ClientMessage): void {
    const conn = this.conns.get(ws);
    if (!conn) return;

    if (HOST_ONLY_TYPES.has(msg.type) && conn.role !== 'host') {
      return this.error(ws, 'unauthorized', `${msg.type} requires host token`);
    }

    switch (msg.type) {
      case 'ping':
        this.send(ws, { type: 'pong', t0: msg.t0, ts: this.clock.now() });
        if (conn.role === 'player' && msg.rtt !== undefined) this.engine.reportRtt(conn.playerId, msg.rtt);
        return;

      case 'watch':
        if (conn.role === 'host' || conn.role === 'player') return this.error(ws, 'bad_message', 'already joined');
        this.conns.set(ws, { role: 'board', buzzTimes: [] });
        this.send(ws, { type: 'state', view: this.boardView() });
        return;

      case 'setJoinUrl':
        if (this.joinUrl === msg.url) return;
        this.joinUrl = msg.url;
        this.broadcastBoards();
        return;

      case 'setWifi':
        this.wifi = msg.wifi;
        this.broadcastState();
        return;

      case 'hostAuth':
        if (msg.token !== this.hostToken) return this.error(ws, 'unauthorized', 'wrong host token');
        this.conns.set(ws, { role: 'host', buzzTimes: [] });
        this.send(ws, { type: 'state', view: this.hostView() });
        return;

      case 'join': {
        if (conn.role === 'host') return this.error(ws, 'bad_message', 'host cannot join as player');
        const r = this.engine.join(msg.name, msg.token, msg.rejoin ?? false);
        if (!r.ok) return this.error(ws, r.code, r.message);
        const { playerId, token } = r.value;
        // Тот же игрок с другого соединения (перезагрузка страницы) — старое закрываем.
        for (const other of this.socketsOf(playerId)) {
          if (other !== ws) {
            this.conns.set(other, { role: 'anon', buzzTimes: [] });
            other.close(4000, 'replaced');
          }
        }
        this.conns.set(ws, { role: 'player', playerId, buzzTimes: [] });
        this.send(ws, { type: 'joined', playerId, token });
        this.sendPlayerState(ws, playerId);
        return;
      }

      case 'renameSelf':
        if (conn.role !== 'player') return this.error(ws, 'not_joined', 'join first');
        return this.reply(ws, this.engine.renamePlayer(conn.playerId, msg.name));

      case 'buzz': {
        if (conn.role !== 'player') return this.error(ws, 'not_joined', 'join first');
        if (!this.allowBuzz(conn)) return this.error(ws, 'rate_limited', 'too many presses');
        const r = this.engine.buzz(conn.playerId, msg.questionId, msg.tServer);
        if (!r.ok && r.code !== 'invalid_phase') this.error(ws, r.code, r.message);
        return;
      }

      case 'createGame':
        return this.reply(ws, this.engine.createGame(msg.title, msg.settings));
      case 'updateSettings':
        return this.reply(ws, this.engine.updateSettings(msg.settings));
      case 'startGame':
        return this.reply(ws, this.engine.startGame());
      case 'renamePlayer':
        return this.reply(ws, this.engine.renamePlayer(msg.playerId, msg.name));
      case 'kickPlayer':
        return this.reply(ws, this.engine.kickPlayer(msg.playerId));
      case 'setValue':
        return this.reply(ws, this.engine.setValue(msg.value));
      case 'startCountdown':
        return this.reply(ws, this.engine.startCountdown());
      case 'judge':
        return this.reply(ws, this.engine.judge(msg.verdict));
      case 'closeQuestion':
        return this.reply(ws, this.engine.closeQuestionCmd());
      case 'adjustScore':
        return this.reply(ws, this.engine.adjustScore(msg.playerId, msg.delta, msg.note));
      case 'undo':
        return this.reply(ws, this.engine.undo());
      case 'cancelGame':
        return this.reply(ws, this.engine.cancelGame());
      case 'finishGame':
        return this.reply(ws, this.engine.finishGame());
    }
  }

  private onEngineEvent(e: EngineEvent): void {
    switch (e.type) {
      case 'changed':
        this.broadcastState();
        return;
      case 'arm':
        for (const playerId of e.playerIds) {
          for (const ws of this.socketsOf(playerId)) {
            this.send(ws, { type: 'arm', questionId: e.questionId, tOpen: e.tOpen, deadline: e.deadline });
          }
        }
        return;
      case 'buzzResult':
        for (const ws of this.socketsOf(e.playerId)) {
          this.send(ws, { type: 'buzzResult', questionId: e.questionId, outcome: e.outcome });
        }
        return;
      case 'kicked':
        for (const ws of this.socketsOf(e.playerId)) {
          this.conns.set(ws, { role: 'anon', buzzTimes: [] });
          this.error(ws, 'kicked', 'Ведущий удалил вас из игры');
        }
        return;
      case 'finished':
        return;
      case 'cancelled':
        // Игроки остаются привязаны к соединению: когда ведущий создаст новую игру,
        // им придёт new_game и телефон предложит войти.
        for (const [ws, conn] of this.conns) {
          if (conn.role === 'player') this.error(ws, 'game_cancelled', 'Ведущий отменил игру');
        }
        return;
      case 'gameCreated':
        // Новая игра: прежние игроки выходят из неё. Телефон покажет «Войти в новую игру»,
        // лобби новой игры начинается пустым.
        for (const [ws, conn] of this.conns) {
          if (conn.role === 'player') {
            this.conns.set(ws, { role: 'anon', buzzTimes: [] });
            this.error(ws, 'new_game', 'Создана новая игра');
          }
        }
        return;
    }
  }

  broadcastState(): void {
    const hostView = this.hostView();
    for (const [ws, conn] of this.conns) {
      if (conn.role === 'host') this.send(ws, { type: 'state', view: hostView });
      else if (conn.role === 'player') this.sendPlayerState(ws, conn.playerId);
    }
    this.broadcastBoards();
  }

  broadcastBoards(): void {
    let view: BoardView | null = null;
    for (const [ws, conn] of this.conns) {
      if (conn.role !== 'board') continue;
      view ??= this.boardView();
      this.send(ws, { type: 'state', view });
    }
  }

  /** Итоги дня читаются из базы, поэтому добавляются, только когда табло их показывает. */
  private boardView(): BoardView {
    const view = this.engine.boardView(this.joinUrl, this.wifi);
    return view.gameId === null || view.phase === 'finished' ? { ...view, day: this.day() } : view;
  }

  private hostView() {
    return { ...this.engine.hostView(), wifi: this.wifi, unsaved: this.unsaved() };
  }

  private sendPlayerState(ws: WebSocket, playerId: string): void {
    const view = this.engine.playerView(playerId);
    if (view) this.send(ws, { type: 'state', view });
  }

  /** Не больше MAX_BUZZ_PER_SECOND нажатий в секунду с одного соединения (N8). */
  private allowBuzz(conn: Conn): boolean {
    const now = this.clock.now();
    conn.buzzTimes = conn.buzzTimes.filter((t) => now - t < 1000);
    if (conn.buzzTimes.length >= MAX_BUZZ_PER_SECOND) return false;
    conn.buzzTimes.push(now);
    return true;
  }

  private socketsOf(playerId: string): WebSocket[] {
    const result: WebSocket[] = [];
    for (const [ws, conn] of this.conns) if (conn.role === 'player' && conn.playerId === playerId) result.push(ws);
    return result;
  }

  /** Ответ на команду ведущего: при успехе снимок уже разослан, при отказе — ошибка. */
  private reply(ws: WebSocket, r: Result<unknown>): void {
    if (!r.ok) this.error(ws, r.code, r.message);
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private error(ws: WebSocket, code: ErrorCode, message: string): void {
    this.send(ws, { type: 'error', code, message });
  }
}
