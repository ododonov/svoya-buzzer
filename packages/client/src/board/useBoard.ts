import type { BoardView } from '@svoya/shared';
import { useEffect, useRef, useState } from 'react';
import type { Connection } from '../net/Connection';

/** Табло подписывается на снимки для зала при каждом (пере)подключении. */
export function useBoard(conn: Connection): BoardView | null {
  const [view, setView] = useState<BoardView | null>(null);
  // Первый снимок после переподключения принимается всегда: сервер мог перезапуститься.
  const acceptAny = useRef(true);

  useEffect(
    () =>
      conn.onOpen(() => {
        acceptAny.current = true;
        conn.send({ type: 'watch' });
      }),
    [conn],
  );

  useEffect(
    () =>
      conn.onMessage((m) => {
        if (m.type !== 'state' || m.view.role !== 'board') return;
        const next = m.view;
        const force = acceptAny.current;
        acceptAny.current = false;
        setView((prev) => (!force && prev && prev.version > next.version ? prev : next));
      }),
    [conn],
  );

  return view;
}

type BoardPlayer = BoardView['players'][number];

/** Места по убыванию счёта; равные очки делят место. */
export function rank(players: readonly BoardPlayer[]) {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  return sorted.map((p) => ({ ...p, place: sorted.findIndex((x) => x.score === p.score) + 1 }));
}

/** Единоличный лидер с положительным счётом; при равенстве лидера нет. */
export function leaderId(players: readonly BoardPlayer[]): string | null {
  const [first, second] = [...players].sort((a, b) => b.score - a.score);
  if (!first || first.score <= 0 || (second && second.score === first.score)) return null;
  return first.id;
}

export type PlayerBadge =
  | { kind: 'answering' }
  | { kind: 'correct'; delta: number }
  | { kind: 'wrong'; delta: number }
  | { kind: 'answered' }
  | { kind: 'offline' }
  | null;

/** Статус игрока на табло: отвечает, плюсанулся, минусанулся, уже отвечал, нет связи. */
export function badgeOf(p: BoardPlayer, answeringId: string | null): PlayerBadge {
  if (p.id === answeringId) return { kind: 'answering' };
  if (p.outcome?.result === 'correct') return { kind: 'correct', delta: p.outcome.delta };
  if (p.outcome?.result === 'wrong') return { kind: 'wrong', delta: p.outcome.delta };
  if (p.answered) return { kind: 'answered' };
  if (!p.connected) return { kind: 'offline' };
  return null;
}
