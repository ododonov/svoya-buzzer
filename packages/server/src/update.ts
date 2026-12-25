import { open, rename, rm } from 'node:fs/promises';
import { compareVersions, parseVersion, type UpdateStatus } from '@svoya/shared';

export type FetchFn = typeof fetch;

/**
 * Страница последнего релиза в публичном репозитории: GitHub перенаправляет с неё на тег
 * (…/releases/tag/v0.7.0). Не API: у анонимного API лимит на IP-адрес, и общий
 * интернет клуба может его исчерпать. Вход в GitHub не нужен.
 */
export const RELEASES_URL = 'https://github.com/ododonov/svoya-buzzer/releases';
export const LATEST_URL = `${RELEASES_URL}/latest`;
/** Файл программы в релизе (его публикует .github/workflows/release.yml). */
export const EXE_ASSET = 'svoya-buzzer.exe';
/** Как часто перепроверять релиз, пока пульт открыт. */
const RECHECK_MS = 6 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 10_000;
/** Скачивание exe (~100 МБ) по медленному интернету. */
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

interface Release {
  version: string;
  url: string | null;
  asset: { url: string; size: number } | null;
}

export class UpdateError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export interface UpdaterOptions {
  /** Версия запущенной программы. */
  version: string;
  /** Путь к запущенному exe; null — запуск из исходников, установка кнопкой недоступна. */
  exePath: string | null;
  /** Перезапуск после подмены exe: закрыть сервер, запустить новый exe, выйти. */
  restart: () => void;
  /** Перед заменой exe: резервная копия данных. Ошибка отменяет обновление. */
  beforeInstall?: () => void;
  fetch?: FetchFn;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * Обновление программы с пульта. Проверка — запрос к GitHub API; установка — скачать
 * новый exe рядом (`.new`), переименовать запущенный в `.old` (Windows позволяет
 * переименовать работающий exe, но не перезаписать), поставить новый на его место и
 * перезапуститься. Папка data не трогается. `.old` удаляется при следующем запуске.
 */
export class Updater {
  private release: Release | null = null;
  private checkedAt: number | null = null;
  private checking: Promise<void> | null = null;
  private state: UpdateStatus['state'] = 'idle';
  private progress: number | null = null;
  private error: string | null = null;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(private readonly options: UpdaterOptions) {
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  get version(): string {
    return this.options.version;
  }

  /** Состояние для пульта; `busy` — идёт игра. */
  status(busy: boolean): UpdateStatus {
    const latest = this.release?.version ?? null;
    const available = latest !== null && compareVersions(latest, this.options.version) > 0;
    return {
      current: this.options.version,
      latest,
      available,
      releaseUrl: this.release?.url ?? null,
      installable: available && this.options.exePath !== null && this.release?.asset != null,
      busy,
      state: this.state,
      progress: this.progress,
      error: this.error,
    };
  }

  /** Проверить релиз, если ещё не проверяли или проверяли давно (`force` — в любом случае). */
  async check(force = false): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'failed') return;
    if (!force && this.checkedAt !== null && this.now() - this.checkedAt < RECHECK_MS) return;
    this.checking ??= this.fetchRelease().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async fetchRelease(): Promise<void> {
    try {
      const res = await this.fetchFn(LATEST_URL, {
        headers: { 'user-agent': 'svoya-buzzer' },
        redirect: 'manual',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      void res.body?.cancel();
      // Обычно — 302 на страницу тега; если перенаправление всё же прошло, тег в res.url.
      const location = res.headers.get('location') ?? (res.ok ? res.url : null);
      if (!location) throw new Error(`GitHub ответил ${res.status}`);
      const release = releaseFromUrl(location);
      if (!release) throw new Error('GitHub не сообщил номер последней версии');
      this.release = release;
      this.error = null;
      if (this.state === 'failed') this.state = 'idle';
    } catch (e) {
      // Нет интернета — обычное дело: пульт просто не покажет плашку.
      this.error = `Не удалось проверить обновления: ${(e as Error).message}`;
    }
    this.checkedAt = this.now();
  }

  /**
   * Начать установку: проверки — сразу (ошибка уходит пульту), скачивание и подмена —
   * в фоне; пульт следит по `status()`. После подмены — `restart()`.
   */
  install(busy: boolean): void {
    if (busy) throw new UpdateError('Идёт игра. Завершите или отмените её, затем обновите программу.');
    if (this.state === 'downloading' || this.state === 'restarting') throw new UpdateError('Обновление уже идёт.');
    const status = this.status(busy);
    if (!status.available) throw new UpdateError('Новой версии нет.');
    const exePath = this.options.exePath;
    const asset = this.release?.asset;
    if (!exePath || !asset) throw new UpdateError('Обновить кнопкой можно только программу, запущенную из svoya-buzzer.exe.');

    this.state = 'downloading';
    this.progress = 0;
    this.error = null;
    void this.download(exePath, asset).then(
      () => {
        this.state = 'restarting';
        this.progress = 1;
        this.options.log?.(`Установлена версия ${status.latest}, перезапуск…`);
        // Пусть пульт успеет увидеть «перезапуск» до того, как сервер закроется.
        setTimeout(() => this.options.restart(), 1500);
      },
      (e: Error) => {
        this.state = 'failed';
        this.progress = null;
        this.error = `Не удалось обновить: ${e.message}`;
        this.options.log?.(this.error);
      },
    );
  }

  private async download(exePath: string, asset: { url: string; size: number }): Promise<void> {
    const next = `${exePath}.new`;
    const old = `${exePath}.old`;
    const res = await this.fetchFn(asset.url, {
      headers: { accept: 'application/octet-stream', 'user-agent': 'svoya-buzzer' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (res.status === 404) throw new Error(`в релизе нет файла ${EXE_ASSET}`);
    if (!res.ok || !res.body) throw new Error(`GitHub ответил ${res.status}`);
    const total = Number(res.headers.get('content-length')) || asset.size;

    const file = await open(next, 'w');
    let received = 0;
    let head = '';
    try {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
        if (head.length < 2) head += Buffer.from(chunk.subarray(0, 2 - head.length)).toString('latin1');
        await file.write(chunk);
        received += chunk.length;
        if (total > 0) this.progress = Math.min(1, received / total);
      }
    } finally {
      await file.close();
    }
    if ((total > 0 && received !== total) || head !== 'MZ') {
      await rm(next, { force: true });
      throw new Error('файл скачался не полностью или повреждён — попробуйте ещё раз');
    }

    try {
      this.options.beforeInstall?.();
    } catch (e) {
      await rm(next, { force: true });
      throw new Error(`не удалось сделать резервную копию игр (${(e as Error).message})`);
    }

    await rm(old, { force: true });
    await rename(exePath, old);
    try {
      await rename(next, exePath);
    } catch (e) {
      await rename(old, exePath);
      throw e;
    }
  }

  /** Убрать остатки прошлого обновления. Старый exe мог ещё не закрыться — тогда попробуем позже. */
  async cleanup(retries = 5, delayMs = 3000): Promise<void> {
    const exePath = this.options.exePath;
    if (!exePath) return;
    for (let i = 0; i <= retries; i++) {
      try {
        await rm(`${exePath}.old`, { force: true });
        await rm(`${exePath}.new`, { force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
}

/** Адрес страницы тега (…/releases/tag/v0.7.0) → версия, страница релиза и ссылка на exe. */
export function releaseFromUrl(location: string): Release | null {
  const m = /\/releases\/tag\/([^/?#]+)\/?(?:[?#].*)?$/.exec(location);
  const tag = m ? decodeURIComponent(m[1]!) : null;
  if (!tag || !parseVersion(tag)) return null;
  return {
    version: tag.replace(/^v/, ''),
    url: `${RELEASES_URL}/tag/${tag}`,
    // Размер файла заранее неизвестен — берётся из ответа при скачивании.
    asset: { url: `${RELEASES_URL}/download/${tag}/${EXE_ASSET}`, size: 0 },
  };
}
