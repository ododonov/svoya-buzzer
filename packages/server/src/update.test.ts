import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateStatus } from '@svoya/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from './app';
import { EXE_ASSET, LATEST_URL, releaseFromUrl, RELEASES_URL, Updater, type FetchFn } from './update';

const NEW_EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1000, 7)]);
const ASSET_URL = `${RELEASES_URL}/download/v0.7.0/${EXE_ASSET}`;

/** GitHub-заглушка: перенаправление «последний релиз» → тег и файл exe. */
function fakeGithub(opts: { tag?: string; exe?: Buffer; length?: number; latestStatus?: number } = {}): FetchFn {
  const tag = opts.tag ?? 'v0.7.0';
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === LATEST_URL) {
      if (opts.latestStatus) return new Response('', { status: opts.latestStatus });
      return new Response(null, { status: 302, headers: { location: `${RELEASES_URL}/tag/${tag}` } });
    }
    if (url === `${RELEASES_URL}/download/${tag}/${EXE_ASSET}`) {
      const body = opts.exe ?? NEW_EXE;
      return new Response(new Uint8Array(body), { headers: { 'content-length': String(opts.length ?? body.length) } });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as FetchFn;
}

/** Дождаться, пока установка выйдет из «скачиваем». */
async function settled(u: Updater): Promise<UpdateStatus> {
  for (let i = 0; i < 200; i++) {
    const s = u.status(false);
    if (s.state !== 'downloading') return s;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('установка не закончилась');
}

let dir: string;
let exe: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'svoya-update-'));
  exe = join(dir, 'svoya-buzzer.exe');
  await writeFile(exe, 'MZ old');
  vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe('адрес последнего релиза', () => {
  it('тег → версия, страница релиза и ссылка на exe', () => {
    expect(releaseFromUrl(`${RELEASES_URL}/tag/v0.7.0`)).toEqual({
      version: '0.7.0',
      url: `${RELEASES_URL}/tag/v0.7.0`,
      asset: { url: ASSET_URL, size: 0 },
    });
  });

  it('без номера версии — не релиз', () => {
    expect(releaseFromUrl(`${RELEASES_URL}/tag/latest`)).toBeNull();
    expect(releaseFromUrl(RELEASES_URL)).toBeNull();
  });
});

describe('проверка обновлений', () => {
  it('новая версия доступна и ставится кнопкой', async () => {
    const u = new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch: fakeGithub() });
    await u.check();
    expect(u.status(false)).toMatchObject({ current: '0.6.0', latest: '0.7.0', available: true, installable: true });
  });

  it('та же версия — обновления нет', async () => {
    const u = new Updater({ version: '0.7.0', exePath: exe, restart: () => {}, fetch: fakeGithub() });
    await u.check();
    expect(u.status(false)).toMatchObject({ available: false, installable: false });
  });

  it('из исходников — только ссылка на GitHub, без установки', async () => {
    const u = new Updater({ version: '0.6.0', exePath: null, restart: () => {}, fetch: fakeGithub() });
    await u.check();
    expect(u.status(false)).toMatchObject({ available: true, installable: false });
  });

  it('нет интернета — ошибка в статусе, без исключения', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as FetchFn;
    const u = new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch });
    await u.check();
    expect(u.status(false)).toMatchObject({ available: false, latest: null });
    expect(u.status(false).error).toContain('fetch failed');
  });

  it('повторно GitHub не спрашивается, пока не прошло 6 ч', async () => {
    let now = 0;
    const fetch = fakeGithub();
    const u = new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch, now: () => now });
    await u.check();
    await u.check();
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 7 * 60 * 60 * 1000;
    await u.check();
    expect(fetch).toHaveBeenCalledTimes(2);
    await u.check(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('установка', () => {
  it('новый exe встаёт на место старого, старый — в .old, затем перезапуск', async () => {
    const restart = vi.fn();
    const u = new Updater({ version: '0.6.0', exePath: exe, restart, fetch: fakeGithub() });
    await u.check();
    u.install(false);
    expect(u.status(false).state).toBe('downloading');
    expect(await settled(u)).toMatchObject({ state: 'restarting', progress: 1 });
    expect(await readFile(exe)).toEqual(NEW_EXE);
    expect(await readFile(`${exe}.old`, 'utf8')).toBe('MZ old');
    await vi.advanceTimersByTimeAsync(2000);
    expect(restart).toHaveBeenCalledOnce();

    await u.cleanup(0);
    await expect(readFile(`${exe}.old`)).rejects.toThrow();
  });

  it('копия данных — до замены exe; если она не удалась, обновления нет', async () => {
    const seen: string[] = [];
    const good = new Updater({
      version: '0.6.0',
      exePath: exe,
      restart: () => {},
      fetch: fakeGithub(),
      beforeInstall: () => void seen.push(readFileSync(exe, 'utf8')),
    });
    await good.check();
    good.install(false);
    expect((await settled(good)).state).toBe('restarting');
    expect(seen).toEqual(['MZ old']);

    await writeFile(exe, 'MZ old');
    const bad = new Updater({
      version: '0.6.0',
      exePath: exe,
      restart: () => {},
      fetch: fakeGithub(),
      beforeInstall: () => {
        throw new Error('диск полон');
      },
    });
    await bad.check();
    bad.install(false);
    expect(await settled(bad)).toMatchObject({ state: 'failed', error: expect.stringContaining('диск полон') });
    expect(await readFile(exe, 'utf8')).toBe('MZ old');
    await expect(readFile(`${exe}.new`)).rejects.toThrow();
  });

  it('во время игры — отказ', async () => {
    const u = new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch: fakeGithub() });
    await u.check();
    expect(() => u.install(true)).toThrow(/Идёт игра/);
  });

  it('недокачанный файл — старый exe на месте, перезапуска нет', async () => {
    const restart = vi.fn();
    const fetch = fakeGithub({ length: NEW_EXE.length + 500 });
    const u = new Updater({ version: '0.6.0', exePath: exe, restart, fetch });
    await u.check();
    u.install(false);
    const s = await settled(u);
    expect(s.state).toBe('failed');
    expect(s.error).toMatch(/не полностью/);
    expect(await readFile(exe, 'utf8')).toBe('MZ old');
    await expect(readFile(`${exe}.new`)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(2000);
    expect(restart).not.toHaveBeenCalled();
  });

  it('в релизе нет exe — понятная ошибка', async () => {
    const fetch = fakeGithub({ tag: 'v0.8.0' });
    const u = new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch });
    await u.check();
    // Тег есть, а файла exe в релизе нет: GitHub отвечает 404.
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response('', { status: 404 }));
    u.install(false);
    const s = await settled(u);
    expect(s.state).toBe('failed');
    expect(s.error).toContain(EXE_ASSET);
    expect(await readFile(exe, 'utf8')).toBe('MZ old');
  });

  it('не exe — отказ', async () => {
    const u = new Updater({
      version: '0.6.0',
      exePath: exe,
      restart: () => {},
      fetch: fakeGithub({ exe: Buffer.from('<html>…</html>') }),
    });
    await u.check();
    u.install(false);
    expect((await settled(u)).state).toBe('failed');
    expect(await readFile(exe, 'utf8')).toBe('MZ old');
  });
});

describe('/api/update', () => {
  let app: App;
  let base: string;

  const start = async (updater?: Updater) => {
    app = createApp(updater ? { updater } : {});
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  };
  const post = (path: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-host-token': app.hostToken },
      body: '{}',
    });

  afterEach(async () => {
    await app.close();
  });

  it('без модуля обновления — 503', async () => {
    await start();
    expect((await fetch(`${base}/api/update`)).status).toBe(503);
  });

  it('статус с версией; во время игры установка запрещена', async () => {
    await start(new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch: fakeGithub() }));
    const s = (await (await fetch(`${base}/api/update`)).json()) as UpdateStatus;
    expect(s).toMatchObject({ current: '0.6.0', latest: '0.7.0', available: true, busy: false });

    app.engine.createGame('Бой 1');
    const busy = (await (await fetch(`${base}/api/update`)).json()) as UpdateStatus;
    expect(busy.busy).toBe(true);
    const r = await post('/api/update/install');
    expect(r.status).toBe(409);
    expect(await readFile(exe, 'utf8')).toBe('MZ old');
  });

  it('установка — только с токеном ведущего', async () => {
    await start(new Updater({ version: '0.6.0', exePath: exe, restart: () => {}, fetch: fakeGithub() }));
    const r = await fetch(`${base}/api/update/install`, { method: 'POST', body: '{}' });
    expect(r.status).toBe(403);
  });
});
