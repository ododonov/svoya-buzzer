import { MAX_PLAYERS, type BoardDay, type BoardView } from '@svoya/shared';
import { useEffect, useState, type CSSProperties } from 'react';
import { badgeOf, leaderId, rank, useBoard, type PlayerBadge } from '../board/useBoard';
import { QrPair } from '../board/QrPair';
import { useJoinLink, useQr } from '../board/useJoinLink';
import { useSecondsLeft } from '../host/Countdown';
import type { Connection } from '../net/Connection';
import { useConnection, useConnectionStatus } from '../net/useConnection';

/**
 * Табло для проектора (/board, F14): в лобби — QR-код и подключившиеся игроки,
 * во время игры — счёт, статусы игроков и отсчёт, в конце — итоги, между боями — таблица дня.
 * Только показывает: управлять игрой с табло нельзя.
 */
export function BoardPage() {
  const conn = useConnection();
  const status = useConnectionStatus(conn);
  const view = useBoard(conn);
  useIdleCursor();

  let body;
  if (!view || view.gameId === null) body = view?.day ? <Day day={view.day} /> : <Waiting />;
  else if (view.phase === 'lobby') body = <Lobby view={view} />;
  else if (view.phase === 'finished') body = <Finished key={view.gameId} view={view} />;
  else body = <Game conn={conn} view={view} />;

  return (
    <main className="board">
      {status !== 'open' && <div className="board-offline">Нет связи с сервером…</div>}
      {body}
      <FullscreenButton />
    </main>
  );
}

function Waiting() {
  return (
    <div className="board-waiting">
      <div className="board-logo">Своя игра</div>
      <div className="board-sub">Ждём ведущего</div>
    </div>
  );
}

/** Сколько итоги боя держатся на табло, прежде чем смениться таблицей дня. */
const RESULTS_MS = 15_000;

/**
 * Бой завершён: сначала его итоги, затем таблица дня — до создания следующей игры.
 * Если итоги боя ещё не записались в базу, в таблице дня их нет — остаёмся на итогах.
 */
function Finished({ view }: { view: BoardView }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setShown(true), RESULTS_MS);
    return () => window.clearTimeout(t);
  }, []);
  const day = view.day;
  return shown && day?.games.some((g) => g.id === view.gameId) ? <Day day={day} /> : <Results view={view} />;
}

/** Сколько боёв помещается справа: одной колонкой крупно или двумя помельче. */
const GAMES_LARGE = 3;
const GAMES_MAX = 6;

const points = (n: number) => n.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Игра не идёт, а сегодня уже играли: игроки по очкам дня и результаты боёв. */
function Day({ day }: { day: BoardDay }) {
  const games = day.games.slice(0, GAMES_MAX);
  const hidden = day.games.length - games.length;
  return (
    <div className="board-day">
      <header className="board-day-header">
        <span className="board-title">Игровой день · {day.date.split('-').reverse().join('.')}</span>
        <span className="board-sub">Ждём ведущего</span>
      </header>
      <div className={`board-day-body${games.length > GAMES_LARGE ? ' is-many' : ''}`}>
        {/* Высота строки считается от числа игроков: таблица всегда помещается целиком. */}
        <table className="board-day-table" style={{ '--rows': day.players.length + 1 } as CSSProperties}>
          <thead>
            <tr>
              <th aria-label="Место" />
              <th>Игрок</th>
              <th>Бои</th>
              <th>Победы</th>
              <th>Очки дня</th>
            </tr>
          </thead>
          <tbody>
            {day.players.map((p) => (
              <tr key={p.name} className={p.place === null ? 'is-waiting' : p.place === 1 ? 'is-first' : ''}>
                <td>{p.place}</td>
                <td>{p.name}</td>
                <td>{p.games}</td>
                <td>{p.place === null ? '—' : p.wins}</td>
                <td>{p.place === null ? '—' : points(p.points)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <section className="board-day-games">
          {games.map((g) => (
            <div key={g.id} className="board-day-game">
              <div className="board-day-game-title">{g.title}</div>
              {g.results.map((r) => (
                <div key={r.name} className={`board-day-result${r.place === 1 ? ' is-first' : ''}`}>
                  <span>{r.name}</span>
                  <span>{r.score}</span>
                </div>
              ))}
            </div>
          ))}
          {hidden > 0 && <div className="board-day-more">и ещё боёв: {hidden}</div>}
        </section>
      </div>
    </div>
  );
}

function Lobby({ view }: { view: BoardView }) {
  const link = useJoinLink(view.joinUrl);
  return (
    <div className={`board-lobby${view.wifi ? ' has-wifi' : ''}`}>
      <section className="board-lobby-qr">
        <QrPair wifi={view.wifi} link={link} variant="board" qrWidth={640} />
      </section>
      <section className="board-lobby-side">
        <div className="board-title">{view.title}</div>
        <div className="board-sub">
          {view.wifi
            ? 'Наведите камеру телефона на QR-код сети, затем — на QR-код игры и введите имя'
            : 'Наведите камеру телефона на QR-код и введите имя'}
        </div>
        <ul className="board-joined">
          {view.players.map((p) => (
            <li key={p.id} className={p.connected ? '' : 'is-offline'}>
              {p.name}
            </li>
          ))}
          {Array.from({ length: Math.max(0, MAX_PLAYERS - view.players.length) }, (_, i) => (
            <li key={`empty-${i}`} className="is-empty">
              свободно
            </li>
          ))}
        </ul>
      </section>
      <div className="board-hint board-lobby-hint">Ждём начала игры</div>
    </div>
  );
}

function Game({ conn, view }: { conn: Connection; view: BoardView }) {
  const q = view.question;
  const answeringId = q?.answeringPlayerId ?? null;
  const leader = leaderId(view.players);
  const nameOf = (id: string) => view.players.find((p) => p.id === id)?.name ?? '—';
  const link = useJoinLink(view.joinUrl);
  const qr = useQr(link, 240);

  return (
    <div className="board-game">
      <header className="board-header">
        <span className="board-header-title">{view.title}</span>
        {qr && (
          <span className="board-mini-qr" title={link ?? ''}>
            <img src={qr} alt="QR-код для входа" />
          </span>
        )}
      </header>

      <Stage conn={conn} view={view} nameOf={nameOf} />

      <section className={`board-cards count-${view.players.length}`}>
        {view.players.map((p) => {
          const badge = badgeOf(p, answeringId);
          return (
            <div key={p.id} className={`board-card ${badge ? `is-${badge.kind}` : ''}`}>
              <div className="board-card-name">
                {p.name}
                {p.id === leader && <span className="board-medal" role="img" aria-label="лидер" title="лидер" />}
              </div>
              <div className="board-card-score" key={p.score}>
                {p.score}
              </div>
              <Badge badge={badge} />
            </div>
          );
        })}
      </section>

      {view.phase === 'answering' && view.buzzLog.length > 1 && (
        <div className="board-buzz-order">
          {view.buzzLog.map((l, i) => (
            <span key={l.playerId}>
              {nameOf(l.playerId)}
              {i > 0 && <em> +{Math.round(l.lagMs)} мс</em>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Stage({ conn, view, nameOf }: { conn: Connection; view: BoardView; nameOf: (id: string) => string }) {
  const q = view.question;
  const buzzLeft = useSecondsLeft(conn, view.phase === 'armed' ? (q?.buzzDeadline ?? null) : null);
  const answerLeft = useSecondsLeft(conn, view.phase === 'answering' ? (q?.answerDeadline ?? null) : null);

  if (view.phase === 'idle' || !q) {
    return (
      <section className="board-stage is-idle">
        <div className="board-stage-main">Ждём вопрос</div>
      </section>
    );
  }
  if (view.phase === 'armed' && !q.countdownStarted) {
    return (
      <section className="board-stage is-reading">
        <div className="board-stage-label">Вопрос за</div>
        <div className="board-stage-value">{q.value}</div>
        <div className="board-stage-hint">Кнопки открыты — жмите, когда знаете ответ</div>
      </section>
    );
  }
  if (view.phase === 'armed') {
    return (
      <section className={`board-stage is-countdown${buzzLeft !== null && buzzLeft <= 3 ? ' is-low' : ''}`}>
        <div className="board-stage-label">Вопрос за {q.value} · время пошло</div>
        <div className="board-stage-timer">{buzzLeft === null ? '∞' : Math.ceil(buzzLeft)}</div>
      </section>
    );
  }
  if (view.phase === 'collecting') {
    return (
      <section className="board-stage is-collecting">
        <div className="board-stage-main">Кто первый?..</div>
      </section>
    );
  }
  return (
    <section className={`board-stage is-answering${q.answerTimedOut ? ' is-timeout' : ''}`}>
      <div className="board-stage-label">Отвечает · {q.value}</div>
      <div className="board-stage-name">{q.answeringPlayerId ? nameOf(q.answeringPlayerId) : ''}</div>
      {q.answerTimedOut ? (
        <div className="board-stage-hint">Время вышло</div>
      ) : (
        answerLeft !== null && <div className="board-stage-timer small">{Math.ceil(answerLeft)}</div>
      )}
    </section>
  );
}

function Badge({ badge }: { badge: PlayerBadge }) {
  if (!badge) return <div className="board-badge is-empty" />;
  switch (badge.kind) {
    case 'answering':
      return <div className="board-badge">отвечает</div>;
    case 'correct':
      return <div className="board-badge">+{badge.delta}</div>;
    case 'wrong':
      return <div className="board-badge">{badge.delta === 0 ? 'мимо' : badge.delta}</div>;
    case 'answered':
      return <div className="board-badge">уже отвечал</div>;
    case 'offline':
      return <div className="board-badge">нет связи</div>;
  }
}

function Results({ view }: { view: BoardView }) {
  const rows = rank(view.players);
  return (
    <div className="board-results">
      <div className="board-title">Итоги · {view.title}</div>
      <ol>
        {rows.map((p) => (
          <li key={p.id} className={`place-${p.place}`}>
            <span className="board-results-place">{p.place}</span>
            <span className="board-results-name">
              {p.place === 1 && <span className="board-medal" role="img" aria-label="победитель" />}
              {p.name}
            </span>
            <span className="board-results-score">{p.score}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Кнопка полноэкранного режима; прячется в полноэкранном режиме. */
function FullscreenButton() {
  const [full, setFull] = useState(() => document.fullscreenElement !== null);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  if (full || !document.fullscreenEnabled) return null;
  return (
    <button
      type="button"
      className="board-fullscreen"
      onClick={() => void document.documentElement.requestFullscreen().catch(() => {})}
    >
      Во весь экран
    </button>
  );
}

/** Курсор мыши не маячит на проекторе: прячется после 3 секунд без движения. */
function useIdleCursor(): void {
  useEffect(() => {
    let t: number | undefined;
    const show = () => {
      document.body.classList.remove('hide-cursor');
      window.clearTimeout(t);
      t = window.setTimeout(() => document.body.classList.add('hide-cursor'), 3000);
    };
    show();
    window.addEventListener('mousemove', show);
    return () => {
      window.removeEventListener('mousemove', show);
      window.clearTimeout(t);
      document.body.classList.remove('hide-cursor');
    };
  }, []);
}
