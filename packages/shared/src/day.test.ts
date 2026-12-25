import { describe, expect, it } from 'vitest';
import { battlePoints, boardDay, dayStats, drawTables, formatElo, uniqueNames, type DayResult, type DrawInput } from './day';

const game = (id: string, rows: [string, number, number][]): DayResult[] =>
  rows.map(([name, place, plusScore]) => ({
    gameId: id,
    players: rows.length,
    place,
    name,
    score: plusScore,
    plusScore,
  }));

describe('очки дня', () => {
  it('формула шаблона: место, число игроков и счёт без минусов', () => {
    expect(battlePoints(4, 1, 0)).toBe(4);
    expect(battlePoints(4, 4, 0)).toBe(1);
    expect(battlePoints(3, 2, 200)).toBe(3.5);
    expect(battlePoints(1, 1, 500)).toBe(0);
  });

  it('делящие место получают среднее место, имена сводятся без учёта регистра', () => {
    const stats = dayStats([
      ...game('g1', [
        ['Аня', 1, 0],
        ['Борис', 2, 0],
        ['Вера', 2, 0],
      ]),
      ...game('g2', [
        ['аня ', 2, 100],
        ['Глеб', 1, 0],
      ]),
    ]);
    // Борис и Вера делят 2–3 место: среднее 2,5 → 3·(3 − 2,5)/2 + 1 = 1,75.
    expect(stats.get('борис')?.points).toBe(1.75);
    const anya = stats.get('аня')!;
    expect(anya).toMatchObject({ name: 'Аня', games: 2, wins: 1, points: 4 + 1.5 });
    expect([...anya.met].sort()).toEqual(['борис', 'вера', 'глеб']);
  });
});

describe('жеребьёвка', () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const elo: Record<string, number> = { A: 1100, B: 1000, C: 1200, D: 900, E: 1050, F: 950, G: 1150 };
  const base: DrawInput = {
    names,
    mode: 'random',
    maxPerTable: 4,
    seed: 1,
    stats: new Map(),
    eloOf: (n) => elo[n] ?? null,
  };
  const tables = (input: DrawInput) => {
    const out: string[][] = [];
    for (const s of drawTables(input)) (out[s.table - 1] ??= []).push(s.name);
    return out;
  };

  it('7 игроков по 4 — столы на 4 и 3, каждый игрок один раз', () => {
    const t = tables(base);
    expect(t.map((x) => x.length)).toEqual([4, 3]);
    expect(t.flat().sort()).toEqual(names);
  });

  it('«Перемешать» меняет случайный расклад, то же число — тот же', () => {
    expect(tables(base)).toEqual(tables({ ...base }));
    const others = [2, 3, 4, 5].map((seed) => JSON.stringify(tables({ ...base, seed })));
    expect(others.some((o) => o !== JSON.stringify(tables(base)))).toBe(true);
  });

  it('по Эло: сильные вместе — подряд, ровные столы — змейкой', () => {
    expect(tables({ ...base, mode: 'eloStrong' })).toEqual([
      ['C', 'G', 'A', 'E'],
      ['B', 'F', 'D'],
    ]);
    // Порядок C G A E B F D, 2 стола: змейка 1 2 2 1 1 2 2.
    expect(tables({ ...base, mode: 'eloEven' })).toEqual([
      ['C', 'E', 'B'],
      ['G', 'A', 'F', 'D'],
    ]);
  });

  it('швейцарка: до первого боя случайно, потом по очкам дня; подсказка «уже играли»', () => {
    expect(tables({ ...base, mode: 'swiss' })).toEqual(tables(base));
    const stats = dayStats([
      ...game('g1', [
        ['D', 1, 0],
        ['F', 2, 0],
        ['B', 3, 0],
      ]),
      ...game('g2', [
        ['A', 1, 0],
        ['C', 2, 0],
        ['E', 3, 0],
        ['G', 4, 0],
      ]),
    ]);
    const seats = drawTables({ ...base, mode: 'swiss', stats });
    // Очки: D, A — 4; F, C — 2,5 и 3; … Сильнейшие по очкам за первым столом.
    expect(seats.filter((s) => s.table === 1).map((s) => s.name)).toEqual(['A', 'D', 'C', 'F']);
    expect(seats.find((s) => s.name === 'A')?.met).toEqual(['C']);
  });

  it('меньше двух игроков — жеребьёвки нет', () => {
    expect(drawTables({ ...base, names: ['A'] })).toEqual([]);
  });

  it('Эло показывается целым, как в таблице рейтинга', () => {
    // Значения и вид — из листа «Рейтинг Эло».
    expect([1048.3335493668587, 1046.980851965372, 1016.9373354921742, 1000].map(formatElo)).toEqual([
      '1048',
      '1047',
      '1017',
      '1000',
    ]);
    expect(formatElo(1000.5)).toBe('1001');
  });

  it('состав без повторов', () => {
    expect(uniqueNames(['Аня', ' аня', 'Борис  Иванов', '', 'Борис Иванов'])).toEqual(['Аня', 'Борис Иванов']);
  });
});

describe('итоги дня для табло', () => {
  const titled = (title: string, rows: DayResult[]) => rows.map((r) => ({ ...r, title }));

  it('боёв не было — показывать нечего, даже если состав дня заполнен', () => {
    expect(boardDay('2026-12-25', [], { added: ['Аня'], out: [] })).toBeNull();
  });

  it('игроки по очкам дня, равные делят место, не игравшие в конце, бои — новые сверху', () => {
    const day = boardDay(
      '2026-12-25',
      [
        ...titled('Бой 1', game('g1', [['Аня', 1, 0], ['Борис', 2, 0], ['Вера', 2, 0]])),
        ...titled('Бой 2', game('g2', [['Глеб', 1, 100], ['Аня', 2, 0]])),
      ],
      // Аня уже играла, Женя добавлен дважды, Лена выбыла до первого боя, Борис выбыл после боя.
      { added: ['аня', 'Женя', 'женя ', 'Лена'], out: ['Лена', 'Борис'] },
    )!;
    expect(day.players.map((p) => [p.place, p.name, p.games, p.points])).toEqual([
      [1, 'Аня', 2, 5],
      [2, 'Глеб', 1, 4.5],
      [3, 'Борис', 1, 1.75],
      [3, 'Вера', 1, 1.75],
      [null, 'Женя', 0, 0],
    ]);
    expect(day.games.map((g) => g.title)).toEqual(['Бой 2', 'Бой 1']);
    expect(day.games[0]!.results).toEqual([
      { place: 1, name: 'Глеб', score: 100 },
      { place: 2, name: 'Аня', score: 0 },
    ]);
  });
});
