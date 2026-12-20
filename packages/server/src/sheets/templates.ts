import { RESULTS_HEADER } from '../storage/csv';

/**
 * Эталонная таблица, в которую программа соглашается писать: «Своя игра — рейтинг игроков».
 * Формулы таблицы читают лист «Импорт» по колонкам A:H, поэтому запись в таблицу другого
 * устройства могла бы молча испортить расчёты — такая выгрузка отклоняется.
 */
export interface SheetTemplate {
  /** Как назвать таблицу ведущему. */
  name: string;
  /** Лист, на который дописываются строки итогов. */
  dataSheet: string;
  /** Листы, которые обязаны быть в таблице (лишние листы допускаются). */
  sheets: readonly string[];
  /** Заголовок листа данных: ровно эти колонки, начиная с A1. */
  header: readonly string[];
  /** Где в таблице список всех игроков рейтинга: лист, колонка и её заголовок в первой строке. */
  players: { sheet: string; column: string; title: string };
  /** Текущий рейтинг: лист, строка заголовка и колонки имени и Эло с их заголовками. */
  elo: { sheet: string; headerRow: number; name: [string, string]; elo: [string, string] };
}

export const RATING_TEMPLATE: SheetTemplate = {
  name: 'таблица рейтинга',
  dataSheet: 'Импорт',
  sheets: ['Рейтинг Эло', 'История', 'Импорт', 'Настройки', 'Бои'],
  header: RESULTS_HEADER,
  players: { sheet: 'Бои', column: 'K', title: 'Игроки' },
  elo: { sheet: 'Рейтинг Эло', headerRow: 3, name: ['C', 'Игрок'], elo: ['D', 'Эло'] },
};

/** Прежняя таблица игрового дня: её листы узнаём, чтобы подсказать, что ссылка не та. */
const OLD_DAY_SHEETS = ['Регистрация', 'Жеребьёвка', 'Экспорт приложения'];

const norm = (s: string) => s.trim();

/**
 * Проверка структуры таблицы по эталону. Возвращает текст причины отказа или null,
 * если таблица типовая.
 */
export function checkStructure(sheetTitles: readonly string[], header: readonly string[] | null): string | null {
  const t = RATING_TEMPLATE;
  const titles = new Set(sheetTitles.map(norm));
  const missing = t.sheets.filter((s) => !titles.has(s));
  if (missing.length > 0) {
    if (OLD_DAY_SHEETS.every((s) => titles.has(s))) {
      return `По ссылке открывается таблица игрового дня, а нужна ${t.name}: таблица дня больше не используется.`;
    }
    const list = missing.map((s) => `«${s}»`).join(', ');
    return `Таблица не совпадает с эталоном («${t.name}»): нет ${missing.length > 1 ? 'листов' : 'листа'} ${list}.`;
  }
  const got = (header ?? []).map(norm);
  while (got.length > 0 && got.at(-1) === '') got.pop();
  if (got.length !== t.header.length || t.header.some((h, i) => got[i] !== h)) {
    return (
      `На листе «${t.dataSheet}» первая строка не совпадает с эталоном. ` +
      `Нужно: ${t.header.join(' | ')}; в таблице: ${got.length ? got.join(' | ') : 'пусто'}.`
    );
  }
  return null;
}
