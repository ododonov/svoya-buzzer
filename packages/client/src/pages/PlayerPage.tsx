import { CLOCK_SYNC, PLAYER_NAME_MAX } from '@svoya/shared';
import { useEffect, useState, type FormEvent, type PointerEvent } from 'react';
import type { Connection } from '../net/Connection';
import { useConnection, useConnectionStatus, useRtt } from '../net/useConnection';
import type { PlayerScreen } from '../player/screen';
import { usePlayer } from '../player/usePlayer';
import { useWakeLock } from '../player/useWakeLock';

/** Экран игрока (7.2): форма имени, затем весь экран — одна кнопка. */
export function PlayerPage() {
  const conn = useConnection();
  const status = useConnectionStatus(conn);
  const player = usePlayer(conn);
  useWakeLock();

  return (
    <main className="player">
      {status !== 'open' && <div className="player-banner">Переподключаемся…</div>}
      {player.creds && player.newGameOffer ? (
        <NewGameOffer name={player.creds.name} onJoin={player.joinNewGame} onOtherName={player.leave} />
      ) : player.creds ? (
        <GameScreen conn={conn} player={player} />
      ) : (
        <JoinForm notice={player.notice} onJoin={player.join} />
      )}
    </main>
  );
}

function JoinForm({ notice, onJoin }: { notice: string | null; onJoin: (name: string) => void }) {
  const [name, setName] = useState('');
  const clean = name.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (clean) onJoin(clean);
  };
  return (
    <form className="join" onSubmit={submit}>
      <h1>Своя игра</h1>
      <label htmlFor="player-name">Ваше имя</label>
      <input
        id="player-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={PLAYER_NAME_MAX}
        autoComplete="nickname"
        autoFocus
        enterKeyHint="go"
      />
      {notice && <p className="join-notice">{notice}</p>}
      <button type="submit" disabled={!clean}>
        Войти
      </button>
      <p className="join-hint">Не выключайте экран и держите эту вкладку открытой во время игры.</p>
    </form>
  );
}

/** Ведущий создал новую игру: войти в неё под прежним именем или под другим. */
function NewGameOffer({ name, onJoin, onOtherName }: { name: string; onJoin: () => void; onOtherName: () => void }) {
  return (
    <div className="join">
      <h1>Своя игра</h1>
      <p className="join-lead">Ведущий начал новую игру</p>
      <button type="button" onClick={onJoin}>
        Войти как «{name}»
      </button>
      <button type="button" className="player-leave" onClick={onOtherName}>
        Войти под другим именем
      </button>
    </div>
  );
}

/** Смена имени без выхода из игры: счёт и место сохраняются. */
function RenameForm({
  current,
  error,
  onSave,
  onClose,
}: {
  current: string;
  error: string | null;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(current);
  const clean = name.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!clean) return;
    if (clean === current) onClose();
    else onSave(clean);
  };
  return (
    <form className="join player-rename" onSubmit={submit}>
      <label htmlFor="player-rename">Новое имя</label>
      <input
        id="player-rename"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={PLAYER_NAME_MAX}
        autoComplete="nickname"
        autoFocus
        enterKeyHint="done"
      />
      {error && <p className="join-notice">{error}</p>}
      <button type="submit" disabled={!clean}>
        Сохранить
      </button>
      <button type="button" className="player-leave" onClick={onClose}>
        Отмена
      </button>
    </form>
  );
}

interface ButtonLook {
  tone: 'idle' | 'open' | 'pressed' | 'you' | 'other';
  label: string;
  sub?: string;
}

function look(screen: PlayerScreen | null, waitingForGame: boolean): ButtonLook {
  if (!screen) return { tone: 'idle', label: waitingForGame ? 'Ждём ведущего' : 'Подключаемся…' };
  switch (screen.kind) {
    case 'lobby':
      return { tone: 'idle', label: 'Ждём начала игры' };
    case 'wait':
    case 'arming':
      return { tone: 'idle', label: 'Ждём' };
    case 'open':
      return { tone: 'open', label: 'Нажать!' };
    case 'pressed':
      return { tone: 'pressed', label: 'Нажато' };
    case 'you':
      return { tone: 'you', label: 'Твой ответ' };
    case 'other':
      return { tone: 'other', label: screen.name, sub: 'отвечает' };
    case 'answered':
      return { tone: 'other', label: 'Дан неверный ответ', sub: 'Ждём следующий вопрос' };
    case 'finished':
      return { tone: 'idle', label: 'Игра завершена', sub: `Ваш счёт: ${screen.score}` };
  }
}

function GameScreen({ conn, player }: { conn: Connection; player: ReturnType<typeof usePlayer> }) {
  const { view, screen } = player;
  const l = look(screen, player.waitingForGame);
  const [renaming, setRenaming] = useState(false);
  const name = view?.me.name ?? player.creds?.name ?? '';

  // Имя сменилось на сервере — закрываем форму.
  useEffect(() => setRenaming(false), [name]);

  if (renaming && view) {
    return (
      <RenameForm
        current={name}
        error={player.renameError}
        onSave={player.rename}
        onClose={() => {
          player.clearRenameError();
          setRenaming(false);
        }}
      />
    );
  }

  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    player.buzz(e.timeStamp);
  };

  return (
    <>
      <header className="player-top">
        <span className="player-name">{name}</span>
        <span className="player-top-right">
          {view && <span className="player-score">{view.me.score}</span>}
          <PingBadge conn={conn} />
        </span>
      </header>
      <div
        className={`player-button tone-${l.tone}`}
        role="button"
        aria-live="assertive"
        aria-disabled={l.tone !== 'open'}
        onPointerDown={onPointerDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="player-button-label">{l.label}</span>
        {l.sub && <span className="player-button-sub">{l.sub}</span>}
        {screen?.kind === 'you' && <AnswerTimer conn={conn} deadline={screen.answerDeadline} />}
        {view?.value != null && (screen?.kind === 'arming' || screen?.kind === 'open' || screen?.kind === 'wait') && (
          <span className="player-button-value">{view.value}</span>
        )}
      </div>
      {screen === null ? (
        // Ещё не в игре (ждём ведущего или подключаемся) — можно вернуться к вводу имени.
        <button type="button" className="player-leave" onClick={player.leave}>
          Сменить имя
        </button>
      ) : (
        (screen.kind === 'lobby' || screen.kind === 'wait') && (
          <button type="button" className="player-leave" onClick={() => setRenaming(true)}>
            Сменить имя
          </button>
        )
      )}
    </>
  );
}

/** Обратный отсчёт таймера на ответ по часам сервера. */
function AnswerTimer({ conn, deadline }: { conn: Connection; deadline: number | null }) {
  const [now, setNow] = useState(() => conn.serverNow());
  useEffect(() => {
    if (deadline === null) return;
    const t = window.setInterval(() => setNow(conn.serverNow()), 200);
    return () => window.clearInterval(t);
  }, [conn, deadline]);
  if (deadline === null || now === null) return null;
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  return <span className="player-button-timer">{left}</span>;
}

/** Пинг до сервера в углу экрана: игрок видит, что связь в порядке (красный — больше 300 мс). */
function PingBadge({ conn }: { conn: Connection }) {
  const rtt = useRtt(conn);
  if (rtt === null) return null;
  const slow = rtt > CLOCK_SYNC.highRttWarnMs;
  return <span className={`player-ping${slow ? ' is-slow' : ''}`}>{Math.round(rtt)} мс</span>;
}
