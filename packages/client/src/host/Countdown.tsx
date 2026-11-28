import { useEffect, useState } from 'react';
import type { Connection } from '../net/Connection';

/** Секунды до серверного дедлайна; обновляется 10 раз в секунду. */
export function useSecondsLeft(conn: Connection, deadline: number | null): number | null {
  const [now, setNow] = useState(() => conn.serverNow());
  useEffect(() => {
    if (deadline === null) return;
    setNow(conn.serverNow());
    const t = window.setInterval(() => setNow(conn.serverNow()), 100);
    return () => window.clearInterval(t);
  }, [conn, deadline]);
  if (deadline === null || now === null) return null;
  return Math.max(0, (deadline - now) / 1000);
}

export function Countdown({ conn, deadline, label }: { conn: Connection; deadline: number | null; label: string }) {
  const left = useSecondsLeft(conn, deadline);
  if (left === null) return null;
  return (
    <div className={`countdown${left <= 3 ? ' countdown-low' : ''}`}>
      <span className="countdown-label">{label}</span>
      <span className="countdown-value">{Math.ceil(left)}</span>
    </div>
  );
}
