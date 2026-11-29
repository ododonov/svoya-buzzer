import type { PlayerView } from '@svoya/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Connection } from '../net/Connection';
import { playerScreen, type ArmInfo, type PlayerScreen } from './screen';
import { loadCreds, saveCreds, type PlayerCreds } from './storage';

const NO_GAME_RETRY_MS = 2_000;

const JOIN_ERRORS: Record<string, string> = {
  name_taken: 'Это имя уже занято — выберите другое',
  game_full: 'В игре уже нет мест',
  invalid_phase: 'Игра уже завершена',
  bad_message: 'Имя должно быть от 1 до 20 символов',
};

export interface PlayerState {
  /** Имя введено и сохранено; null — показываем форму входа. */
  creds: PlayerCreds | null;
  view: PlayerView | null;
  screen: PlayerScreen | null;
  /** Ошибка входа или служебное сообщение для формы. */
  notice: string | null;
  /** Сервер работает, но игру ещё не создали. */
  waitingForGame: boolean;
  join(name: string): void;
  /** Нажатие: e.timeStamp из pointerdown (часы performance.now). */
  buzz(timeStamp: number): void;
  leave(): void;
}

/** Логика экрана игрока: вход, переподключение, состояние кнопки, нажатие. */
export function usePlayer(conn: Connection): PlayerState {
  const [creds, setCreds] = useState<PlayerCreds | null>(() => loadCreds());
  const [view, setView] = useState<PlayerView | null>(null);
  const [arm, setArm] = useState<ArmInfo | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [waitingForGame, setWaitingForGame] = useState(false);
  const [tick, setTick] = useState(0);

  const credsRef = useRef(creds);
  credsRef.current = creds;
  const joinPending = useRef(false);
  const retryTimer = useRef<number | null>(null);

  const sendJoin = useCallback(() => {
    const c = credsRef.current;
    if (!c) return;
    joinPending.current = conn.send(c.token ? { type: 'join', name: c.name, token: c.token } : { type: 'join', name: c.name });
  }, [conn]);

  const forget = useCallback((message: string | null) => {
    setCreds(null);
    saveCreds(null);
    setView(null);
    setNotice(message);
  }, []);

  // Вход при каждом (пере)подключении; первый вход по форме отправляет join().
  // Первый снимок после переподключения принимается всегда: сервер мог перезапуститься
  // и начать нумерацию версий заново.
  const acceptAnyVersion = useRef(true);
  useEffect(
    () =>
      conn.onOpen(() => {
        acceptAnyVersion.current = true;
        sendJoin();
      }),
    [conn, sendJoin],
  );

  useEffect(
    () =>
      conn.onMessage((m) => {
        switch (m.type) {
          case 'joined': {
            joinPending.current = false;
            setWaitingForGame(false);
            setNotice(null);
            const c = credsRef.current;
            if (c) {
              const next = { name: c.name, token: m.token };
              setCreds(next);
              saveCreds(next);
            }
            return;
          }
          case 'state': {
            if (m.view.role !== 'player') return;
            const next = m.view;
            const force = acceptAnyVersion.current;
            acceptAnyVersion.current = false;
            setView((prev) => (!force && prev && prev.version > next.version ? prev : next));
            return;
          }
          case 'arm':
            setArm({ questionId: m.questionId, tOpen: m.tOpen });
            return;
          case 'error':
            if (m.code === 'kicked') return forget('Ведущий удалил вас из игры');
            if (m.code === 'new_game') {
              // Ведущий создал новую игру: входим заново под тем же именем, без старого токена.
              const c = credsRef.current;
              if (c) {
                const next = { name: c.name };
                credsRef.current = next;
                setCreds(next);
                saveCreds(next);
              }
              setView(null);
              sendJoin();
              return;
            }
            if (!joinPending.current) return;
            joinPending.current = false;
            if (m.code === 'no_game') {
              setWaitingForGame(true);
              if (retryTimer.current === null) {
                retryTimer.current = window.setTimeout(() => {
                  retryTimer.current = null;
                  sendJoin();
                }, NO_GAME_RETRY_MS);
              }
              return;
            }
            forget(JOIN_ERRORS[m.code] ?? m.message);
            return;
        }
      }),
    [conn, sendJoin, forget],
  );

  useEffect(
    () => () => {
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    },
    [],
  );

  const serverNow = conn.serverNow();
  const screen = view ? playerScreen(view, arm, pressed, serverNow) : null;

  // Перерисовка в момент открытия кнопок по часам телефона (5.2). Таймер заводится заново
  // при каждой перерисовке, пока кнопка ещё «ждёт»: браузер может разбудить таймер на долю
  // миллисекунды раньше (время на телефонах округляется), а оценка часов — сдвинуться.
  // Раньше таймер срабатывал один раз, и экран мог застрять на «Ждём» до следующего
  // события с сервера (например, до «Начать отсчёт»).
  const armingAt = screen?.kind === 'arming' ? screen.tOpen : null;
  useEffect(() => {
    if (armingAt === null) return;
    const local = conn.clock.toClient(armingAt);
    const delay = local === null ? 50 : Math.min(1000, Math.max(0, local - performance.now()) + 2);
    const t = window.setTimeout(() => setTick((x) => x + 1), delay);
    return () => window.clearTimeout(t);
  }, [armingAt, conn, tick]);

  // Пока часы не синхронизированы, а снимок уже есть — перепроверяем после замеров.
  useEffect(() => conn.onSync(() => serverNow === null && setTick((x) => x + 1)), [conn, serverNow]);

  // Вибрация, когда право ответа досталось нам (iOS не поддерживает — останется цвет).
  const youKey = screen?.kind === 'you' ? view?.questionId : null;
  useEffect(() => {
    if (youKey) navigator.vibrate?.(300);
  }, [youKey]);

  const join = useCallback(
    (name: string) => {
      const next = { name: name.trim() };
      credsRef.current = next;
      setCreds(next);
      saveCreds(next);
      setNotice(null);
      if (conn.status === 'open') sendJoin();
    },
    [conn, sendJoin],
  );

  const buzz = useCallback(
    (timeStamp: number) => {
      if (screen?.kind !== 'open') return;
      const tServer = conn.clock.toServer(timeStamp);
      if (tServer === null) return;
      if (conn.send({ type: 'buzz', questionId: screen.questionId, tServer })) setPressed(screen.questionId);
    },
    [conn, screen],
  );

  const leave = useCallback(() => forget(null), [forget]);

  return { creds, view, screen, notice, waitingForGame, join, buzz, leave };
}
