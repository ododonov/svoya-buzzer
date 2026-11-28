import { CLOCK_SYNC } from './constants';

/** Один замер синхронизации часов (5.1). Все времена в мс. */
export interface ClockSample {
  rtt: number;
  offset: number;
}

/**
 * Замер по одному пингу: t0 — отправка по часам клиента, ts — время сервера
 * в ответе, t1 — получение ответа клиентом.
 * rtt = t1 − t0, offset = ts − (t0 + t1) / 2, t_server = t_client + offset.
 */
export function measureSample(t0: number, ts: number, t1: number): ClockSample {
  return { rtt: t1 - t0, offset: ts - (t0 + t1) / 2 };
}

/**
 * Оценка по последним замерам: берётся смещение замера с минимальным пингом.
 * Возвращает null, если замеров нет.
 */
export function bestSample(samples: readonly ClockSample[], window: number = CLOCK_SYNC.sampleWindow): ClockSample | null {
  let best: ClockSample | null = null;
  for (const s of samples.slice(-window)) {
    if (best === null || s.rtt < best.rtt) best = s;
  }
  return best;
}

/** Накопитель замеров с ограниченной историей — используется на клиенте. */
export class ClockEstimator {
  private readonly samples: ClockSample[] = [];

  constructor(private readonly window: number = CLOCK_SYNC.sampleWindow) {}

  add(t0: number, ts: number, t1: number): ClockSample | null {
    this.samples.push(measureSample(t0, ts, t1));
    if (this.samples.length > this.window) this.samples.shift();
    return this.best();
  }

  best(): ClockSample | null {
    return bestSample(this.samples, this.window);
  }

  /** Перевод времени клиента в серверное; null, пока нет ни одного замера. */
  toServer(tClient: number): number | null {
    const b = this.best();
    return b === null ? null : tClient + b.offset;
  }

  /** Перевод серверного времени в часы клиента. */
  toClient(tServer: number): number | null {
    const b = this.best();
    return b === null ? null : tServer - b.offset;
  }

  reset(): void {
    this.samples.length = 0;
  }
}
