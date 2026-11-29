import type { PlayerView } from '@svoya/shared';
import { describe, expect, it } from 'vitest';
import { playerScreen } from './screen';

const base: PlayerView = {
  role: 'player',
  version: 1,
  phase: 'idle',
  me: { id: 'p1', name: 'Аня', score: 0, answered: false },
  value: null,
  questionId: null,
  tOpen: null,
  answering: null,
  answerDeadline: null,
};
const v = (patch: Partial<PlayerView>): PlayerView => ({ ...base, ...patch });
const armed = v({ phase: 'armed', questionId: 'q1', tOpen: 1000, value: 200 });

describe('playerScreen', () => {
  it('лобби, между вопросами и конец игры', () => {
    expect(playerScreen(v({ phase: 'lobby' }), null, null, 0)).toEqual({ kind: 'lobby' });
    expect(playerScreen(base, null, null, 0)).toEqual({ kind: 'wait' });
    expect(playerScreen(v({ phase: 'finished', me: { ...base.me, score: 700 } }), null, null, 0)).toEqual({
      kind: 'finished',
      score: 700,
    });
  });

  it('до T_open кнопка ещё не активна, после — активна', () => {
    expect(playerScreen(armed, null, null, 999)).toEqual({ kind: 'arming', questionId: 'q1', tOpen: 1000 });
    expect(playerScreen(armed, null, null, 1000)).toEqual({ kind: 'open', questionId: 'q1' });
  });

  it('пока часы не синхронизированы, кнопка не открывается', () => {
    expect(playerScreen(armed, null, null, null)).toEqual({ kind: 'wait' });
  });

  it('берёт T_open из arm, если в снимке его нет', () => {
    const noT = v({ phase: 'armed', questionId: 'q1', tOpen: null });
    expect(playerScreen(noT, { questionId: 'q1', tOpen: 500 }, null, 600)).toEqual({ kind: 'open', questionId: 'q1' });
    expect(playerScreen(noT, { questionId: 'q0', tOpen: 500 }, null, 600)).toEqual({ kind: 'wait' });
  });

  it('после нажатия — «Нажато», и в окне сбора тоже', () => {
    expect(playerScreen(armed, null, 'q1', 1200)).toEqual({ kind: 'pressed' });
    expect(playerScreen(v({ ...armed, phase: 'collecting' }), null, 'q1', 1200)).toEqual({ kind: 'pressed' });
    // нажатие по прошлой попытке не мешает новой
    expect(playerScreen(v({ ...armed, questionId: 'q2' }), null, 'q1', 1200)).toEqual({ kind: 'open', questionId: 'q2' });
  });

  it('после «Неверно» другого игрока во время чтения кнопка снова открывается без отсчёта', () => {
    // Был: отвечала Аня, Борис тоже успел нажать (опоздал) — у него отметка «нажато» по q1.
    const reopened = v({ phase: 'armed', questionId: 'q2', tOpen: 5000, value: 300 });
    expect(playerScreen(reopened, null, 'q1', 4990)).toEqual({ kind: 'arming', questionId: 'q2', tOpen: 5000 });
    expect(playerScreen(reopened, null, 'q1', 5000)).toEqual({ kind: 'open', questionId: 'q2' });
    // Снимок ещё не пришёл, но arm уже есть — тоже открывается.
    const stale = v({ phase: 'armed', questionId: 'q2', tOpen: null });
    expect(playerScreen(stale, { questionId: 'q2', tOpen: 5000 }, 'q1', 5001)).toEqual({ kind: 'open', questionId: 'q2' });
  });

  it('отвечаю я / отвечает другой / я уже отвечал', () => {
    const answering = v({ phase: 'answering', questionId: 'q1', answerDeadline: 9000 });
    expect(playerScreen({ ...answering, answering: { id: 'p1', name: 'Аня' } }, null, 'q1', 0)).toEqual({
      kind: 'you',
      answerDeadline: 9000,
    });
    expect(playerScreen({ ...answering, answering: { id: 'p2', name: 'Борис' } }, null, null, 0)).toEqual({
      kind: 'other',
      name: 'Борис',
    });
    const answered = { ...base.me, answered: true };
    expect(playerScreen(v({ ...armed, me: answered }), null, null, 2000)).toEqual({ kind: 'answered' });
    expect(
      playerScreen({ ...answering, me: answered, answering: { id: 'p2', name: 'Борис' } }, null, null, 0),
    ).toEqual({ kind: 'answered' });
  });
});
