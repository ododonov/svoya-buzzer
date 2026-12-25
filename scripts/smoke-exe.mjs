/**
 * Пробный запуск собранной программы перед релизом: настоящий exe, настоящий браузер.
 *
 *   npm run smoke:exe                    — release/svoya-buzzer.exe
 *   node scripts/smoke-exe.mjs <файл>    — другой exe или build/server.cjs (без упаковки)
 *
 * 1. Копирует программу во временную папку с пробелом и кириллицей в имени и запускает.
 * 2. Открывает в браузере без окна пульт, экран игрока и табло: страница должна отрисоваться.
 * 3. Проводит игру из двух игроков и проверяет итоги в истории и CSV.
 * 4. Обрывает процесс, запускает снова: игра на месте, сделана резервная копия.
 *
 * Любая неудача — код выхода 1, и релиз не публикуется.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(process.argv[2] ?? join(root, 'release', 'svoya-buzzer.exe'));
const bundled = target.endsWith('.cjs');
const { version } = JSON.parse(readFileSync(join(root, 'packages', 'server', 'package.json'), 'utf8'));

const START_MS = 30_000;
const PAGE_MS = 30_000;
const STEP_MS = 10_000;
/** Предохранитель: зависшая проверка не должна держать сборку. */
const TOTAL_MS = 180_000;

const work = mkdtempSync(join(tmpdir(), 'svoya-smoke-'));
const appDir = join(work, 'Своя игра');
const children = new Set();
let output = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, message) => {
  if (!cond) throw new Error(message);
};

/** Ждать, пока `fn` вернёт не-ложное значение; ошибки внутри считаются «ещё не готово». */
async function until(what, ms, fn) {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      if (e.fatal) throw e;
      last = ` (${e.message})`;
    }
    await sleep(100);
  }
  throw new Error(`не дождались: ${what}${last}`);
}

async function step(name, fn) {
  const t = Date.now();
  const result = await fn();
  console.log(`  ✔ ${name} (${((Date.now() - t) / 1000).toFixed(1)} с)`);
  return result;
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

function run(command, args, options) {
  const child = spawn(command, args, { windowsHide: true, ...options });
  children.add(child);
  child.exited = new Promise((r) => {
    child.once('error', (e) => r(e.message));
    child.once('exit', (code) => r(`код ${code}`));
  });
  void child.exited.then((why) => {
    child.why = why;
    children.delete(child);
  });
  return child;
}

/** Остановить без предупреждения — как если закрыть окно программы. */
async function kill(child) {
  if (child.why === undefined) child.kill('SIGKILL');
  await child.exited;
}

/* ───────────── программа ───────────── */

async function startProgram(port) {
  // Настройки SVOYA_* с машины сборки не должны менять то, что проверяется.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SVOYA_')));
  Object.assign(env, { SVOYA_PORT: String(port), SVOYA_HOST: '127.0.0.1', SVOYA_NO_BROWSER: '1' });
  if (bundled) env.SVOYA_WEB_DIR = process.env.SVOYA_WEB_DIR ?? join(root, 'packages', 'client', 'dist');
  const file = join(appDir, basename(target));
  const child = run(bundled ? process.execPath : file, bundled ? [file] : [], {
    cwd: appDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => (output += d));
  await until('ответ сервера', START_MS, async () => {
    if (child.why !== undefined) throw Object.assign(new Error(`программа закрылась: ${child.why}`), { fatal: true });
    return (await fetch(`http://127.0.0.1:${port}/api/health`)).ok;
  });
  return child;
}

/* ───────────── браузер ───────────── */

function findBrowser() {
  const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const files = [
    ...dirs.map((d) => join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...dirs.map((d) => join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ];
  const found = files.find((f) => existsSync(f));
  assert(found, 'не найден Edge или Chrome — проверить пульт нечем');
  return found;
}

/** Команды DevTools одной вкладке. */
async function openTab(debugPort) {
  const page = await until('вкладка браузера', START_MS, async () => {
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    return list.find((t) => t.type === 'page');
  });
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error('браузер не принял подключение'));
  });
  const waiting = new Map();
  const errors = [];
  let id = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(d.exception?.description ?? d.text);
    }
  };
  const call = (method, params = {}) =>
    new Promise((ok, fail) => {
      const n = ++id;
      const t = setTimeout(() => fail(new Error(`браузер не ответил на ${method}`)), STEP_MS);
      waiting.set(n, (m) => {
        clearTimeout(t);
        if (m.error) fail(new Error(m.error.message));
        else ok(m.result);
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  await call('Runtime.enable');
  await call('Page.enable');
  return {
    /** Открыть страницу и дождаться текста, который появляется только после отрисовки. */
    async expect(url, text) {
      errors.length = 0;
      await call('Page.navigate', { url });
      let seen = '';
      try {
        await until(`«${text}» на странице ${url}`, PAGE_MS, async () => {
          const expression = 'location.href + "\\n" + (document.body?.innerText ?? "")';
          const { result } = await call('Runtime.evaluate', { expression });
          seen = result.value;
          return seen.startsWith(url) && seen.slice(url.length).includes(text);
        });
      } catch (e) {
        throw new Error(`${e.message}\nНа странице: ${seen || '(пусто)'}\nОшибки: ${errors.join('\n') || 'нет'}`);
      }
      assert(errors.length === 0, `ошибка на странице ${url}: ${errors[0]}`);
    },
    close: () => ws.close(),
  };
}

/* ───────────── игра ───────────── */

async function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error('WebSocket не открылся'));
  });
  const c = {
    view: null,
    error: null,
    send: (m) => ws.send(JSON.stringify(m)),
    see: (what, pred) =>
      until(what, STEP_MS, () => {
        if (c.error) throw Object.assign(new Error(`сервер отказал: ${c.error}`), { fatal: true });
        return c.view && pred(c.view);
      }),
    close: () => ws.close(),
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') c.view = m.view;
    if (m.type === 'error') c.error = m.message;
  };
  return c;
}

async function playGame(base, port) {
  const { token } = await (await fetch(`${base}/api/host-token`)).json();
  const host = await client(port);
  host.send({ type: 'hostAuth', token });
  host.send({ type: 'createGame', title: 'Пробная игра' });
  await host.see('лобби', (v) => v.phase === 'lobby');
  const phones = [];
  for (const name of ['Аня', 'Борис']) {
    const phone = await client(port);
    phone.send({ type: 'join', name });
    await phone.see(`вход игрока ${name}`, (v) => v.role === 'player');
    phones.push(phone);
  }
  host.send({ type: 'startGame' });
  await host.see('начало игры', (v) => v.phase === 'idle');
  host.send({ type: 'setValue', value: 30 });
  await phones[0].see('кнопка открыта', (v) => v.phase === 'armed' && v.questionId && v.tOpen !== null);
  await sleep(250); // кнопки открываются через 150 мс после выбора номинала
  const { questionId, tOpen } = phones[0].view;
  phones[0].send({ type: 'buzz', questionId, tServer: tOpen + 100 });
  await host.see('ответ игрока', (v) => v.phase === 'answering');
  host.send({ type: 'judge', verdict: 'correct' });
  await host.see('очки за ответ', (v) => v.phase === 'idle' && v.players.find((p) => p.name === 'Аня')?.score === 30);
  host.send({ type: 'finishGame' });
  await host.see('итоги', (v) => v.phase === 'finished' && !v.unsaved);
  for (const c of [host, ...phones]) c.close();
}

async function checkHistory(base) {
  const { games } = await (await fetch(`${base}/api/games`)).json();
  assert(games.length === 1 && games[0].title === 'Пробная игра', `в истории не та игра: ${JSON.stringify(games)}`);
  const csv = await (await fetch(`${base}/api/games/results.csv`)).text();
  assert(csv.includes(';1;Аня;30;30') && csv.includes(';2;Борис;0;0'), `неверный CSV: ${csv}`);
}

/* ───────────── ход проверки ───────────── */

async function main() {
  assert(existsSync(target), `нет файла ${target}`);
  // Номер в пакете и тег релиза обязаны совпадать: по ним пульт решает, есть ли обновление.
  if (process.env.GITHUB_REF_TYPE === 'tag') {
    const tag = process.env.GITHUB_REF_NAME;
    assert(tag === `v${version}`, `тег ${tag} не совпадает с версией ${version} в packages/server/package.json`);
  }
  mkdirSync(appDir);
  copyFileSync(target, join(appDir, basename(target)));
  const port = await freePort();
  const base = `http://localhost:${port}`;

  let program = await step('программа запускается', () => startProgram(port));
  await step(`версия ${version}`, async () => {
    const { current } = await (await fetch(`${base}/api/update`)).json();
    assert(current === version, `программа сообщает версию ${current}`);
  });

  const debugPort = await freePort();
  const browser = run(
    findBrowser(),
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${join(work, 'browser')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const tab = await step('браузер готов', () => openTab(debugPort));
  await step('пульт открывается', () => tab.expect(`${base}/host`, 'Новая игра'));
  await step('экран игрока открывается', () => tab.expect(`${base}/play`, 'Войти'));
  await step('табло открывается', () => tab.expect(`${base}/board`, 'Ждём ведущего'));

  await step('игра проходит от лобби до итогов', () => playGame(base, port));
  await step('итоги в истории и CSV', () => checkHistory(base));

  await kill(program);
  program = await step('перезапуск после обрыва', () => startProgram(port));
  await step('игра сохранилась, пульт её показывает', async () => {
    await checkHistory(base);
    await tab.expect(`${base}/host`, 'Пробная игра');
  });
  await step('резервная копия сделана', () => {
    const dir = join(appDir, 'data', 'backups');
    assert(existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.db')), `нет копии в ${dir}`);
  });
  tab.close();
  await kill(browser);
  await kill(program);
}

console.log(`\n▶ Пробный запуск: ${target}`);
const guard = setTimeout(() => finish(new Error(`проверка не уложилась в ${TOTAL_MS / 1000} с`)), TOTAL_MS);

async function finish(error) {
  clearTimeout(guard);
  await Promise.all([...children].map(kill));
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (e) {
    console.warn(`Не удалось убрать ${work}: ${e.message}`);
  }
  if (error) {
    console.error(`\n✘ Пробный запуск не прошёл: ${error.message}`);
    console.error(`\nВывод программы:\n${output.trim() || '(пусто)'}`);
    process.exit(1);
  }
  console.log('\n✔ Программа работает');
  process.exit(0);
}

main().then(() => finish(), finish);
