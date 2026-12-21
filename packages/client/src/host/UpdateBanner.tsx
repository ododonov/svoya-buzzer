import type { UpdateStatus } from '@svoya/shared';
import { useEffect, useState } from 'react';
import { hostPost } from './api';

/** Как часто спрашивать сервер, пока пульт открыт (сам GitHub он проверяет раз в 6 ч). */
const POLL_MS = 30 * 60 * 1000;
/** Пока идёт скачивание или перезапуск — часто. */
const FAST_POLL_MS = 1000;
/** Сколько ждать новую версию после перезапуска, прежде чем попросить запустить вручную. */
const RESTART_WAIT_MS = 90_000;

async function fetchStatus(): Promise<UpdateStatus | null> {
  try {
    const r = await fetch('/api/update', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as UpdateStatus) : null;
  } catch {
    return null; // сервер перезапускается или недоступен
  }
}

/**
 * Версия программы и обновление с пульта. `status` — последний ответ сервера; во время
 * перезапуска пульт ждёт, пока ответит новая версия, и перезагружает страницу.
 */
export function useUpdate() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  /** Версия, до которой обновляемся; пока не null — ждём перезапуска. */
  const [target, setTarget] = useState<string | null>(null);
  const [restartStuck, setRestartStuck] = useState(false);

  const busyState = status?.state === 'downloading' || status?.state === 'restarting' || target !== null;

  useEffect(() => {
    let alive = true;
    const tick = () =>
      void fetchStatus().then((s) => {
        if (!alive) return;
        if (target !== null) {
          // Ответила новая версия — перезагружаем пульт со свежим фронтендом.
          if (s && s.current === target) window.location.reload();
          return;
        }
        if (s) {
          setStatus(s);
          if (s.state === 'restarting' && s.latest) setTarget(s.latest);
        }
      });
    tick();
    const t = window.setInterval(tick, busyState ? FAST_POLL_MS : POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [busyState, target]);

  useEffect(() => {
    if (target === null) return;
    const t = window.setTimeout(() => setRestartStuck(true), RESTART_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [target]);

  const install = async () => {
    const r = await hostPost('/api/update/install', {});
    setStatus((await r.json()) as UpdateStatus);
  };

  const recheck = async () => {
    const r = await hostPost('/api/update/check', {});
    setStatus((await r.json()) as UpdateStatus);
  };

  return { status, target, restartStuck, install, recheck };
}

export type UpdateApi = ReturnType<typeof useUpdate>;

/** Номер версии в шапке пульта; по клику — проверить обновления заново. */
export function VersionBadge({ update }: { update: UpdateApi }) {
  const [checking, setChecking] = useState(false);
  const s = update.status;
  if (!s) return null;
  const title = s.error
    ? s.error
    : s.latest
      ? s.available
        ? `Доступна версия ${s.latest}`
        : 'Установлена последняя версия'
      : 'Нажмите, чтобы проверить обновления';
  return (
    <button
      type="button"
      className="link host-version"
      title={`${title}. Нажмите, чтобы проверить ещё раз.`}
      disabled={checking}
      onClick={() => {
        setChecking(true);
        update
          .recheck()
          .catch(() => {})
          .finally(() => setChecking(false));
      }}
    >
      {checking ? 'проверяем…' : `версия ${s.current}`}
    </button>
  );
}

/** Плашка «Доступна новая версия» под шапкой пульта. */
export function UpdateBanner({ update }: { update: UpdateApi }) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const s = update.status;

  if (update.target !== null) {
    return (
      <div className="update-banner" role="status">
        {update.restartStuck ? (
          <>
            Новая версия {update.target} установлена, но программа не перезапустилась. Запустите svoya-buzzer.exe
            вручную и обновите эту страницу.
          </>
        ) : (
          <>Устанавливаем версию {update.target}: программа перезапускается, пульт обновится сам…</>
        )}
      </div>
    );
  }
  if (!s || !s.available) return null;

  if (s.state === 'downloading') {
    const pct = s.progress === null ? '' : ` ${Math.round(s.progress * 100)}%`;
    return (
      <div className="update-banner" role="status">
        <span>
          Скачиваем версию {s.latest}…{pct}
        </span>
        <progress max={1} value={s.progress ?? undefined} />
      </div>
    );
  }

  const install = () => {
    setSending(true);
    setError(null);
    update
      .install()
      .catch((e: Error) => setError(e.message))
      .finally(() => setSending(false));
  };

  return (
    <div className="update-banner" role="status">
      <div className="update-banner-row">
        <span>
          <b>Доступна версия {s.latest}</b> (сейчас {s.current})
        </span>
        {s.installable && (
          <button
            type="button"
            className="primary"
            disabled={s.busy || sending}
            title={s.busy ? 'Обновить можно, когда нет игры: завершите или отмените текущую' : undefined}
            onClick={install}
          >
            Обновить
          </button>
        )}
        {s.releaseUrl && (
          <a className="button-link" href={s.releaseUrl} target="_blank" rel="noreferrer">
            {s.installable ? 'Что нового' : 'Скачать с GitHub'}
          </a>
        )}
      </div>
      {s.installable && s.busy && <div className="muted">Обновить можно после игры: завершите или отмените текущую.</div>}
      {s.installable && !s.busy && (
        <div className="muted">Программа скачает новую версию и перезапустится. Игры и настройки сохранятся.</div>
      )}
      {(error ?? (s.state === 'failed' ? s.error : null)) && (
        <div className="update-error">{error ?? s.error}</div>
      )}
    </div>
  );
}
