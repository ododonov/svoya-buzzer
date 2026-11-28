/**
 * Сборка единого исполняемого файла (N6): release/svoya-buzzer.exe.
 *
 *   1. Vite собирает фронтенд в packages/client/dist.
 *   2. esbuild собирает сервер со всеми зависимостями в один CommonJS-файл.
 *   3. Node.js (--build-sea) вшивает этот файл и фронтенд-ресурсы в копию node.exe.
 *
 * Запуск: npm run build:exe
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
const release = join(root, 'release');
const webDir = join(root, 'packages', 'client', 'dist');
const exeName = process.platform === 'win32' ? 'svoya-buzzer.exe' : 'svoya-buzzer';

const step = (msg) => console.log(`\n▶ ${msg}`);
const check = (r, what) => {
  if (r.status !== 0) {
    console.error(`Команда завершилась с ошибкой: ${what}`);
    process.exit(r.status ?? 1);
  }
};
// npm на Windows — это .cmd, его можно запустить только через оболочку: передаём одной строкой.
const npm = (args) => check(spawnSync(`npm ${args}`, { cwd: root, stdio: 'inherit', shell: true }), `npm ${args}`);
// Node запускаем напрямую, без оболочки: путь к node.exe содержит пробелы.
const node = (args) => check(spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }), `node ${args.join(' ')}`);
const listFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)],
  );

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(release, { recursive: true });

step('Сборка фронтенда (Vite)');
npm('run build -w @svoya/client');

step('Сборка сервера в один файл (esbuild)');
await build({
  entryPoints: [join(root, 'packages', 'server', 'src', 'index.ts')],
  outfile: join(out, 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // Необязательные ускорители ws: без них библиотека работает на чистом JS.
  external: ['bufferutil', 'utf-8-validate'],
  legalComments: 'none',
  logLevel: 'warning',
});

step('Упаковка в исполняемый файл (Node.js SEA)');
const assets = Object.fromEntries(
  listFiles(webDir).map((file) => ['web/' + relative(webDir, file).split(sep).join('/'), file]),
);
const output = join(release, exeName);
rmSync(output, { force: true });
const config = {
  main: join(out, 'server.cjs'),
  output,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
  assets,
};
writeFileSync(join(out, 'sea-config.json'), JSON.stringify(config, null, 2));
node(['--build-sea', join(out, 'sea-config.json')]);

copyFileSync(join(root, 'docs', 'first-run.md'), join(release, 'Как запустить.md'));

const mb = (statSync(output).size / 1024 / 1024).toFixed(0);
console.log(`\n✔ Готово: ${relative(root, output)} (${mb} МБ), ресурсов фронтенда: ${Object.keys(assets).length}`);
