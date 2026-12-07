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

const RENAME_ERRORS: Record<string, string> = {
  name_taken: 'Это имя уже занято — выберите другое',
  invalid_phase: 'Игра уже завершена — имя не поменять',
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
  /**
   * Ведущий создал новую игру, а этот телефон в неё не входил. Игрок сам решает,
   * войти ли под прежним именем — лобби новой игры начинается пустым.
   */
  newGameOffer: boolean;
  /** Ошибка смены имени; null — нет. */
  renameError: string | null;
  join(name: string): void;
  /** Войти в новую игру под прежним именем. */
  joinNewGame(): void;
  /** Сменить имя, оставаясь тем же игроком со своим счётом. */
  rename(name: string): void;
  clearRenameError(): void;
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
  const [newGameOffer, setNewGameOffer] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const credsRef = useRef(creds);
  credsRef.current = creds;
  const joinPending = useRef(false);
  const renamePending = useRef(false);
  /**
   * Игрок сам попросил войти (форма имени или «Войти в новую игру»). Пока он ещё
   * не вошёл, сервер может создать для него место. Остальные входы — автоматические
   * переподключения (rejoin): они только возвращают на прежнее место.
   */
  const wantsToJoin = useRef(false);
  const offerShown = useRef(false);
  const retryTimer = useRef<number | null>(null);

  const sendJoin = useCallback(() => {
    const c = credsRef.current;
    if (!c || offerShown.current) return;
    const rejoin = wantsToJoin.current ? {} : { rejoin: true };
    joinPending.current = conn.send({ type: 'join', name: c.name, ...(c.token ? { token: c.token } : {}), ...rejoin });
  }, [conn]);

  const updateCreds = useCallback((next: PlayerCreds | null) => {
    credsRef.current = next;
    setCreds(next);
    saveCreds(next);
  }, []);

  const forget = useCallback(
    (message: string | null) => {
      updateCreds(null);
      setView(null);
      setNotice(message);
      offerShown.current = false;
      setNewGameOffer(false);
    },
    [updateCreds],
  );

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
            wantsToJoin.current = false;
            setWaitingForGame(false);
            setNotice(null);
            const c = credsRef.current;
            if (c) updateCreds({ name: c.name, token: m.token });
            return;
          }
          case 'state': {
            if (m.view.role !== 'player') return;
            const next = m.view;
            // Имя на сервере главное: его мог поменять ведущий или сам игрок. Сохраняем его,
            // чтобы и вход по имени (без токена) находил игрока.
            const c = credsRef.current;
            if (c && c.name !== next.me.name) {
              updateCreds({ ...c, name: next.me.name });
              renamePending.current = false;
              setRenameError(null);
            }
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
              // Ведущий создал новую игру (или телефон вернулся уже после этого): сами в неё
              // не входим — предлагаем игроку кнопку «Войти в новую игру».
              joinPending.current = false;
              const c = credsRef.current;
              if (c) updateCreds({ name: c.name });
              setView(null);
              offerShown.current = true;
              setNewGameOffer(true);
              return;
            }
            if (m.code === 'game_cancelled') {
              // Ведущий отменил игру в лобби: ждём, пока он создаст новую (придёт new_game).
              joinPending.current = false;
              const c = credsRef.current;
              if (c) updateCreds({ name: c.name });
              setView(null);
              setWaitingForGame(true);
              return;
            }
            if (renamePending.current && m.code !== 'rate_limited') {
              renamePending.current = false;
              setRenameError(RENAME_ERRORS[m.code] ?? m.message);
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
    [conn, sendJoin, forget, updateCreds],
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
      updateCreds({ name: name.trim() });
      setNotice(null);
      wantsToJoin.current = true;
      offerShown.current = false;
      setNewGameOffer(false);
      if (conn.status === 'open') sendJoin();
    },
    [conn, sendJoin, updateCreds],
  );

  const joinNewGame = useCallback(() => {
    wantsToJoin.current = true;
    offerShown.current = false;
    setNewGameOffer(false);
    if (conn.status === 'open') sendJoin();
  }, [conn, sendJoin]);

  const rename = useCallback(
    (name: string) => {
      setRenameError(null);
      renamePending.current = conn.send({ type: 'renameSelf', name: name.trim() });
      if (!renamePending.current) setRenameError('Нет связи с сервером — попробуйте ещё раз');
    },
    [conn],
  );

  const clearRenameError = useCallback(() => setRenameError(null), []);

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

  return {
    creds,
    view,
    screen,
    notice,
    waitingForGame,
    newGameOffer,
    renameError,
    join,
    joinNewGame,
    rename,
    clearRenameError,
    buzz,
    leave,
  };
}
