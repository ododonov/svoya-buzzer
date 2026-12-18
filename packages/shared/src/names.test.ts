import { describe, expect, it } from 'vitest';
import { matchName, normalizeName } from './names';

// Часть списка игроков из эталонной таблицы рейтинга (лист «Бои», колонка «Игроки»).
const RATING = [
  'Александр Ан',
  'Алексей Латухин',
  'Алексей Литвинас',
  'Алексей Синчук',
  'Андрей Гатаулин',
  'Иван Балашов',
  'Наргиз Хусаинова',
  'Николай Хрусталёв',
  'Николай Шалаев',
];

describe('сверка имён с рейтингом', () => {
  it('регистр, «ё» и пробелы не важны', () => {
    expect(normalizeName('  НИКОЛАЙ   Хрусталёв ')).toBe('николай хрусталев');
    expect(matchName('иван балашов', RATING)).toEqual({ kind: 'exact', canonical: 'Иван Балашов' });
    expect(matchName('Николай Хрусталев', RATING)).toEqual({ kind: 'exact', canonical: 'Николай Хрусталёв' });
  });

  it('по фамилии, по началу и в обратном порядке', () => {
    expect(matchName('Балашов', RATING)).toEqual({ kind: 'suggest', candidates: ['Иван Балашов'] });
    expect(matchName('Иван Б.', RATING)).toEqual({ kind: 'suggest', candidates: ['Иван Балашов'] });
    expect(matchName('Балашов Иван', RATING)).toEqual({ kind: 'suggest', candidates: ['Иван Балашов'] });
  });

  it('только имя — все тёзки', () => {
    expect(matchName('Алексей', RATING)).toEqual({
      kind: 'suggest',
      candidates: ['Алексей Латухин', 'Алексей Литвинас', 'Алексей Синчук'],
    });
  });

  it('опечатки', () => {
    expect(matchName('Наргиз Хусайнова', RATING)).toEqual({ kind: 'suggest', candidates: ['Наргиз Хусаинова'] });
    expect(matchName('Гатаулин', RATING)).toEqual({ kind: 'suggest', candidates: ['Андрей Гатаулин'] });
  });

  it('точное слово важнее начала слова', () => {
    const m = matchName('Ан', RATING);
    expect(m.kind === 'suggest' && m.candidates[0]).toBe('Александр Ан');
  });

  it('незнакомое имя', () => {
    expect(matchName('Вася', RATING)).toEqual({ kind: 'none' });
    expect(matchName('', RATING)).toEqual({ kind: 'none' });
  });
});
