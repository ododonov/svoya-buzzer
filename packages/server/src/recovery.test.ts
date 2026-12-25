/**
 * Критерий приёмки: принудительное завершение сервера и повторный запуск
 * восстанавливают игру со счётом; игрок возвращается по своему токену.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseServerMessage, type HostView, type PlayerView, type ServerMessage } from '@svoya/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from './app';
import { Storage } from './storage';

const dir = mkdtempSync(join(tmpdir(), 'svoya-test-'));
const opened: { app: App; storage: Storage }[] = [];

afterEach(async () => {
  for (const { app, storage } of opened.splice(0)) {
    await app.close().catch(() => {});
    storage.close();
  }
});

async function start(file: string) {
  const storage = new Storage(file);
  const app = createApp({ storage });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  opened.push({ app, storage });
  const { port } = app.server.address() as AddressInfo;
  return { app, storage, base: `127.0.0.1:${port}` };
}

function client(base: string) {
  const ws = new WebSocket(`ws://${base}/ws`);
  const inbox: ServerMessage[] = [];
  ws.on('message', (d) => {
    const r = parseServerMessage(d.toString());
    if (r.ok) inbox.push(r.msg);
  });
  const opened = new Promise<void>((r) => ws.once('open', () => r()));
  const waitFor = async (pred: (m: ServerMessage) => boolean, ms = 2000) => {
    const t0 = Date.now();
    for (;;) {
      const m = inbox.find(pred);
      if (m) return m;
      if (Date.now() - t0 > ms) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const send = (m: object) => ws.send(JSON.stringify(m));
  return { ws, inbox, opened, waitFor, send };
}

// В тесте снимки ведущего и игрока проверяются одним предикатом — поля читаются как есть.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseView = Record<string, any> & { players?: HostView['players'] };
const isState = (pred: (v: LooseView) => boolean) => (m: ServerMessage) =>
  m.type === 'state' && pred(m.view as LooseView);

describe('восстановление после перезапуска сервера', () => {
  it('игра, счёт и игроки переживают перезапуск; итоги попадают в историю и CSV', async () => {
    const file = join(dir, 'restart.db');
    const first = await start(file);

    const token = (await (await fetch(`http://${first.base}/api/host-token`)).json()) as { token: string };
    const host = client(first.base);
    await host.opened;
    host.send({ type: 'hostAuth', ...token });
    host.send({ type: 'createGame', title: 'Пятница' });
    await host.waitFor(isState((v) => v.gameId !== null));

    const anya = client(first.base);
    await anya.opened;
    anya.send({ type: 'join', name: 'Аня' });
    const joined = (await anya.waitFor((m) => m.type === 'joined')) as Extract<ServerMessage, { type: 'joined' }>;
    const boris = client(first.base);
    await boris.opened;
    boris.send({ type: 'join', name: 'Борис' });
    await host.waitFor(isState((v) => v.players?.length === 2));
    host.send({ type: 'startGame' });
    host.send({ type: 'adjustScore', playerId: joined.playerId, delta: 700 });
    await host.waitFor(isState((v) => v.players?.some((p) => p.score === 700) === true));
    // Вопрос в полёте в момент «падения».
    host.send({ type: 'setValue', value: 300 });
    await host.waitFor(isState((v) => v.phase === 'armed'));
    await new Promise((r) => setTimeout(r, 20)); // снимок пишется на следующем такте

    // «Падение»: соединения рвутся, процесс не успевает ничего сохранить сверх уже записанного.
    for (const ws of first.app.wss.clients) ws.terminate();
    first.app.server.close();
    first.app.wss.close();
    first.storage.close();
    opened.splice(0);

    const second = await start(file);
    const host2 = client(second.base);
    await host2.opened;
    const token2 = (await (await fetch(`http://${second.base}/api/host-token`)).json()) as { token: string };
    host2.send({ type: 'hostAuth', ...token2 });
    const restored = (await host2.waitFor(isState(() => true))) as Extract<ServerMessage, { type: 'state' }>;
    expect(restored.view).toMatchObject({ title: 'Пятница', phase: 'idle', recovered: true, question: null });
    expect((restored.view as HostView).players.map((p) => [p.name, p.score, p.connected])).toEqual([
      ['Аня', 700, false],
      ['Борис', 0, false],
    ]);

    // Телефон Ани переподключается со своим токеном.
    const anya2 = client(second.base);
    await anya2.opened;
    anya2.send({ type: 'join', name: 'Аня', token: joined.token });
    const view = (await anya2.waitFor(isState((v) => v.role === 'player'))) as Extract<ServerMessage, { type: 'state' }>;
    expect((view.view as PlayerView).me).toMatchObject({ name: 'Аня', score: 700 });

    // Завершение: итоги в истории и в CSV.
    host2.send({ type: 'finishGame' });
    await host2.waitFor(isState((v) => v.phase === 'finished'));
    const games = (await (await fetch(`http://${second.base}/api/games`)).json()) as {
      games: { id: string; winners: string[] }[];
    };
    expect(games.games).toHaveLength(1);
    expect(games.games[0]!.winners).toEqual(['Аня']);
    const csv = await (await fetch(`http://${second.base}/api/games/${games.games[0]!.id}/results.csv`)).text();
    const lines = csv.replace(/^\ufeff/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe('game_id;дата;игра;игроков;место;игрок;счёт;счёт без минусов');
    expect(lines.slice(1).map((l) => l.split(';'))).toEqual([
      [games.games[0]!.id, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), 'Пятница', '2', '1', 'Аня', '700', '700'],
      [games.games[0]!.id, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), 'Пятница', '2', '2', 'Борис', '0', '0'],
    ]);
  });

  it('выбранные игры выгружаются и удаляются только с токеном ведущего', async () => {
    const { app, storage, base } = await start(join(dir, 'select.db'));
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 1; n <= 3; n++) {
      storage.finish({ id: id(n), title: `Бой ${n}`, settings: {} }, [{ playerId: 'p', name: 'Аня', score: n, place: 1 }], [], n);
    }
    const list = (await (await fetch(`http://${base}/api/games?limit=2&offset=0`)).json()) as {
      games: { id: string }[];
      total: number;
      ids: string[];
    };
    expect(list).toMatchObject({ total: 3, ids: [id(3), id(2), id(1)] });
    expect(list.games.map((g) => g.id)).toEqual([id(3), id(2)]);

    const post = (path: string, ids: string[], token: string | null = app.hostToken) =>
      fetch(`http://${base}/api/games/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { 'x-host-token': token } : {}) },
        body: JSON.stringify({ ids }),
      });
    expect((await post('delete', [id(1)], null)).status).toBe(403);
    expect((await post('delete', [id(1)], 'wrong')).status).toBe(403);
    expect((await post('delete', ['not-a-uuid'])).status).toBe(400);

    const csv = await (await post('export.csv', [id(1), id(3)])).text();
    expect(csv.split('\r\n').slice(1, -1).map((l) => l.split(';')[2])).toEqual(['Бой 1', 'Бой 3']);

    expect(await (await post('delete', [id(1), id(3)])).json()).toEqual({ deleted: 2 });
    expect(storage.finishedIds()).toEqual([id(2)]);
  });

  it('историю игр и токен ведущего не отдаёт запросам с других адресов через прокси', async () => {
    const { base } = await start(join(dir, 'proxy.db'));
    const viaProxy = { headers: { 'x-forwarded-for': '192.168.0.42' } };
    expect((await fetch(`http://${base}/api/host-token`, viaProxy)).status).toBe(403);
    expect((await fetch(`http://${base}/api/games`, viaProxy)).status).toBe(403);
    expect((await fetch(`http://${base}/api/games`)).status).toBe(200);
  });
});

describe('итоги не записались на диск', () => {
  it('пульт узнаёт об этом, обновление закрыто, повтор сохраняет игру с исходным временем', async () => {
    const { app, storage, base } = await start(join(dir, 'unsaved.db'));
    const host = client(base);
    await host.opened;
    host.send({ type: 'hostAuth', token: app.hostToken });
    app.engine.createGame('Финал');
    app.engine.join('Аня', undefined, false);
    app.engine.join('Борис', undefined, false);
    app.engine.startGame();

    const finish = vi.spyOn(storage, 'finish').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    const before = Date.now();
    app.engine.finishGame();
    const after = Date.now();
    const gameId = app.engine.hostView().gameId;
    const failed = await host.waitFor(isState((v) => v.unsaved != null));
    expect((failed as { view: HostView }).view.unsaved).toEqual({
      games: [{ id: gameId, title: 'Финал' }],
      error: 'database or disk is full',
    });

    const retry = (token = app.hostToken) =>
      fetch(`http://${base}/api/games/save-retry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-host-token': token },
        body: '{}',
      });
    expect((await retry('wrong')).status).toBe(403);
    expect(await (await retry()).json()).toEqual({ saved: false });

    // Новая игра не стирает несохранённые итоги прошлой.
    app.engine.createGame('Следующая');
    await new Promise((r) => setTimeout(r, 20));
    finish.mockRestore();
    host.inbox.length = 0;
    expect(await (await retry()).json()).toEqual({ saved: true });
    await host.waitFor(isState((v) => v.unsaved === null));
    const [game] = storage.listFinished();
    expect(game).toMatchObject({ id: gameId, title: 'Финал', players: 2 });
    expect(game!.finishedAt).toBeGreaterThanOrEqual(before);
    expect(game!.finishedAt).toBeLessThanOrEqual(after);
  });
});

process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
