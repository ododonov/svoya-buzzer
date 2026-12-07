import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { WS_PATH } from '@svoya/shared';
import { WebSocketServer } from 'ws';
import { GameEngine, type Clock, type Scheduler } from './engine';
import { Gateway } from './gateway';
import { isLoopback, lanAddresses } from './network';
import { serveStatic, type StaticSource } from './static';
import { allResultsCsv, attachPersistence, csvFileName, localDateTime, resultsCsv, type Storage } from './storage';
import { serverNow } from './time';
import { wifiInterfaces } from './wifi';

export interface App {
  server: Server;
  wss: WebSocketServer;
  engine: GameEngine;
  hostToken: string;
  close(): Promise<void>;
}

export interface AppOptions {
  clock?: Clock;
  scheduler?: Scheduler;
  /** Без хранилища игра живёт только в памяти (так работают тесты шлюза). */
  storage?: Storage;
  /** Откуда раздавать собранный фронтенд; без него сервер отдаёт только API и WebSocket. */
  staticSource?: StaticSource | null;
  log?: (msg: string) => void;
}

const realClock: Clock = { now: serverNow };
const realScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * Запрос с этого же ноутбука. В разработке запросы идут через прокси Vite, который
 * сам подключается с localhost, поэтому учитывается и X-Forwarded-For.
 */
function fromHostMachine(req: IncomingMessage): boolean {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return isLoopback(req.socket.remoteAddress) && (first === undefined || isLoopback(first));
}

/** Сервер: HTTP-эндпоинты, WebSocket-шлюз, игровой движок и хранилище. */
export function createApp(options: AppOptions = {}): App {
  const clock = options.clock ?? realClock;
  const scheduler = options.scheduler ?? realScheduler;
  const storage = options.storage;
  const hostToken = randomBytes(24).toString('hex');
  const engine = new GameEngine(clock, scheduler);
  const persistence = storage ? attachPersistence(engine, storage, options.log) : null;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // Токен ведущего выдаётся только запросу с этого же ноутбука (раздел 6).
    if (url.pathname === '/api/host-token') {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'host token is only available from localhost' });
        return;
      }
      json(res, 200, { token: hostToken });
      return;
    }

    if (url.pathname === '/api/lan') {
      json(res, 200, { addresses: lanAddresses() });
      return;
    }

    // Имена Wi-Fi сетей адаптеров — подсказка для QR-кода сети на пульте.
    if (url.pathname === '/api/wifi') {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      void wifiInterfaces().then((interfaces) => json(res, 200, { interfaces }));
      return;
    }

    if (url.pathname === '/api/health') {
      json(res, 200, { ok: true, now: clock.now() });
      return;
    }

    // Прошлые игры и CSV (F12) — только для пульта на ноутбуке.
    if (url.pathname.startsWith('/api/games')) {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      if (!storage) {
        json(res, 200, { games: [] });
        return;
      }
      if (url.pathname === '/api/games') {
        json(res, 200, { games: storage.listFinished() });
        return;
      }
      if (url.pathname === '/api/games/results.csv') {
        const name = `Своя игра — все результаты ${localDateTime(Date.now()).slice(0, 10)}.csv`;
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="results.csv"; filename*=UTF-8''${encodeURIComponent(name)}`,
          'cache-control': 'no-store',
        });
        res.end(allResultsCsv(storage.allResults()));
        return;
      }
      const m = /^\/api\/games\/([0-9a-f-]{36})\/results\.csv$/.exec(url.pathname);
      const meta = m ? storage.game(m[1]!) : null;
      if (!m || !meta) {
        json(res, 404, { error: 'game not found' });
        return;
      }
      const name = csvFileName(meta.title, meta.finishedAt);
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="results.csv"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'cache-control': 'no-store',
      });
      res.end(resultsCsv(storage.results(m[1]!)));
      return;
    }

    // Собранный фронтенд: /host, /play и файлы сборки (в разработке его раздаёт Vite).
    if (options.staticSource && serveStatic(req, res, options.staticSource)) return;
    json(res, 404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ server, path: WS_PATH });
  // ws пересылает ошибки HTTP-сервера (например, занятый порт) себе; их обрабатывает
  // тот, кто вызывает listen, — здесь только не даём им стать необработанным исключением.
  wss.on('error', () => {});
  new Gateway(wss, engine, clock, hostToken);

  return {
    server,
    wss,
    engine,
    hostToken,
    close: () =>
      new Promise<void>((resolve, reject) => {
        persistence?.flushNow();
        persistence?.detach();
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
