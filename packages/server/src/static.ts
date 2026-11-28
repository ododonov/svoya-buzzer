import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';

/** Источник файлов собранного фронтенда: папка на диске или ресурсы внутри .exe. */
export interface StaticSource {
  /** Содержимое файла по пути относительно корня сборки (`index.html`, `assets/app.js`); null — нет файла. */
  get(path: string): Buffer | null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
};

/** Папка со сборкой Vite (режим `npm start`). */
export function diskStatic(dir: string): StaticSource | null {
  const root = resolve(dir);
  if (!existsSync(join(root, 'index.html'))) return null;
  return {
    get(path) {
      const full = resolve(root, path);
      // Не выпускаем за пределы папки сборки.
      if (relative(root, full).startsWith('..') || !full.startsWith(root + sep)) return null;
      try {
        return statSync(full).isFile() ? readFileSync(full) : null;
      } catch {
        return null;
      }
    },
  };
}

/** Все файлы папки списком относительных путей с прямыми слешами — для сборки .exe. */
export function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? listFiles(full, base) : [relative(base, full).split(sep).join('/')];
  });
}

interface SeaModule {
  isSea(): boolean;
  getRawAsset(key: string): ArrayBuffer;
  getAssetKeys?(): string[];
}

/** Модуль node:sea, если процесс запущен как единый исполняемый файл. */
export function seaModule(): SeaModule | null {
  try {
    const sea = process.getBuiltinModule('node:sea') as SeaModule | undefined;
    return sea?.isSea() ? sea : null;
  } catch {
    return null;
  }
}

export const SEA_WEB_PREFIX = 'web/';

/** Фронтенд, вшитый в .exe как ресурсы с ключами `web/<путь>`. */
export function seaStatic(sea: SeaModule): StaticSource {
  const keys = new Set(sea.getAssetKeys?.() ?? []);
  const cache = new Map<string, Buffer>();
  return {
    get(path) {
      const key = SEA_WEB_PREFIX + path;
      if (keys.size > 0 && !keys.has(key)) return null;
      const hit = cache.get(key);
      if (hit) return hit;
      try {
        const buf = Buffer.from(sea.getRawAsset(key));
        cache.set(key, buf);
        return buf;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Раздача фронтенда: файлы из `assets/` и прочие существующие файлы — как есть,
 * любой другой путь (`/`, `/host`, `/play`) — index.html, маршрут выбирает клиент.
 * Возвращает false, если запрос не про статику.
 */
export function serveStatic(req: IncomingMessage, res: ServerResponse, source: StaticSource): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = new URL(req.url ?? '/', 'http://localhost');
  let path: string;
  try {
    path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return false;
  }
  if (path.startsWith('api/') || path.includes('\0')) return false;

  let body = path ? source.get(path) : null;
  let file = path;
  if (!body) {
    // Отсутствующий файл с расширением — 404, путь без расширения — страница приложения.
    if (extname(path) !== '') return false;
    body = source.get('index.html');
    file = 'index.html';
    if (!body) return false;
  }

  const hashed = file.startsWith('assets/');
  res.writeHead(200, {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': body.length,
    // Файлы Vite с хешем в имени можно кешировать навсегда, index.html — никогда.
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
