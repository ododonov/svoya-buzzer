import { normalizeName } from './names';
import type { BoardDay } from './state';

/**
 * Игровой день: очки дня по итогам боёв и жеребьёвка по столам. Формулы перенесены
 * из таблицы «Своя игра — игровой день» (листы «Для рейтинга», «Итоги дня», «Жеребьёвка»),
 * чтобы расклад совпадал с тем, к которому привыкли ведущие.
 */

/** Строка итогов: один игрок в одном завершённом бою дня. */
export interface DayResult {
  gameId: string;
  /** Сколько игроков было в бою. */
  players: number;
  place: number;
  name: string;
  score: number;
  /** Счёт без минусов. */
  plusScore: number;
}

/** Итог игрока за день. */
export interface DayStat {
  name: string;
  games: number;
  wins: number;
  /** Очки дня: сумма очков за бои. */
  points: number;
  score: number;
  plusScore: number;
  /** С кем игрок уже был в одном бою сегодня (ключи normalizeName). */
  met: Set<string>;
}

/** Один и тот же игрок, записанный по-разному («Аня», « аня»), — один ключ. */
export const nameKey = (name: string) => normalizeName(name);

/**
 * Очки за бой: 3·(игроков − место)/(игроков − 1) + 1 + счёт без минусов/200.
 * Делящие место получают среднее из занятых мест (двое вторых — по 2,5). Бой одного игрока очков не даёт.
 */
export function battlePoints(players: number, avgPlace: number, plusScore: number): number {
  if (players <= 1) return 0;
  return (3 * (players - avgPlace)) / (players - 1) + 1 + plusScore / 200;
}

/** Итоги дня по игрокам: бои, победы, очки дня, суммы счёта; с кем уже играли. */
export function dayStats(rows: readonly DayResult[]): Map<string, DayStat> {
  const sharing = new Map<string, number>();
  const byGame = new Map<string, string[]>();
  for (const r of rows) {
    const k = `${r.gameId}|${r.place}`;
    sharing.set(k, (sharing.get(k) ?? 0) + 1);
    byGame.set(r.gameId, [...(byGame.get(r.gameId) ?? []), nameKey(r.name)]);
  }
  const stats = new Map<string, DayStat>();
  for (const r of rows) {
    const key = nameKey(r.name);
    const s = stats.get(key) ?? {
      name: r.name.trim(),
      games: 0,
      wins: 0,
      points: 0,
      score: 0,
      plusScore: 0,
      met: new Set(),
    };
    const avgPlace = r.place + ((sharing.get(`${r.gameId}|${r.place}`) ?? 1) - 1) / 2;
    s.games++;
    if (r.place === 1) s.wins++;
    s.points += battlePoints(r.players, avgPlace, r.plusScore);
    s.score += r.score;
    s.plusScore += r.plusScore;
    for (const other of byGame.get(r.gameId) ?? []) if (other !== key) s.met.add(other);
    stats.set(key, s);
  }
  return stats;
}

/**
 * Итоги дня для табло; null — сегодня боёв ещё не было. `rows` — по времени завершения боёв.
 * Добавленные вручную показываются без места; выбывшие остаются, только если играли.
 */
export function boardDay(
  date: string,
  rows: readonly (DayResult & { title: string })[],
  roster: { added: readonly string[]; out: readonly string[] },
): BoardDay | null {
  if (rows.length === 0) return null;
  const stats = dayStats(rows);
  // Очки сравниваются до сотых: суммы дробей у равных игроков могут разойтись в последнем знаке.
  const round = (n: number) => Math.round(n * 100) / 100;
  const played = [...stats.values()]
    .map(({ name, games, wins, points }) => ({ name, games, wins, points: round(points) }))
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'ru'));
  const seen = new Set([...stats.keys(), ...roster.out.map(nameKey)]);
  const waiting = roster.added.filter((name) => {
    const key = nameKey(name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const games = new Map<string, BoardDay['games'][number]>();
  for (const r of rows) {
    const g = games.get(r.gameId) ?? { id: r.gameId, title: r.title, results: [] };
    g.results.push({ place: r.place, name: r.name, score: r.score });
    games.set(r.gameId, g);
  }
  return {
    date,
    players: [
      ...played.map((p) => ({ place: played.findIndex((x) => x.points === p.points) + 1, ...p })),
      ...waiting.map((name) => ({ place: null, name: name.trim(), games: 0, wins: 0, points: 0 })),
    ],
    games: [...games.values()].reverse(),
  };
}

export type DrawMode = 'swiss' | 'eloEven' | 'eloStrong' | 'random';

export const DRAW_MODES: Record<DrawMode, { title: string; hint: string; elo: boolean }> = {
  swiss: {
    title: 'Швейцарка (по очкам дня)',
    hint: 'Сильные по очкам дня играют вместе; до первого боя — случайно.',
    elo: false,
  },
  eloEven: { title: 'По Эло: ровные столы', hint: 'Змейка по Эло: за каждым столом сильные и слабые.', elo: true },
  eloStrong: { title: 'По Эло: сильные вместе', hint: 'Столы подряд по Эло: сильные с сильными.', elo: true },
  random: { title: 'Случайно', hint: 'Случайный расклад; другой — кнопкой «Перемешать».', elo: false },
};

/** Эло игрока без рейтинга (как старт в таблице рейтинга). */
export const DEFAULT_ELO = 1000;

/**
 * Эло для показа — целым числом, как в таблице рейтинга (формат ячеек «0»: половина — вверх).
 * Жеребьёвка считает по точному значению: таблица тоже сортирует по нему.
 */
export const formatElo = (elo: number): string => String(Math.round(elo));

export interface DrawInput {
  /** Участники жеребьёвки по порядку регистрации (выбывшие уже исключены). */
  names: readonly string[];
  mode: DrawMode;
  /** Максимум игроков за столом (не меньше 2). */
  maxPerTable: number;
  /** «Перемешать»: другое число — другой случайный расклад при равенстве. */
  seed: number;
  stats: Map<string, DayStat>;
  /** Эло по имени игрока; null — для игрока нет рейтинга. */
  eloOf: (name: string) => number | null;
}

export interface DrawSeat {
  table: number;
  name: string;
  elo: number | null;
  points: number;
  games: number;
  /** Кто за этим столом уже играл сегодня с этим игроком. */
  met: string[];
}

/** Детерминированное «случайное» число 0…1 для игрока — как в таблице: от числа «Перемешать» и строки. */
function pseudoRandom(seed: number, row: number): number {
  const x = Math.abs(Math.sin(seed * 12.9898 + row * 78.233)) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Жеребьёвка по столам. Игроки сортируются по ключу режима и раскладываются на
 * ⌈N / макс⌉ столов: «ровные столы» — змейкой (1, 2, 3, 3, 2, 1, …), остальные — подряд,
 * первые столы на одного больше, если поровну не делится.
 */
export function drawTables(input: DrawInput): DrawSeat[] {
  const { names, mode, stats } = input;
  const np = names.length;
  if (np < 2) return [];
  const mx = Math.max(2, Math.floor(input.maxPerTable) || 2);
  const seed = Number.isFinite(input.seed) ? input.seed : 1;
  const played = names.some((n) => (stats.get(nameKey(n))?.games ?? 0) > 0);
  const byElo = mode === 'eloEven' || mode === 'eloStrong';
  const swissNow = mode === 'swiss' && played;

  const rows = names.map((name, i) => {
    const s = stats.get(nameKey(name));
    const elo = input.eloOf(name);
    const el = elo ?? DEFAULT_ELO;
    const rnd = pseudoRandom(seed, i + 2);
    const points = s?.points ?? 0;
    return {
      name,
      elo,
      points,
      games: s?.games ?? 0,
      ka: byElo ? el : swissNow ? points : rnd,
      kb: swissNow ? el + rnd / 10 : rnd,
    };
  });
  rows.sort((a, b) => b.ka - a.ka || b.kb - a.kb);

  const nk = Math.ceil(np / mx);
  const bsz = Math.floor(np / nk);
  const extra = np % nk;
  const tableOf = (i: number) => {
    if (mode === 'eloEven') return Math.floor(i / nk) % 2 === 0 ? (i % nk) + 1 : nk - (i % nk);
    return i < extra * (bsz + 1)
      ? Math.floor(i / (bsz + 1)) + 1
      : extra + Math.floor((i - extra * (bsz + 1)) / bsz) + 1;
  };
  const seated = rows.map((r, pos) => ({ ...r, pos, table: tableOf(pos) }));
  seated.sort((a, b) => a.table - b.table || a.pos - b.pos);

  return seated.map((r) => {
    const met = stats.get(nameKey(r.name))?.met ?? new Set<string>();
    return {
      table: r.table,
      name: r.name,
      elo: r.elo,
      points: r.points,
      games: r.games,
      met: seated
        .filter((o) => o.table === r.table && o.name !== r.name && met.has(nameKey(o.name)))
        .map((o) => o.name),
    };
  });
}

/** Состав дня без повторов: имена по порядку, одно написание на игрока (первое встреченное). */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const n of names) {
    const k = nameKey(n);
    if (k && !seen.has(k)) seen.set(k, n.trim().replace(/\s+/g, ' '));
  }
  return [...seen.values()];
}
