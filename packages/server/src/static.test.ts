import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from './app';
import { diskStatic, listFiles } from './static';

const dir = mkdtempSync(join(tmpdir(), 'svoya-web-'));
let app: App;
let base: string;

beforeAll(async () => {
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Своя игра</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, '..', 'secret.txt'), 'nope');
  app = createApp({ staticSource: diskStatic(dir) });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(dir, '..', 'secret.txt'), { force: true });
});

describe('раздача фронтенда', () => {
  it('маршруты приложения отдают index.html без кеширования', async () => {
    for (const path of ['/', '/host', '/play']) {
      const res = await fetch(base + path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(await res.text()).toContain('Своя игра');
    }
  });

  it('файлы сборки — с типом и долгим кешем', async () => {
    const res = await fetch(`${base}/assets/app-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cache-control')).toContain('immutable');
  });

  it('отсутствующий файл и выход за папку сборки — 404', async () => {
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/..%2Fsecret.txt`)).status).toBe(404);
    expect((await fetch(`${base}/%2e%2e/secret.txt`)).status).toBe(404);
  });

  it('API не перехватывается статикой', async () => {
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true });
    expect((await fetch(`${base}/api/unknown`)).status).toBe(404);
  });

  it('без сборки сервер работает только как API', () => {
    expect(diskStatic(join(dir, 'nope'))).toBeNull();
  });

  it('список файлов сборки с прямыми слешами', () => {
    expect(listFiles(dir).sort()).toEqual(['assets/app-abc123.js', 'index.html']);
  });
});
