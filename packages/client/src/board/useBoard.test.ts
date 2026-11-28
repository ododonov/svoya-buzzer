import type { BoardView } from '@svoya/shared';
import { describe, expect, it } from 'vitest';
import { badgeOf, leaderId, rank } from './useBoard';

type P = BoardView['players'][number];
const p = (id: string, score: number, extra: Partial<P> = {}): P => ({
  id,
  name: id,
  score,
  connected: true,
  answered: false,
  outcome: null,
  ...extra,
});

describe('табло', () => {
  it('статус игрока: отвечает важнее всего, затем плюс/минус, затем «уже отвечал» и связь', () => {
    expect(badgeOf(p('a', 0), 'a')).toEqual({ kind: 'answering' });
    expect(badgeOf(p('a', 300, { outcome: { result: 'correct', delta: 300 } }), null)).toEqual({
      kind: 'correct',
      delta: 300,
    });
    expect(badgeOf(p('a', -300, { answered: true, outcome: { result: 'wrong', delta: -300 } }), 'b')).toEqual({
      kind: 'wrong',
      delta: -300,
    });
    expect(badgeOf(p('a', 0, { answered: true }), 'b')).toEqual({ kind: 'answered' });
    expect(badgeOf(p('a', 0, { connected: false }), null)).toEqual({ kind: 'offline' });
    expect(badgeOf(p('a', 0), null)).toBeNull();
  });

  it('лидер — только единоличный и с положительным счётом', () => {
    expect(leaderId([p('a', 300), p('b', 100)])).toBe('a');
    expect(leaderId([p('a', 300), p('b', 300)])).toBeNull();
    expect(leaderId([p('a', 0), p('b', -100)])).toBeNull();
  });

  it('места делятся при равенстве очков', () => {
    expect(rank([p('a', 100), p('b', 500), p('c', 100)]).map((r) => [r.id, r.place])).toEqual([
      ['b', 1],
      ['a', 2],
      ['c', 2],
    ]);
  });
});
