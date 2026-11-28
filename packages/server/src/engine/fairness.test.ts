/**
 * Критерий приёмки из раздела 12: при искусственной задержке 0–150 мс и джиттере
 * ±20 мс порядок нажатий с разницей от 15 мс определяется верно в 99% случаев.
 *
 * Симулируются телефоны со своими часами (произвольный сдвиг), синхронизацией по
 * пингам (5.1), открытием кнопки в T_open по своим часам (5.2) и человеческой
 * реакцией. Победителем должен стать игрок с наименьшей реакцией.
 */
import { CLOCK_SYNC, ClockEstimator } from '@svoya/shared';
import { describe, expect, it } from 'vitest';
import { GameEngine } from './GameEngine';
import type { Result } from './types';
import { VirtualTime } from './VirtualTime';

/** Детерминированный генератор (mulberry32), чтобы тест не «мигал». */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value;
}

interface SimPhone {
  name: string;
  /** Сдвиг часов телефона относительно сервера: local = server + skew. */
  skew: number;
  /** Базовая задержка в одну сторону, мс. */
  oneWay: number;
  /** Реакция человека от появления кнопки до касания, мс. */
  reaction: number;
  clock: ClockEstimator;
}

interface Scenario {
  maxRtt: number;
  jitter: number;
  minGap: number;
}

function runTrial(rand: () => number, players: number, s: Scenario): { ok: boolean; adjusted: number } {
  const delay = (base: number) => Math.max(0, base + (rand() * 2 - 1) * s.jitter);
  const vt = new VirtualTime(10_000 + rand() * 1000);
  const engine = new GameEngine(vt, vt);
  must(engine.createGame('Симуляция'));

  // Реакции: лучшая и вторая отличаются не меньше чем на minGap.
  let reactions: number[];
  do {
    reactions = Array.from({ length: players }, () => 150 + rand() * 300);
    const sorted = [...reactions].sort((a, b) => a - b);
    if (sorted[1]! - sorted[0]! >= s.minGap) break;
  } while (true);

  const phones = new Map<string, SimPhone>();
  for (let i = 0; i < players; i++) {
    const phone: SimPhone = {
      name: `Игрок ${i + 1}`,
      skew: (rand() * 2 - 1) * 1e6,
      oneWay: (rand() * s.maxRtt) / 2,
      reaction: reactions[i]!,
      clock: new ClockEstimator(),
    };
    // Синхронизация часов: первая серия пингов (5.1).
    for (let k = 0; k < CLOCK_SYNC.burstCount; k++) {
      const sent = vt.now() + k * CLOCK_SYNC.burstIntervalMs;
      const up = delay(phone.oneWay);
      const down = delay(phone.oneWay);
      phone.clock.add(sent + phone.skew, sent + up, sent + up + down + phone.skew);
    }
    const { playerId } = must(engine.join(phone.name));
    engine.reportRtt(playerId, phone.clock.best()!.rtt);
    phones.set(playerId, phone);
  }
  must(engine.startGame());

  engine.on((e) => {
    if (e.type !== 'arm') return;
    for (const playerId of e.playerIds) {
      const phone = phones.get(playerId)!;
      // arm доходит до телефона по сети.
      vt.set(() => {
        const recvLocal = vt.now() + phone.skew;
        // Кнопка активируется в T_open по часам телефона (или сразу, если опоздали).
        const activateLocal = Math.max(phone.clock.toClient(e.tOpen)!, recvLocal);
        const pressLocal = activateLocal + phone.reaction;
        const pressServer = pressLocal - phone.skew; // истинный момент касания
        const stamp = phone.clock.toServer(pressLocal)!;
        const arrivesIn = pressServer - vt.now() + delay(phone.oneWay);
        vt.set(() => engine.buzz(playerId, e.questionId, stamp), arrivesIn);
      }, delay(phone.oneWay));
    }
  });

  must(engine.setValue(100)); // открывает вопрос
  vt.advance(2_000);

  const view = engine.hostView();
  const expected = [...phones.entries()].sort((a, b) => a[1].reaction - b[1].reaction)[0]![0];
  return {
    ok: view.question?.answeringPlayerId === expected,
    adjusted: view.buzzLog.filter((l) => l.adjusted).length,
  };
}

function successRate(seed: number, trials: number, s: Scenario) {
  const rand = rng(seed);
  let ok = 0;
  let adjusted = 0;
  for (let i = 0; i < trials; i++) {
    const r = runTrial(rand, 2 + (i % 3), s);
    if (r.ok) ok++;
    adjusted += r.adjusted;
  }
  return { rate: ok / trials, adjusted };
}

describe('честность нажатий при задержке и джиттере', () => {
  it('пинг 0–150 мс, джиттер ±20 мс, разница 15 мс — не меньше 99% верных', () => {
    const { rate, adjusted } = successRate(42, 1000, { maxRtt: 150, jitter: 20, minGap: 15 });
    expect(rate).toBeGreaterThanOrEqual(0.99);
    // Честные телефоны не должны попадать под проверку правдоподобия.
    expect(adjusted).toBe(0);
  });

  it('без компенсации (по времени прихода) тот же сценарий проигрывал бы', () => {
    // Контроль: доля случаев, когда первым пришло НЕ самое быстрое нажатие.
    const rand = rng(7);
    let wrongByArrival = 0;
    const trials = 1000;
    for (let i = 0; i < trials; i++) {
      const a = { reaction: 150 + rand() * 300, oneWay: (rand() * 150) / 2 };
      const b = { reaction: a.reaction + 15 + rand() * 50, oneWay: (rand() * 150) / 2 };
      if (b.reaction + b.oneWay < a.reaction + a.oneWay) wrongByArrival++;
    }
    expect(wrongByArrival / trials).toBeGreaterThan(0.1);
  });
});
