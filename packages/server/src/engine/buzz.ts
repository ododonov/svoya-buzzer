import { PLAUSIBILITY_SLACK_MS, TIE_THRESHOLD_MS, type BuzzLogEntry } from '@svoya/shared';

/** Нажатие, принятое сервером. Все времена — серверные, мс. */
export interface BuzzRecord {
  playerId: string;
  /** Метка нажатия после проверки правдоподобия. */
  stamp: number;
  /** Метка, которую прислал клиент. */
  rawStamp: number;
  /** Время прихода на сервер. */
  arrival: number;
  /** Пинг игрока на момент нажатия. */
  rtt: number;
  /** Метка была заменена. */
  adjusted: boolean;
}

/**
 * Проверка правдоподобия (5.3): метка должна лежать в окне
 * [приход − пинг − 50 мс; приход + 50 мс]. Иначе она заменяется на приход − пинг/2.
 * Метка раньше открытия кнопок поднимается до tOpen.
 *
 * Верхняя граница шире, чем в ТЗ («≤ приход»): из-за погрешности синхронизации
 * честная метка при малом пинге может оказаться на несколько мс позже прихода.
 * Поздняя метка нажавшему невыгодна, поэтому допуск не открывает лазейку.
 */
export function plausibleStamp(
  rawStamp: number,
  arrival: number,
  rtt: number,
  tOpen: number,
): { stamp: number; adjusted: boolean } {
  let stamp = rawStamp;
  let adjusted = false;
  if (stamp < arrival - rtt - PLAUSIBILITY_SLACK_MS || stamp > arrival + PLAUSIBILITY_SLACK_MS) {
    stamp = arrival - rtt / 2;
    adjusted = true;
  }
  if (stamp < tOpen) {
    stamp = tOpen;
    adjusted = true;
  }
  return { stamp, adjusted };
}

/**
 * Победитель (5.3): наименьшая метка; метки, отличающиеся не более чем на 1 мс,
 * считаются равными, и тогда побеждает нажатие, пришедшее раньше.
 */
export function pickWinner(buzzes: readonly BuzzRecord[]): BuzzRecord | null {
  if (buzzes.length === 0) return null;
  const minStamp = Math.min(...buzzes.map((b) => b.stamp));
  let winner: BuzzRecord | null = null;
  for (const b of buzzes) {
    if (b.stamp - minStamp > TIE_THRESHOLD_MS) continue;
    if (winner === null || b.arrival < winner.arrival) winner = b;
  }
  return winner;
}

/** Протокол нажатий для пульта (F11): победитель первым, дальше по метке. */
export function buildLog(buzzes: readonly BuzzRecord[], tOpen: number): BuzzLogEntry[] {
  const winner = pickWinner(buzzes);
  if (!winner) return [];
  const rest = buzzes.filter((b) => b !== winner).sort((a, b) => a.stamp - b.stamp || a.arrival - b.arrival);
  return [winner, ...rest].map((b) => ({
    playerId: b.playerId,
    reactionMs: round1(b.stamp - tOpen),
    lagMs: round1(b.stamp - winner.stamp),
    adjusted: b.adjusted,
  }));
}

const round1 = (x: number) => Math.round(x * 10) / 10;
