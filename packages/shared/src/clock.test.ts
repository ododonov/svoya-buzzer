import { describe, expect, it } from 'vitest';
import { ClockEstimator, bestSample, measureSample } from './clock';

describe('measureSample', () => {
  it('считает пинг и смещение по формуле из 5.1', () => {
    // Часы клиента отстают от сервера на 1000 мс, путь туда и обратно по 10 мс.
    const t0 = 0;
    const ts = 1000 + 10;
    const t1 = 20;
    expect(measureSample(t0, ts, t1)).toEqual({ rtt: 20, offset: 1000 });
  });
});

describe('bestSample', () => {
  it('выбирает замер с минимальным пингом', () => {
    const best = bestSample([
      { rtt: 40, offset: 990 },
      { rtt: 8, offset: 1001 },
      { rtt: 25, offset: 1012 },
    ]);
    expect(best).toEqual({ rtt: 8, offset: 1001 });
  });

  it('учитывает только последние N замеров', () => {
    const samples = [{ rtt: 1, offset: 5 }, ...Array.from({ length: 20 }, () => ({ rtt: 30, offset: 7 }))];
    expect(bestSample(samples, 20)).toEqual({ rtt: 30, offset: 7 });
  });

  it('пустой список — null', () => {
    expect(bestSample([])).toBeNull();
  });
});

describe('ClockEstimator', () => {
  it('асимметричный джиттер не сбивает оценку, если есть один быстрый замер', () => {
    const trueOffset = 5000;
    const est = new ClockEstimator();
    // Медленные замеры с асимметрией: запрос шёл 60 мс, ответ 5 мс.
    for (let i = 0; i < 9; i++) {
      const t0 = i * 100;
      est.add(t0, t0 + 60 + trueOffset, t0 + 65);
    }
    // Один быстрый симметричный замер.
    est.add(1000, 1000 + 3 + trueOffset, 1006);
    expect(est.best()?.offset).toBe(trueOffset);
    expect(est.toServer(2000)).toBe(2000 + trueOffset);
    expect(est.toClient(2000 + trueOffset)).toBe(2000);
  });

  it('до первого замера перевод времени невозможен', () => {
    expect(new ClockEstimator().toServer(1)).toBeNull();
  });
});
