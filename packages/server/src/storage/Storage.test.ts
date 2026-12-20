import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { csvFileName, resultsCsv } from './csv';
import type { ScoreEvent } from '../engine';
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
        results: [
          { place: 1, name: 'Аня', score: 500, plusScore: 500 },
          { place: 1, name: 'Борис', score: 500, plusScore: 500 },
          { place: 3, name: 'Вика', score: -100, plusScore: -100 },
        ],
        rated: false,
        exported: false,
      },
    ]);
    const other = { ...meta, id: '99999999-2222-3333-4444-555555555555', title: 'Суббота' };
    storage.finish(other, [{ playerId: 'p1', name: 'Гена', score: 40, place: 1 }], [], 9000);
    expect(storage.exportRows().map((r) => [r.title, r.players, r.place, r.name, r.score])).toEqual([
      ['Пятница', 3, 1, 'Аня', 500],
      ['Пятница', 3, 1, 'Борис', 500],
      ['Пятница', 3, 3, 'Вика', -100],
      ['Суббота', 1, 1, 'Гена', 40],
    ]);
    expect(storage.exportRows([other.id])).toEqual([
      { gameId: other.id, title: 'Суббота', finishedAt: 9000, players: 1, place: 1, name: 'Гена', score: 40, plusScore: 40 },
    ]);
  });

  it('страницы списка, выгрузка выбранных игр и удаление только завершённых', () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 1; n <= 5; n++) {
      storage.finish({ ...meta, id: id(n), title: `Бой ${n}` }, [{ playerId: 'p1', name: 'Аня', score: n, place: 1 }], [], n * 1000);
    }
    storage.saveActive({ ...meta, id: id(9), title: 'Идёт' }, { a: 1 }, 1, 9000);
    expect(storage.finishedIds()).toEqual([id(5), id(4), id(3), id(2), id(1)]);
    expect(storage.listFinished(2, 2).map((g) => g.title)).toEqual(['Бой 3', 'Бой 2']);
    expect(storage.exportRows([id(4), id(2)]).map((r) => r.title)).toEqual(['Бой 2', 'Бой 4']);

    storage.finish(
      { ...meta, id: id(6), title: 'С журналом' },
      [{ playerId: 'p1', name: 'Аня', score: 10, place: 1 }],
      [{ id: 1, playerId: 'p1', delta: 10, reason: 'correct', value: 10, note: null, at: 0, undoes: null, undoneBy: null }],
      6000,
    );
    expect(storage.deleteFinished([id(2), id(6), id(9), id(2)])).toBe(2);
    expect(storage.finishedIds()).toEqual([id(5), id(4), id(3), id(1)]);
    expect(storage.exportRows([id(2), id(6)])).toEqual([]);
    expect(storage.loadActive()).toEqual({ gameId: id(9), state: { a: 1 } });
  });

  it('игры группируются по дням, участники дня — без повторов', () => {
    const day = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
    const ids = ['a', 'b', 'c'].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`);
    storage.finish({ id: ids[0]!, title: 'Бой 1', settings: {} }, [{ playerId: 'p1', name: 'Аня', score: 1, place: 1 }], [], day(19, 20));
    storage.finish(
      { id: ids[1]!, title: 'Бой 1', settings: {} },
      [
        { playerId: 'p1', name: 'Аня', score: 1, place: 1 },
        { playerId: 'p2', name: 'Борис', score: 0, place: 2 },
      ],
      [],
      day(20, 18),
    );
    storage.finish({ id: ids[2]!, title: 'Бой 2', settings: {} }, [{ playerId: 'p3', name: 'Аня', score: 5, place: 1 }], [], day(20, 21));
    expect(storage.finishedDays()).toEqual([
      { date: '2026-12-20', ids: [ids[2], ids[1]] },
      { date: '2026-12-19', ids: [ids[0]] },
    ]);
    expect(storage.dayPlayerNames('2026-12-20')).toEqual(['Аня', 'Борис']);
    expect(storage.dayPlayerNames('2026-12-18')).toEqual([]);
  });

  it('счёт без минусов: без штрафов за неверные ответы, отменённый штраф не считается, правки входят', () => {
    const ev = (id: number, playerId: string, delta: number, reason: ScoreEvent['reason'], undoes: number | null = null) =>
      ({ id, playerId, delta, reason, value: null, note: null, at: 0, undoes, undoneBy: null }) satisfies ScoreEvent;
    storage.finish(
      meta,
      [
        { playerId: 'p1', name: 'Аня', score: 70, place: 1 },
        { playerId: 'p2', name: 'Борис', score: -30, place: 2 },
      ],
      [
        ev(1, 'p1', 30, 'correct'),
        ev(2, 'p1', -20, 'wrong'),
        ev(3, 'p1', 50, 'correct'),
        ev(4, 'p1', 10, 'manual'),
        ev(5, 'p2', -40, 'wrong'),
        ev(6, 'p2', 40, 'undo', 5),
        ev(7, 'p2', -30, 'wrong'),
      ],
      5000,
    );
    expect(storage.exportRows().map((r) => [r.name, r.score, r.plusScore])).toEqual([
      ['Аня', 70, 90],
      ['Борис', -30, 0],
    ]);
  });
});

describe('CSV', () => {
  const row = (place: number, name: string, score: number, plusScore: number) => ({
    gameId: meta.id,
    title: 'Бой 1, финал',
    finishedAt: new Date(2026, 11, 7, 18, 5).getTime(),
    players: 2,
    place,
    name,
    score,
    plusScore,
  });

  it('для Excel: UTF-8 с BOM, разделитель «;», дата ГГГГ-ММ-ДД, кавычки при необходимости', () => {
    const csv = resultsCsv([row(1, 'Аня', 500, 500), row(2, 'Борис; "Бо"', -100, 200)]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe(
      'game_id;дата;игра;игроков;место;игрок;счёт;счёт без минусов\r\n' +
        `${meta.id};2026-12-07;Бой 1, финал;2;1;Аня;500;500\r\n` +
        `${meta.id};2026-12-07;Бой 1, финал;2;2;"Борис; ""Бо""";-100;200\r\n`,
    );
  });

  it('имя файла без запрещённых символов', () => {
    expect(csvFileName('Финал: "весна"/2026', new Date(2026, 10, 28, 12).getTime())).toBe('2026-11-28 Финал весна 2026.csv');
  });
});
