import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DEFAULT_PORT } from '@svoya/shared';
import { createApp } from './app';
import { lanAddresses } from './network';
import { diskStatic, seaModule, seaStatic } from './static';
import { Storage } from './storage';

const sea = seaModule();
const packaged = sea !== null;
process.title = 'Своя игра — сервер';

// Своя переменная, а не PORT: PORT часто выставляют чужие инструменты (dev-серверы, превью).
const port = Number(process.env.SVOYA_PORT ?? DEFAULT_PORT);
// Данные (раздел 9): у .exe — папка data рядом с ним, при запуске из исходников — в папке запуска.
const baseDir = packaged ? dirname(process.execPath) : process.cwd();
const dataDir = process.env.SVOYA_DATA_DIR ?? join(baseDir, 'data');
const dbFile = join(dataDir, 'svoya.db');
// Фронтенд: в .exe — вшитые ресурсы, при `npm start` — сборка Vite из packages/client/dist.
const staticSource = packaged
  ? seaStatic(sea)
  : diskStatic(process.env.SVOYA_WEB_DIR ?? resolve(process.cwd(), '..', 'client', 'dist'));

/** В окне .exe ошибка не должна исчезать вместе с окном: ждём Enter. */
function fatal(message: string): never | void {
  console.error(`\n${message}\n`);
  if (!packaged || !process.stdin.isTTY) process.exit(1);
  console.error('Нажмите Enter, чтобы закрыть окно.');
  createInterface({ input: process.stdin }).once('line', () => process.exit(1));
}

process.on('uncaughtException', (e) => fatal(`Непредвиденная ошибка: ${e.stack ?? e.message}`));

let storage: Storage;
try {
  storage = new Storage(dbFile);
} catch (e) {
  fatal(`Не удалось открыть файл данных ${dbFile}: ${(e as Error).message}`);
  throw e;
}

const app = createApp({ storage, staticSource, log: (msg) => console.log(msg) });

app.server.once('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') {
    fatal(
      `Порт ${port} уже занят. Скорее всего, сервер уже запущен в другом окне — пульт: http://localhost:${port}/host\n` +
        `Если нет, закройте программу, которая заняла порт, или запустите с другим портом (переменная SVOYA_PORT).`,
    );
  } else {
    fatal(`Не удалось запустить сервер: ${e.message}`);
  }
});

// Все интерфейсы, чтобы телефоны в Wi-Fi видели сервер (N7); 127.0.0.1 — для проверок без сети.
const listenHost = process.env.SVOYA_HOST ?? '0.0.0.0';
app.server.listen(port, listenHost, () => {
  const hostUrl = `http://localhost:${port}/host`;
  console.log('Своя игра — кнопочная система');
  console.log('────────────────────────────────────────');
  console.log(`Пульт ведущего:  ${hostUrl}`);
  const lan = lanAddresses();
  if (lan.length === 0) console.log('Сеть не найдена: подключите ноутбук к Wi-Fi, иначе телефоны не войдут.');
  for (const { name, address } of lan) console.log(`Игроки (${name}): http://${address}:${port}/play`);
  console.log(`Данные: ${dbFile}`);
  if (!staticSource) console.log('Сборка фронтенда не найдена — пульт и экран игрока недоступны (npm run build).');
  console.log('────────────────────────────────────────');
  console.log('Не закрывайте это окно до конца игры. Остановить сервер: Ctrl+C.');

  if (packaged && !process.env.SVOYA_NO_BROWSER) openBrowser(hostUrl);
});

/** Открыть пульт в браузере по умолчанию (N6). */
function openBrowser(url: string): void {
  try {
    const child =
      process.platform === 'win32'
        ? spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // не получилось — адрес напечатан выше
  }
}

const shutdown = () => {
  app
    .close()
    .catch(() => {})
    .finally(() => {
      storage.close();
      process.exit(0);
    });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
