import { describe, expect, it } from 'vitest';
import { buildLog, pickWinner, plausibleStamp, type BuzzRecord } from './buzz';

const rec = (playerId: string, stamp: number, arrival: number): BuzzRecord => ({
  playerId,
  stamp,
  rawStamp: stamp,
  arrival,
  rtt: 20,
  adjusted: false,
});

describe('plausibleStamp', () => {
  const tOpen = 1000;
  it('честная метка в окне остаётся', () => {
    expect(plausibleStamp(1290, 1300, 20, tOpen)).toEqual({ stamp: 1290, adjusted: false });
    expect(plausibleStamp(1230, 1300, 20, tOpen)).toEqual({ stamp: 1230, adjusted: false });
    expect(plausibleStamp(1305, 1300, 20, tOpen)).toEqual({ stamp: 1305, adjusted: false });
  });
  it('метка раньше окна и далеко из будущего заменяются на приход − пинг/2', () => {
    expect(plausibleStamp(1229, 1300, 20, tOpen)).toEqual({ stamp: 1290, adjusted: true });
    expect(plausibleStamp(1351, 1300, 20, tOpen)).toEqual({ stamp: 1290, adjusted: true });
  });
  it('метка раньше открытия кнопок поднимается до T_open', () => {
    expect(plausibleStamp(995, 1010, 20, tOpen)).toEqual({ stamp: 1000, adjusted: true });
  });
});

describe('pickWinner', () => {
  it('наименьшая метка', () => {
    expect(pickWinner([rec('a', 50, 100), rec('b', 40, 130)])?.playerId).toBe('b');
  });
  it('равенство до 1 мс решает время прихода', () => {
    expect(pickWinner([rec('a', 40, 130), rec('b', 41, 100)])?.playerId).toBe('b');
    expect(pickWinner([rec('a', 40, 130), rec('b', 41.5, 100)])?.playerId).toBe('a');
  });
  it('пусто — null', () => {
    expect(pickWinner([])).toBeNull();
  });
});

describe('buildLog', () => {
  it('победитель первым, реакция от T_open, отставание от победителя', () => {
    const log = buildLog([rec('c', 1300, 1310), rec('a', 1250, 1290), rec('b', 1260, 1270)], 1000);
    expect(log).toEqual([
      { playerId: 'a', reactionMs: 250, lagMs: 0, adjusted: false },
      { playerId: 'b', reactionMs: 260, lagMs: 10, adjusted: false },
      { playerId: 'c', reactionMs: 300, lagMs: 50, adjusted: false },
    ]);
  });
});
