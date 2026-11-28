import type { HostMessage, HostView } from '@svoya/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Connection, ConnectionStatus } from '../net/Connection';
import { useConnection, useConnectionStatus } from '../net/useConnection';

export interface HostToast {
  id: number;
  text: string;
}

export interface HostApi {
  conn: Connection;
  status: ConnectionStatus;
  view: HostView | null;
  toast: HostToast | null;
  /** Пульт открыт не с ноутбука-сервера или токен не принят. */
  authError: string | null;
  send(msg: Exclude<HostMessage, { type: 'hostAuth' }>): void;
}

/** Пульт ведущего: соединение, авторизация по токену с localhost, полный снимок. */
export function useHost(): HostApi {
  const conn = useConnection();
  const status = useConnectionStatus(conn);
  const [view, setView] = useState<HostView | null>(null);
  const [toast, setToast] = useState<HostToast | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const acceptAnyVersion = useRef(true);

  useEffect(
    () =>
      conn.onOpen(() => {
        acceptAnyVersion.current = true;
        fetch('/api/host-token')
          .then(async (r) => {
            if (!r.ok) throw new Error('forbidden');
            const { token } = (await r.json()) as { token: string };
            conn.send({ type: 'hostAuth', token });
            setAuthError(null);
          })
          .catch(() => setAuthError('Пульт открывается только на ноутбуке, где запущен сервер (http://localhost)'));
      }),
    [conn],
  );

  useEffect(
    () =>
      conn.onMessage((m) => {
        if (m.type === 'state' && m.view.role === 'host') {
          const next = m.view;
          const force = acceptAnyVersion.current;
          acceptAnyVersion.current = false;
          setView((prev) => (!force && prev && prev.version > next.version ? prev : next));
        } else if (m.type === 'error') {
          if (m.code === 'unauthorized') setAuthError('Сервер не принял пульт. Обновите страницу.');
          setToast({ id: Date.now(), text: m.message });
        }
      }),
    [conn],
  );

  // Сообщение об ошибке скрывается само.
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const send = useCallback((msg: Exclude<HostMessage, { type: 'hostAuth' }>) => void conn.send(msg), [conn]);

  return { conn, status, view, toast, authError, send };
}
