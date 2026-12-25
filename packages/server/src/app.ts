import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { boardDay, WS_PATH } from '@svoya/shared';
import { WebSocketServer } from 'ws';
import { GameEngine, type Clock, type Scheduler } from './engine';
import { Gateway } from './gateway';
import { isLoopback, lanAddresses } from './network';
import { serveStatic, type StaticSource } from './static';
import { z } from 'zod';
import {
  attachPersistence,
  csvFileName,
  localDate,
  resultsCsv,
  type ExportRow,
  type Storage,
} from './storage';
import { SheetsError, SheetsExporter, type FetchFn } from './sheets';
import { serverNow } from './time';
import { UpdateError, type Updater } from './update';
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
  /** Запросы к Google (в тестах — заглушка). */
  fetch?: FetchFn;
  /** Обновление программы с пульта; без него пульт не показывает версию и обновления. */
  updater?: Updater;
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

/** Игр на странице списка «Прошлые игры». */
const GAMES_PAGE_SIZE = 20;

const GameIds = z.array(z.string().uuid()).min(1).max(100_000);
const GameIdsSchema = z.object({ ids: GameIds });
const RatedSchema = z.object({ ids: GameIds, rated: z.boolean() });
const SheetsExportSchema = z.object({ ids: GameIds });
const DateSchema = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const PaymentSchema = z.object({
  date: DateSchema,
  enabled: z.boolean().optional(),
  /** Общая сумма сбора за день (целое, без валюты); null — не задана. */
  amount: z.number().int().min(0).max(10_000_000).nullable().optional(),
});
const RosterName = z.string().trim().min(1).max(100);
const RosterSchema = z.object({
  date: DateSchema,
  /** Добавленные вручную: пришли, но ещё не играли. */
  added: z.array(RosterName).max(300),
  /** Выбывшие: не участвуют в жеребьёвке. */
  out: z.array(RosterName).max(300),
});
const SheetsConfigSchema = z.object({
  ratingUrl: z.string().max(2000).optional(),
  serviceKey: z.string().max(20_000).nullable().optional(),
});

function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function sendCsv(res: ServerResponse, fileName: string, rows: ExportRow[]): void {
  res.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="results.csv"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'cache-control': 'no-store',
  });
  res.end(resultsCsv(rows));
}

/** Тело запроса как JSON (до 4 МБ); при ошибке — null. */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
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
  const sheets = storage ? new SheetsExporter(storage, options.fetch) : null;

  /**
   * POST с токеном ведущего и JSON-телом по схеме: чужая страница, открытая в браузере
   * ноутбука, не может сделать это за ведущего.
   */
  const hostPost = <T>(
    req: IncomingMessage,
    res: ServerResponse,
    schema: z.ZodType<T>,
    handle: (body: T) => void | Promise<void>,
  ): void => {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only' });
      return;
    }
    if (req.headers['x-host-token'] !== hostToken) {
      json(res, 403, { error: 'host token required' });
      return;
    }
    void readJson(req).then(async (body) => {
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: 'bad request body' });
        return;
      }
      try {
        await handle(parsed.data);
      } catch (e) {
        if (e instanceof SheetsError || e instanceof UpdateError) json(res, e.status, { error: e.message });
        else {
          options.log?.(`Ошибка запроса ${req.url}: ${(e as Error).message}`);
          json(res, 500, { error: (e as Error).message });
        }
      }
    });
  };

  /** Сбор за день: включён ли модуль и сумма дня (если не задана — последняя введённая). */
  const payment = (date: string) => {
    const own = storage?.getConfig(`payment.amount.${date}`);
    const last = storage?.getConfig('payment.lastAmount');
    const raw = own ?? last ?? null;
    return { enabled: storage?.getConfig('payment.enabled') === '1', amount: raw === null ? null : Number(raw) };
  };

  /** Состав дня: добавленные вручную и выбывшие (остальные участники — из сыгранных боёв и лобби). */
  const roster = (date: string): { added: string[]; out: string[] } => {
    try {
      const raw = JSON.parse(storage?.getConfig(`day.roster.${date}`) ?? 'null') as { added?: string[]; out?: string[] } | null;
      return { added: raw?.added ?? [], out: raw?.out ?? [] };
    } catch {
      return { added: [], out: [] };
    }
  };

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

    // Версия программы и обновление с GitHub — только с ноутбука. Пока идёт игра, обновлять нельзя.
    if (url.pathname.startsWith('/api/update')) {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      const updater = options.updater;
      if (!updater) {
        json(res, 503, { error: 'Обновление недоступно' });
        return;
      }
      const busy = () => engine.phase !== null && engine.phase !== 'finished';
      if (url.pathname === '/api/update' && req.method === 'GET') {
        void updater.check().then(() => json(res, 200, updater.status(busy())));
        return;
      }
      if (url.pathname === '/api/update/check') {
        hostPost(req, res, z.object({}), async () => {
          await updater.check(true);
          json(res, 200, updater.status(busy()));
        });
        return;
      }
      if (url.pathname === '/api/update/install') {
        hostPost(req, res, z.object({}), () => {
          // Перезапуск стёр бы итоги, которые есть только в памяти.
          if (persistence && !persistence.saveResults()) {
            throw new UpdateError('Итоги игры ещё не сохранены на диск. Обновить программу можно после сохранения.');
          }
          updater.install(busy());
          json(res, 200, updater.status(busy()));
        });
        return;
      }
      json(res, 404, { error: 'not found' });
      return;
    }

    // Выгрузка в Google Таблицы: настройки (ссылки, ключ) и выгрузка по кнопке — только с ноутбука.
    if (url.pathname.startsWith('/api/sheets')) {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      if (!sheets || !storage) {
        json(res, 503, { error: 'Хранилище не подключено' });
        return;
      }
      if (url.pathname === '/api/sheets' && req.method === 'GET') {
        json(res, 200, sheets.config());
        return;
      }
      if (url.pathname === '/api/sheets') {
        hostPost(req, res, SheetsConfigSchema, (patch) => json(res, 200, sheets.update(patch)));
        return;
      }
      // Файл настроек для другого ведущего: ключ сервисного аккаунта и ссылка на рейтинг.
      if (url.pathname === '/api/sheets/settings-file') {
        hostPost(req, res, z.object({}), () => json(res, 200, sheets.settingsFile()));
        return;
      }
      // Проверка структуры таблицы по эталону — из окна настроек, сразу после сохранения ссылки.
      if (url.pathname === '/api/sheets/check') {
        hostPost(req, res, z.object({}), async () => json(res, 200, await sheets.check()));
        return;
      }
      // Имена игроков из таблиц — для сверки имён перед рейтинговой игрой.
      if (url.pathname === '/api/sheets/players' && req.method === 'GET') {
        sheets.players().then(
          (names) => json(res, 200, names),
          (e: Error) => json(res, e instanceof SheetsError ? e.status : 500, { error: e.message }),
        );
        return;
      }
      if (url.pathname === '/api/sheets/export') {
        hostPost(req, res, SheetsExportSchema, async ({ ids }) => {
          json(res, 200, await sheets.export(ids));
        });
        return;
      }
      json(res, 404, { error: 'not found' });
      return;
    }

    // Игровой день: кто уже играл в этот день и сбор за день (отключаемый модуль оплаты).
    if (url.pathname.startsWith('/api/day')) {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      if (!storage) {
        json(res, 503, { error: 'Хранилище не подключено' });
        return;
      }
      if (url.pathname === '/api/day' && req.method === 'GET') {
        const date = url.searchParams.get('date') ?? '';
        if (!DateSchema.safeParse(date).success) {
          json(res, 400, { error: 'date=ГГГГ-ММ-ДД' });
          return;
        }
        json(res, 200, {
          date,
          players: storage.dayPlayerNames(date),
          results: storage.dayResults(date).map(({ gameId, players, place, name, score, plusScore }) => ({
            gameId,
            players,
            place,
            name,
            score,
            plusScore,
          })),
          roster: roster(date),
          payment: payment(date),
        });
        return;
      }
      if (url.pathname === '/api/day/payment') {
        hostPost(req, res, PaymentSchema, ({ date, enabled, amount }) => {
          if (enabled !== undefined) storage.setConfig('payment.enabled', enabled ? '1' : null);
          if (amount !== undefined) {
            storage.setConfig(`payment.amount.${date}`, amount === null ? null : String(amount));
            if (amount !== null) storage.setConfig('payment.lastAmount', String(amount));
          }
          json(res, 200, payment(date));
        });
        return;
      }
      // Состав дня для жеребьёвки: кто добавлен вручную и кто выбыл.
      if (url.pathname === '/api/day/roster') {
        hostPost(req, res, RosterSchema, ({ date, added, out }) => {
          storage.setConfig(`day.roster.${date}`, JSON.stringify({ added, out }));
          gateway.broadcastBoards();
          json(res, 200, roster(date));
        });
        return;
      }
      json(res, 404, { error: 'not found' });
      return;
    }

    // Прошлые игры и CSV (F12) — только для пульта на ноутбуке.
    if (url.pathname.startsWith('/api/games')) {
      if (!fromHostMachine(req)) {
        json(res, 403, { error: 'only available from localhost' });
        return;
      }
      if (!storage) {
        json(res, 200, { games: [], total: 0, ids: [] });
        return;
      }
      if (url.pathname === '/api/games' && req.method === 'GET') {
        const limit = clampInt(url.searchParams.get('limit'), 1, 100, GAMES_PAGE_SIZE);
        const offset = clampInt(url.searchParams.get('offset'), 0, Number.MAX_SAFE_INTEGER, 0);
        const ids = storage.finishedIds();
        json(res, 200, {
          games: storage.listFinished(limit, offset, sheets?.ratingSheetId() ?? null),
          total: ids.length,
          ids,
          days: storage.finishedDays(),
        });
        return;
      }
      if (url.pathname === '/api/games/rated') {
        hostPost(req, res, RatedSchema, ({ ids, rated }) => json(res, 200, { changed: storage.setRated(ids, rated) }));
        return;
      }
      // Повторить запись итогов, которые не сохранились (сервер и сам повторяет её каждые 5 с).
      if (url.pathname === '/api/games/save-retry') {
        hostPost(req, res, z.object({}), () => json(res, 200, { saved: persistence?.saveResults() ?? true }));
        return;
      }
      if (url.pathname === '/api/games/results.csv') {
        sendCsv(res, `Своя игра — все результаты ${localDate(Date.now())}.csv`, storage.exportRows());
        return;
      }
      // Выгрузка и удаление выбранных игр — POST с токеном ведущего.
      if (url.pathname === '/api/games/export.csv' || url.pathname === '/api/games/delete') {
        hostPost(req, res, GameIdsSchema, ({ ids }) => {
          if (url.pathname === '/api/games/delete') {
            json(res, 200, { deleted: storage.deleteFinished(ids) });
            gateway.broadcastBoards();
            return;
          }
          const only = ids.length === 1 ? storage.game(ids[0]!) : null;
          const days = new Set(ids.map((id) => storage.game(id)?.finishedAt).filter((t) => t != null).map((t) => localDate(t!)));
          const name = only
            ? csvFileName(only.title, only.finishedAt)
            : days.size === 1
              ? `Своя игра — игровой день ${[...days][0]}.csv`
              : `Своя игра — результаты ${localDate(Date.now())}.csv`;
          sendCsv(res, name, storage.exportRows(ids));
        });
        return;
      }
      const m = /^\/api\/games\/([0-9a-f-]{36})\/results\.csv$/.exec(url.pathname);
      const meta = m ? storage.game(m[1]!) : null;
      if (!m || !meta) {
        json(res, 404, { error: 'game not found' });
        return;
      }
      sendCsv(res, csvFileName(meta.title, meta.finishedAt), storage.exportRows([m[1]!]));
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
  const gateway = new Gateway(wss, engine, clock, hostToken, () => persistence?.unsaved() ?? null, () => {
    if (!storage) return null;
    const date = localDate(Date.now());
    try {
      return boardDay(date, storage.dayResults(date), roster(date));
    } catch (e) {
      // База недоступна — табло показывает обычную заставку, игра не страдает.
      console.error('Не удалось прочитать итоги дня для табло:', e);
      return null;
    }
  });
  persistence?.onUnsavedChange(() => gateway.broadcastState());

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
