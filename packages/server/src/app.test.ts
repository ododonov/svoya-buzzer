import type { AddressInfo } from 'node:net';
import { parseServerMessage, type BoardView, type HostView, type PlayerView, type ServerMessage } from '@svoya/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from './app';
import { Storage } from './storage';
import { serverNow } from './time';

let app: App;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  app = createApp();
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  base = `127.0.0.1:${port}`;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await app.close();
});

/** Клиент-заглушка: копит входящие сообщения и умеет ждать нужное. */
class TestClient {
  readonly inbox: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const r = parseServerMessage(data.toString());
      if (!r.ok) throw new Error(`bad server message: ${r.error}`);
      this.inbox.push(r.msg);
      this.waiters = this.waiters.filter((w) => {
        if (!w.pred(r.msg)) return true;
        w.resolve(r.msg);
        return false;
      });
    });
  }

  static async connect(): Promise<TestClient> {
    const ws = new WebSocket(`ws://${base}/ws`);
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new TestClient(ws);
  }

  send(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  /** Ждёт сообщение, подходящее под условие (включая уже пришедшие). */
  waitFor<T extends ServerMessage>(pred: (m: ServerMessage) => m is T, timeoutMs?: number): Promise<T>;
  waitFor(pred: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
  waitFor(pred: (m: ServerMessage) => boolean, timeoutMs = 2000): Promise<ServerMessage> {
    const found = this.inbox.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for message')), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  /** Ждёт снимок, удовлетворяющий условию. */
  async state<V extends HostView | PlayerView | BoardView>(pred: (v: V) => boolean): Promise<V> {
    const m = await this.waitFor((m) => m.type === 'state' && pred(m.view as V));
    return (m as Extract<ServerMessage, { type: 'state' }>).view as V;
  }

  clear(): void {
    this.inbox.length = 0;
  }
}

async function hostClient(): Promise<TestClient> {
  const res = await fetch(`http://${base}/api/host-token`);
  const { token } = (await res.json()) as { token: string };
  const host = await TestClient.connect();
  host.send({ type: 'hostAuth', token });
  await host.state<HostView>(() => true);
  return host;
}

async function playerClient(name: string): Promise<{ c: TestClient; playerId: string; token: string }> {
  const c = await TestClient.connect();
  c.send({ type: 'join', name });
  const joined = await c.waitFor((m): m is Extract<ServerMessage, { type: 'joined' }> => m.type === 'joined');
  c.send({ type: 'ping', t0: 0, rtt: 2 });
  return { c, playerId: joined.playerId, token: joined.token };
}

describe('WebSocket-шлюз', () => {
  it('отвечает на ping серверным временем', async () => {
    const c = await TestClient.connect();
    c.send({ type: 'ping', t0: 42 });
    const msg = await c.waitFor((m) => m.type === 'pong');
    expect(msg).toMatchObject({ type: 'pong', t0: 42 });
  });

  it('отклоняет некорректное сообщение', async () => {
    const c = await TestClient.connect();
    c.ws.send('{"type":"buzz"}');
    expect(await c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'bad_message' });
  });

  it('не пускает команды ведущего без токена', async () => {
    const c = await TestClient.connect();
    c.send({ type: 'startCountdown' });
    expect(await c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
  });

  it('игрок не может войти, пока игра не создана', async () => {
    const c = await TestClient.connect();
    c.send({ type: 'join', name: 'Рано' });
    expect(await c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'no_game' });
  });

  it('полный вопрос: вход, открытие, нажатие, «Верно»', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Пятница' });
    await host.state<HostView>((v) => v.gameId !== null);

    const anya = await playerClient('Аня');
    const boris = await playerClient('Борис');
    await host.state<HostView>((v) => v.players.length === 2);

    host.send({ type: 'startGame' });
    host.send({ type: 'setValue', value: 300 });

    const arm = await boris.c.waitFor((m): m is Extract<ServerMessage, { type: 'arm' }> => m.type === 'arm');
    await anya.c.waitFor((m) => m.type === 'arm');
    // Дожидаемся T_open и жмём: Борис раньше по метке.
    await new Promise((r) => setTimeout(r, Math.max(0, arm.tOpen - serverNow()) + 20));
    const t = serverNow();
    boris.c.send({ type: 'buzz', questionId: arm.questionId, tServer: t - 5 });
    anya.c.send({ type: 'buzz', questionId: arm.questionId, tServer: t });

    expect(await boris.c.waitFor((m) => m.type === 'buzzResult')).toMatchObject({ outcome: 'won' });
    expect(await anya.c.waitFor((m) => m.type === 'buzzResult')).toMatchObject({ outcome: 'late' });
    const answering = await host.state<HostView>((v) => v.phase === 'answering');
    expect(answering.question?.answeringPlayerId).toBe(boris.playerId);
    expect(answering.buzzLog).toHaveLength(2);

    const anyaView = await anya.c.state<PlayerView>((v) => v.phase === 'answering');
    expect(anyaView.answering).toEqual({ id: boris.playerId, name: 'Борис' });

    boris.c.clear();
    host.send({ type: 'judge', verdict: 'correct' });
    const borisView = await boris.c.state<PlayerView>((v) => v.phase === 'idle');
    expect(borisView.me.score).toBe(300);
  });

  it('переподключение по токену возвращает игрока со счётом', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Т' });
    await host.state<HostView>((v) => v.gameId !== null);
    const p1 = await playerClient('Олег');
    await playerClient('Ира');
    host.send({ type: 'startGame' });
    host.send({ type: 'adjustScore', playerId: p1.playerId, delta: 500 });
    await host.state<HostView>((v) => v.players.some((p) => p.score === 500));

    p1.c.ws.close();
    await host.state<HostView>((v) => v.players.some((p) => p.id === p1.playerId && !p.connected));

    const again = await TestClient.connect();
    again.send({ type: 'join', name: 'Олег', token: p1.token });
    const view = await again.state<PlayerView>(() => true);
    expect(view.me).toMatchObject({ id: p1.playerId, score: 500 });
    await host.state<HostView>((v) => v.players.some((p) => p.id === p1.playerId && p.connected));
  });

  it('игрок сам меняет имя и остаётся в игре со счётом', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Т' });
    await host.state<HostView>((v) => v.gameId !== null);
    const p1 = await playerClient('Олег');
    await playerClient('Ира');
    host.send({ type: 'startGame' });
    host.send({ type: 'adjustScore', playerId: p1.playerId, delta: 30 });
    await host.state<HostView>((v) => v.players.some((p) => p.score === 30));

    p1.c.send({ type: 'renameSelf', name: 'ира' });
    expect(await p1.c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'name_taken' });

    p1.c.send({ type: 'renameSelf', name: 'Олег Д.' });
    const view = await p1.c.state<PlayerView>((v) => v.me.name === 'Олег Д.');
    expect(view.me).toMatchObject({ id: p1.playerId, score: 30 });
    const hv = await host.state<HostView>((v) => v.players.some((p) => p.name === 'Олег Д.'));
    expect(hv.players).toHaveLength(2);
  });

  it('после «Создать игру» телефоны прошлой игры не попадают в новое лобби сами', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Первая' });
    await host.state<HostView>((v) => v.gameId !== null);
    const p1 = await playerClient('Олег');
    await playerClient('Ира');
    host.send({ type: 'startGame' });
    host.send({ type: 'finishGame' });
    await host.state<HostView>((v) => v.phase === 'finished');

    host.send({ type: 'createGame', title: 'Вторая' });
    expect(await p1.c.waitFor((m) => m.type === 'error' && m.code === 'new_game')).toBeTruthy();
    const lobby = await host.state<HostView>((v) => v.title === 'Вторая');
    expect(lobby.players).toHaveLength(0);

    // Переподключение со старым токеном — только предложение войти, не вход.
    p1.c.clear();
    p1.c.send({ type: 'join', name: 'Олег', token: p1.token, rejoin: true });
    expect(await p1.c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'new_game' });

    // Игрок нажал «Войти в новую игру».
    p1.c.send({ type: 'join', name: 'Олег' });
    await p1.c.waitFor((m) => m.type === 'joined');
    await host.state<HostView>((v) => v.players.length === 1 && v.players[0]?.name === 'Олег');
  });

  it('«Отменить игру» в лобби: пульт без игры, игроки ждут новую и получают предложение войти', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Отмена' });
    await host.state<HostView>((v) => v.gameId !== null);
    const p1 = await playerClient('Олег');
    host.send({ type: 'cancelGame' });
    expect(await p1.c.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'game_cancelled' });
    await host.state<HostView>((v) => v.gameId === null);
    host.send({ type: 'createGame', title: 'Заново' });
    expect(await p1.c.waitFor((m) => m.type === 'error' && m.code === 'new_game')).toBeTruthy();
    const lobby = await host.state<HostView>((v) => v.title === 'Заново');
    expect(lobby.players).toHaveLength(0);
  });

  it('ограничивает частоту нажатий', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Т' });
    await host.state<HostView>((v) => v.gameId !== null);
    const p = await playerClient('Спамер');
    for (let i = 0; i < 25; i++) p.c.send({ type: 'buzz', questionId: 'x', tServer: 0 });
    expect(await p.c.waitFor((m) => m.type === 'error' && m.code === 'rate_limited')).toBeTruthy();
  });
});

describe('нажатие во время чтения', () => {
  it('после «Неверно» до отсчёта остальные снова могут нажать, не дожидаясь «Начать отсчёт»', async () => {
    const host = await hostClient();
    host.send({ type: 'createGame', title: 'Чтение' });
    await host.state<HostView>((v) => v.gameId !== null);
    const anya = await playerClient('Аня');
    const boris = await playerClient('Борис');
    host.send({ type: 'startGame' });
    host.send({ type: 'setValue', value: 300 });

    // Аня перебивает чтение — отсчёт ещё не запущен.
    const arm1 = await anya.c.waitFor((m): m is Extract<ServerMessage, { type: 'arm' }> => m.type === 'arm');
    await new Promise((r) => setTimeout(r, Math.max(0, arm1.tOpen - serverNow()) + 20));
    anya.c.send({ type: 'buzz', questionId: arm1.questionId, tServer: serverNow() - 5 });
    await host.state<HostView>((v) => v.phase === 'answering');

    boris.c.clear();
    host.send({ type: 'judge', verdict: 'wrong' });

    // Борис получает новое открытие кнопки и снимок «кнопки открыты» без отсчёта.
    const arm2 = await boris.c.waitFor((m): m is Extract<ServerMessage, { type: 'arm' }> => m.type === 'arm');
    expect(arm2.questionId).not.toBe(arm1.questionId);
    expect(arm2.deadline).toBeNull();
    const view = await boris.c.state<PlayerView>((v) => v.role === 'player' && v.questionId === arm2.questionId);
    expect(view).toMatchObject({ phase: 'armed', tOpen: arm2.tOpen, me: { answered: false } });

    await new Promise((r) => setTimeout(r, Math.max(0, arm2.tOpen - serverNow()) + 20));
    boris.c.send({ type: 'buzz', questionId: arm2.questionId, tServer: serverNow() - 5 });
    expect(await boris.c.waitFor((m) => m.type === 'buzzResult')).toMatchObject({ outcome: 'won' });
    const h = await host.state<HostView>((v) => v.phase === 'answering' && v.question?.answeringPlayerId === boris.playerId);
    expect(h.question?.countdownStarted).toBe(false);
  });
});

describe('табло', () => {
  it('получает снимки без авторизации, видит выбранную ссылку и не может управлять', async () => {
    const board = await TestClient.connect();
    board.send({ type: 'watch' });
    expect(await board.state<BoardView>((v) => v.role === 'board')).toMatchObject({ gameId: null, joinUrl: null });

    const host = await hostClient();
    host.send({ type: 'setJoinUrl', url: 'http://192.168.1.5:8080/play' });
    host.send({ type: 'createGame', title: 'Табло' });
    const lobby = await board.state<BoardView>((v) => v.role === 'board' && v.gameId !== null);
    expect(lobby).toMatchObject({ title: 'Табло', joinUrl: 'http://192.168.1.5:8080/play' });

    await playerClient('Аня');
    expect(await board.state<BoardView>((v) => v.role === 'board' && v.players.length === 1)).toBeTruthy();

    board.send({ type: 'startGame' });
    expect(await board.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
  });
});

describe('HTTP', () => {
  it('выдаёт токен ведущего на запрос с localhost', async () => {
    const res = await fetch(`http://${base}/api/host-token`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: app.hostToken });
  });
});

describe('HTTP: игровой день', () => {
  let dayApp: App;
  let storage: Storage;
  let url: string;
  beforeEach(async () => {
    storage = new Storage(':memory:');
    dayApp = createApp({ storage });
    await new Promise<void>((resolve) => dayApp.server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(dayApp.server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await dayApp.close();
    storage.close();
  });

  const post = (path: string, body: unknown) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-host-token': dayApp.hostToken },
      body: JSON.stringify(body),
    });

  it('итоги дня, состав и сбор', async () => {
    const at = new Date(2026, 11, 20, 19).getTime();
    storage.finish(
      { id: '11111111-1111-4111-8111-111111111111', title: 'Бой 1', settings: {} },
      [
        { playerId: 'a', name: 'Аня', score: 300, place: 1 },
        { playerId: 'b', name: 'Борис', score: 100, place: 2 },
      ],
      [],
      at,
    );
    expect((await post('/api/day/roster', { date: '2026-12-20', added: ['Вера'], out: ['Борис'] })).status).toBe(200);
    expect((await post('/api/day/roster', { date: '2026-12-20', added: [''], out: [] })).status).toBe(400);
    expect((await post('/api/day/payment', { date: '2026-12-20', enabled: true, amount: 3000 })).status).toBe(200);
    const day = (await (await fetch(`${url}/api/day?date=2026-12-20`)).json()) as Record<string, unknown>;
    expect(day).toMatchObject({
      players: ['Аня', 'Борис'],
      results: [
        { place: 1, name: 'Аня', players: 2, plusScore: 300 },
        { place: 2, name: 'Борис', players: 2 },
      ],
      roster: { added: ['Вера'], out: ['Борис'] },
      payment: { enabled: true, amount: 3000 },
    });
    // Сумма по умолчанию для другого дня — последняя введённая.
    expect(await (await fetch(`${url}/api/day?date=2026-12-21`)).json()).toMatchObject({
      players: [],
      roster: { added: [], out: [] },
      payment: { amount: 3000 },
    });
    expect((await fetch(`${url}/api/day?date=вчера`)).status).toBe(400);
  });

  it('табло в ожидании показывает сегодняшние бои и обновляется при правке состава и удалении', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    storage.finish(
      { id, title: 'Бой 1', settings: {} },
      [
        { playerId: 'a', name: 'Аня', score: 300, place: 1 },
        { playerId: 'b', name: 'Борис', score: -100, place: 2 },
      ],
      [],
      Date.now(),
    );
    const ws = new WebSocket(url.replace('http', 'ws') + '/ws');
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const board = new TestClient(ws);
    board.send({ type: 'watch' });
    const view = await board.state<BoardView>((v) => v.role === 'board');
    expect(view.day?.games).toEqual([
      {
        id,
        title: 'Бой 1',
        results: [
          { place: 1, name: 'Аня', score: 300 },
          { place: 2, name: 'Борис', score: -100 },
        ],
      },
    ]);

    await post('/api/day/roster', { date: view.day!.date, added: ['Вера'], out: [] });
    const withVera = await board.state<BoardView>((v) => v.role === 'board' && v.day?.players.length === 3);
    expect(withVera.day!.players[2]).toMatchObject({ place: null, name: 'Вера', games: 0 });

    // Идёт игра — итогов дня в снимке нет; завершилась — они уже вместе с этим боем.
    dayApp.engine.createGame('Бой 2');
    expect((await board.state<BoardView>((v) => v.role === 'board' && v.gameId !== null)).day).toBeUndefined();
    dayApp.engine.join('Вера');
    dayApp.engine.finishGame();
    const finished = await board.state<BoardView>((v) => v.role === 'board' && v.phase === 'finished');
    expect(finished.day!.games.map((g) => g.id)).toEqual([finished.gameId, id]);

    await post('/api/games/delete', { ids: [id, finished.gameId] });
    expect(await board.state<BoardView>((v) => v.role === 'board' && v.day === null)).toMatchObject({ phase: 'finished' });
  });
});
