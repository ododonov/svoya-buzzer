import {
  CLOCK_SYNC,
  ClockEstimator,
  WS_PATH,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from '@svoya/shared';

export type ConnectionStatus = 'connecting' | 'open' | 'closed';

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 5_000;

export function defaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${WS_PATH}`;
}

/**
 * Соединение с сервером: WebSocket с автоматическим переподключением
 * (нарастающая пауза 0,5–5 с, N4) и синхронизацией часов (5.1).
 * При возврате вкладки из фона — новая серия пингов или немедленное переподключение.
 */
export class Connection {
  readonly clock = new ClockEstimator();
  private ws: WebSocket | null = null;
  private _status: ConnectionStatus = 'connecting';
  private attempt = 0;
  private stopped = true;
  private reconnectTimer: number | null = null;
  private pingTimers: number[] = [];
  private periodicTimer: number | null = null;
  private readonly messageListeners = new Set<(m: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: ConnectionStatus) => void>();
  private readonly openListeners = new Set<() => void>();
  private readonly syncListeners = new Set<() => void>();

  constructor(private readonly url: string = defaultWsUrl()) {}

  get status(): ConnectionStatus {
    return this._status;
  }

  /** Текущий пинг по лучшему замеру, мс. */
  get rtt(): number | null {
    return this.clock.best()?.rtt ?? null;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    document.addEventListener('visibilitychange', this.onVisibility);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clearTimers();
    this.ws?.close();
    this.ws = null;
  }

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Серверное время сейчас; null, пока часы не синхронизированы. */
  serverNow(): number | null {
    return this.clock.toServer(performance.now());
  }

  onMessage(fn: (m: ServerMessage) => void): () => void {
    this.messageListeners.add(fn);
    return () => this.messageListeners.delete(fn);
  }

  onStatus(fn: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Вызывается при каждом успешном (пере)подключении — например, чтобы повторить join. */
  onOpen(fn: () => void): () => void {
    this.openListeners.add(fn);
    if (this._status === 'open') fn();
    return () => this.openListeners.delete(fn);
  }

  /** Вызывается после каждого замера синхронизации часов. */
  onSync(fn: () => void): () => void {
    this.syncListeners.add(fn);
    return () => this.syncListeners.delete(fn);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.clock.reset();
      this.setStatus('open');
      this.pingSeries(CLOCK_SYNC.burstCount);
      this.periodicTimer = window.setInterval(
        () => this.pingSeries(CLOCK_SYNC.periodicCount),
        CLOCK_SYNC.periodicIntervalMs,
      );
      for (const fn of this.openListeners) fn();
    };

    ws.onmessage = (ev) => {
      const t1 = performance.now();
      const r = parseServerMessage(String(ev.data));
      if (!r.ok) {
        console.warn('Некорректное сообщение сервера:', r.error);
        return;
      }
      if (r.msg.type === 'pong') {
        this.clock.add(r.msg.t0, r.msg.ts, t1);
        for (const fn of this.syncListeners) fn();
      }
      for (const fn of this.messageListeners) fn(r.msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      this.setStatus('closed');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** this.attempt);
    this.attempt++;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private pingSeries(count: number): void {
    for (let i = 0; i < count; i++) {
      this.pingTimers.push(window.setTimeout(() => this.ping(), i * CLOCK_SYNC.burstIntervalMs));
    }
  }

  private ping(): void {
    const rtt = this.rtt;
    const t0 = performance.now();
    this.send(rtt === null ? { type: 'ping', t0 } : { type: 'ping', t0, rtt });
  }

  private readonly onVisibility = () => {
    if (document.visibilityState !== 'visible' || this.stopped) return;
    if (this._status === 'open') {
      // Вкладка могла спать: часы телефона могли «уплыть», меряем заново.
      this.pingSeries(CLOCK_SYNC.burstCount);
    } else {
      if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.attempt = 0;
      if (this._status === 'closed') this.connect();
    }
  };

  private setStatus(s: ConnectionStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const fn of this.statusListeners) fn(s);
  }

  private clearTimers(): void {
    for (const t of this.pingTimers) window.clearTimeout(t);
    this.pingTimers = [];
    if (this.periodicTimer !== null) window.clearInterval(this.periodicTimer);
    this.periodicTimer = null;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}
