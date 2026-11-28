import { describe, expect, it } from 'vitest';
import { battleTitle, formatGameDate, nextBattleTitle } from './titles';

const day = new Date(2026, 10, 28, 19, 30); // 28 ноября 2026, местное время

describe('название игры по умолчанию', () => {
  it('дата в формате дд.мм.гггг', () => {
    expect(formatGameDate(new Date(2026, 0, 5))).toBe('05.01.2026');
    expect(battleTitle(1, day)).toBe('Бой 1 (28.11.2026)');
  });

  it('первая игра дня — Бой 1', () => {
    expect(nextBattleTitle([], day)).toBe('Бой 1 (28.11.2026)');
    expect(nextBattleTitle(['Бой 4 (27.11.2026)', 'Финал'], day)).toBe('Бой 1 (28.11.2026)');
  });

  it('следующий номер после максимального за сегодня', () => {
    expect(nextBattleTitle(['Бой 1 (28.11.2026)', 'Бой 2 (28.11.2026)'], day)).toBe('Бой 3 (28.11.2026)');
    // пропуски и порядок не важны
    expect(nextBattleTitle(['Бой 5 (28.11.2026)', 'Бой 2 (28.11.2026)'], day)).toBe('Бой 6 (28.11.2026)');
  });

  it('переименованные игры не сбивают нумерацию', () => {
    expect(nextBattleTitle(['Бой 1 (28.11.2026) — тренировка', 'бой 9'], day)).toBe('Бой 1 (28.11.2026)');
  });
});
