import { useEffect } from 'react';

/**
 * Не даём экрану погаснуть (риск из раздела 11). Wake Lock API работает только
 * в защищённом контексте (HTTPS или localhost); по обычному http в локальной сети
 * браузер его не даёт — тогда экран игрока подсказывает не выключать экран.
 */
export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible' || lock) return;
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (cancelled) void l.release();
          else {
            lock = l;
            l.addEventListener('release', () => {
              lock = null;
            });
          }
        })
        .catch(() => {
          // нет разрешения или незащищённый контекст — просто без блокировки
        });
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    document.addEventListener('pointerdown', acquire, { once: true });
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', acquire);
      document.removeEventListener('pointerdown', acquire);
      void lock?.release();
    };
  }, []);
}
