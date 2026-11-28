import type { PlayerView } from '@svoya/shared';

/** Что показывает экран игрока (таблица состояний в 7.2). */
export type PlayerScreen =
  | { kind: 'lobby' }
  | { kind: 'wait' }
  /** Кнопки открываются в tOpen (серверное время), ещё рано. */
  | { kind: 'arming'; questionId: string; tOpen: number }
  | { kind: 'open'; questionId: string }
  /** Нажал, ждём итога окна сбора. */
  | { kind: 'pressed' }
  | { kind: 'you'; answerDeadline: number | null }
  | { kind: 'other'; name: string }
  | { kind: 'answered' }
  | { kind: 'finished'; score: number };

export interface ArmInfo {
  questionId: string;
  tOpen: number;
}

/**
 * Чистая функция: из снимка, последнего arm и серверного времени — состояние экрана.
 * tOpen берётся из снимка, а если снимок ещё не пришёл — из arm.
 */
export function playerScreen(
  view: PlayerView,
  arm: ArmInfo | null,
  pressedQuestionId: string | null,
  serverNow: number | null,
): PlayerScreen {
  switch (view.phase) {
    case 'lobby':
      return { kind: 'lobby' };
    case 'finished':
      return { kind: 'finished', score: view.me.score };
    case 'idle':
      return { kind: 'wait' };
    case 'answering': {
      if (view.answering?.id === view.me.id) return { kind: 'you', answerDeadline: view.answerDeadline };
      if (view.me.answered) return { kind: 'answered' };
      return { kind: 'other', name: view.answering?.name ?? '' };
    }
    case 'armed':
    case 'collecting': {
      if (view.me.answered) return { kind: 'answered' };
      const questionId = view.questionId;
      if (questionId === null) return { kind: 'wait' };
      if (pressedQuestionId === questionId) return { kind: 'pressed' };
      const tOpen = view.tOpen ?? (arm?.questionId === questionId ? arm.tOpen : null);
      if (tOpen === null || serverNow === null) return { kind: 'wait' };
      if (serverNow < tOpen) return { kind: 'arming', questionId, tOpen };
      return { kind: 'open', questionId };
    }
  }
}
