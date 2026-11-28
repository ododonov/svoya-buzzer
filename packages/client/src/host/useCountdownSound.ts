import { useEffect } from 'react';
import type { Connection } from '../net/Connection';
import { playCountdownStart, playTick, playTimeout } from './sound';

/**
 * Звуковое сопровождение отсчёта на нажатие: сигнал старта, тик каждую секунду
 * (последние три — тревожнее) и сигнал окончания. deadline — серверное время;
 * null — отсчёта нет (вопрос читается, кто-то отвечает или вопрос закрыт).
 */
export function useCountdownSound(conn: Connection, deadline: number | null): void {
  useEffect(() => {
    if (deadline === null) return;
    playCountdownStart();
    let lastSecond: number | null = null;
    let finished = false;
    const timer = window.setInterval(() => {
      const now = conn.serverNow();
      if (now === null || finished) return;
      const left = (deadline - now) / 1000;
      if (left <= 0) {
        finished = true;
        playTimeout();
        return;
      }
      const second = Math.ceil(left);
      if (lastSecond !== null && second < lastSecond) playTick(second <= 3);
      lastSecond = second;
    }, 50);
    return () => window.clearInterval(timer);
  }, [conn, deadline]);
}
