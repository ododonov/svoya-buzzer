import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allResultsCsv, csvFileName, resultsCsv } from './csv';
import { Storage } from './Storage';

let storage: Storage;
const meta = { id: '11111111-2222-3333-4444-555555555555', title: 'Пятница', settings: { valueStep: 100 } };

beforeEach(() => {
  storage = new Storage(':memory:');
});
afterEach(() => storage.close());

describe('Storage', () => {
  it('сохраняет снимок активной игры и отдаёт его для восстановления', () => {
    expect(storage.loadActive()).toBeNull();
    storage.saveActive(meta, { a: 1 }, 1, 1000);
    storage.saveActive(meta, { a: 2 }, 2, 2000);
    expect(storage.loadActive()).toEqual({ gameId: meta.id, state: { a: 2 } });
  });

  it('отменённая игра удаляется вместе со снимком, завершённые не трогаются', () => {
    storage.saveActive(meta, { a: 1 }, 1, 1000);
    storage.deleteActive(meta.id);
    expect(storage.loadActive()).toBeNull();
    expect(storage.game(meta.id)).toBeNull();
    storage.finish(meta, [{ playerId: 'p1', name: 'Аня', score: 10, place: 1 }], [], 2000);
    storage.deleteActive(meta.id);
    expect(storage.listFinished()).toHaveLength(1);
  });

  it('завершение переносит итоги в историю и убирает снимок', () => {
    storage.saveActive(meta, { a: 1 }, 1, 1000);
    storage.finish(
      meta,
      [
        { playerId: 'p1', name: 'Аня', score: 500, place: 1 },
        { playerId: 'p2', name: 'Борис', score: 500, place: 1 },
        { playerId: 'p3', name: 'Вика', score: -100, place: 3 },
      ],
      [
        { id: 1, playerId: 'p1', delta: 500, reason: 'correct', value: 500, note: null, at: 0, undoes: null, undoneBy: null },
      ],
      5000,
    );
    expect(storage.loadActive()).toBeNull();
    expect(storage.listFinished()).toEqual([
      {
        id: meta.id,
        title: 'Пятница',
        createdAt: 1000,
        finishedAt: 5000,
        players: 3,
        winners: ['Аня', 'Борис'],
        topScore: 500,
      },
    ]);
    const other = { ...meta, id: '99999999-2222-3333-4444-555555555555', title: 'Суббота' };
    storage.finish(other, [{ playerId: 'p1', name: 'Гена', score: 40, place: 1 }], [], 9000);
    expect(storage.allResults().map((r) => [r.title, r.place, r.name, r.score])).toEqual([
      ['Пятница', 1, 'Аня', 500],
      ['Пятница', 1, 'Борис', 500],
      ['Пятница', 3, 'Вика', -100],
      ['Суббота', 1, 'Гена', 40],
    ]);
    expect(storage.results(meta.id)).toEqual([
      { place: 1, name: 'Аня', score: 500 },
      { place: 1, name: 'Борис', score: 500 },
      { place: 3, name: 'Вика', score: -100 },
    ]);
  });
});

describe('CSV', () => {
  it('UTF-8 с BOM, разделитель «;», кавычки при необходимости', () => {
    const csv = resultsCsv([
      { place: 1, name: 'Аня', score: 500 },
      { place: 2, name: 'Борис; "Бо"', score: -100 },
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe('место;имя;счёт\r\n1;Аня;500\r\n2;"Борис; ""Бо""";-100\r\n');
  });

  it('все игры одним файлом: дата, игра, место, имя, счёт', () => {
    const at = new Date(2026, 11, 7, 18, 5).getTime();
    const csv = allResultsCsv([
      { title: 'Бой 1', finishedAt: at, place: 1, name: 'Аня', score: 50 },
      { title: 'Бой 1', finishedAt: at, place: 2, name: 'Борис', score: 10 },
    ]);
    expect(csv.slice(1)).toBe('дата;игра;место;имя;счёт\r\n2026-12-07 18:05;Бой 1;1;Аня;50\r\n2026-12-07 18:05;Бой 1;2;Борис;10\r\n');
  });

  it('имя файла без запрещённых символов', () => {
    expect(csvFileName('Финал: "весна"/2026', Date.UTC(2026, 10, 28))).toBe('2026-11-28 Финал весна 2026.csv');
  });
});
