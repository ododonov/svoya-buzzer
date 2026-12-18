import type { SheetTarget } from '../storage';
import { RESULTS_HEADER } from '../storage/csv';

/**
 * Эталонные таблицы, в которые программа соглашается писать. Структура взята с шаблонов
 * «Своя игра — игровой день (шаблон)» и «Своя игра — рейтинг игроков»: формулы этих таблиц
 * читают лист данных по колонкам A:H, поэтому запись в таблицу другого устройства
 * могла бы молча испортить расчёты — такая выгрузка отклоняется.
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
  /**
   * Где в таблице список игроков: лист, колонка и её заголовок в первой строке.
   * В рейтинге — все игроки, когда-либо игравшие; в таблице дня — регистрация на сегодня.
   */
  players: { sheet: string; column: string; title: string };
}

export const TEMPLATES: Record<SheetTarget, SheetTemplate> = {
  tournament: {
    name: 'таблица игрового дня',
    dataSheet: 'Экспорт приложения',
    sheets: [
      'День',
      'Регистрация',
      'Жеребьёвка',
      'Ручной ввод',
      'Экспорт приложения',
      'Итоги дня',
      'Для рейтинга',
      'Справочник',
    ],
    header: RESULTS_HEADER,
    players: { sheet: 'Регистрация', column: 'A', title: 'Игрок' },
  },
  rating: {
    name: 'таблица рейтинга',
    dataSheet: 'Импорт',
    sheets: ['Рейтинг Эло', 'История', 'Импорт', 'Настройки', 'Бои'],
    header: RESULTS_HEADER,
    players: { sheet: 'Бои', column: 'K', title: 'Игроки' },
  },
};

const norm = (s: string) => s.trim();

/**
 * Проверка структуры таблицы по эталону. Возвращает текст причины отказа или null,
 * если таблица типовая.
 */
export function checkStructure(target: SheetTarget, sheetTitles: readonly string[], header: readonly string[] | null) {
  const t = TEMPLATES[target];
  const titles = new Set(sheetTitles.map(norm));
  const missing = t.sheets.filter((s) => !titles.has(s));
  if (missing.length > 0) {
    const other = TEMPLATES[target === 'tournament' ? 'rating' : 'tournament'];
    if (other.sheets.every((s) => titles.has(s))) {
      return `По ссылке открывается ${other.name}, а нужна ${t.name} — проверьте, не перепутаны ли ссылки.`;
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
