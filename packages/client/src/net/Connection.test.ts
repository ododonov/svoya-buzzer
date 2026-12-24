/**
 * Обрыв связи у телефона: сервер рвёт соединение, клиент сам переподключается,
 * синхронизирует часы заново и повторяет вход (N4).
 */
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { Connection, type ConnectionStatus } from './Connection';

// Connection рассчитан на браузер: подставляем минимальные window и document.
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
g.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };

let wss: WebSocketServer;
let url: string;
const serverSockets: ServerSocket[] = [];
const received: { type: string; [k: string]: unknown }[] = [];

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  wss.on('connection', (ws) => {
    serverSockets.push(ws);
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as { type: string; t0?: number };
      received.push(msg);
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t0: msg.t0, ts: 1_000_000 }));
    });
  });
});

afterAll(async () => {
  await new Promise<void>((r) => wss.close(() => r()));
});

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('Connection', () => {
  it('после обрыва переподключается, заново меряет часы и повторяет вход', async () => {
    const conn = new Connection(url);
    const statuses: ConnectionStatus[] = [];
    conn.onStatus((s) => statuses.push(s));
    let opens = 0;
    conn.onOpen(() => {
      opens++;
      conn.send({ type: 'join', name: 'Аня', token: 'a'.repeat(32) });
    });
    conn.start();

    await until(() => opens === 1 && conn.rtt !== null);
    expect(conn.serverNow()).not.toBeNull();

    // Обрыв со стороны сети/сервера.
    const pingsBefore = received.filter((m) => m.type === 'ping').length;
    for (const s of serverSockets.splice(0)) s.terminate();
    await until(() => statuses.includes('closed'));

    // Пауза перед повтором 0,5 с, затем новое соединение и повторный вход с тем же токеном.
    await until(() => opens === 2);
    expect(statuses.slice(-2)).toEqual(['connecting', 'open']);
    // Клиент уже открыл соединение, но до сервера повторный вход доходит чуть позже.
    await until(() => received.filter((m) => m.type === 'join').length >= 2);
    const joins = received.filter((m) => m.type === 'join');
    expect(joins).toHaveLength(2);
    expect(joins[1]).toMatchObject({ name: 'Аня', token: 'a'.repeat(32) });
    // После переподключения — новая серия пингов.
    await until(() => received.filter((m) => m.type === 'ping').length >= pingsBefore + 5);
    await until(() => conn.rtt !== null);

    conn.stop();
  });

  it('если сервер недоступен, пробует снова с нарастающей паузой', async () => {
    const dead = new Connection('ws://127.0.0.1:9'); // порт, где никого нет
    const statuses: ConnectionStatus[] = [];
    dead.onStatus((s) => statuses.push(s));
    const t0 = Date.now();
    dead.start();
    // Первая попытка сразу, повтор — через 0,5 с.
    await until(() => statuses.filter((s) => s === 'closed').length >= 2, 4000);
    expect(statuses).toEqual(['closed', 'connecting', 'closed']);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(450);
    dead.stop();
  });
});
