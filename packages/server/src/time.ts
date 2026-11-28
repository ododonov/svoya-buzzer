/** Начало отсчёта серверного времени — момент запуска процесса. */
const origin = process.hrtime.bigint();

/**
 * Серверное время в миллисекундах с дробной частью (монотонные часы, 5.1).
 * Шкала одна на весь процесс: к ней приводятся все метки нажатий.
 */
export function serverNow(): number {
  return Number(process.hrtime.bigint() - origin) / 1e6;
}
