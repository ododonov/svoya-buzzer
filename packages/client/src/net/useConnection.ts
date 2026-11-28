import { useEffect, useState, useSyncExternalStore } from 'react';
import { Connection, type ConnectionStatus } from './Connection';

/** Одно соединение на страницу: создаётся при монтировании, закрывается при размонтировании. */
export function useConnection(): Connection {
  const [conn] = useState(() => new Connection());
  useEffect(() => {
    conn.start();
    return () => conn.stop();
  }, [conn]);
  return conn;
}

export function useConnectionStatus(conn: Connection): ConnectionStatus {
  return useSyncExternalStore(
    (cb) => conn.onStatus(cb),
    () => conn.status,
  );
}

/** Пинг по лучшему замеру; обновляется после каждого pong. */
export function useRtt(conn: Connection): number | null {
  return useSyncExternalStore(
    (cb) => conn.onSync(cb),
    () => conn.rtt,
  );
}
