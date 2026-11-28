/** Дата для названия игры: 28.11.2026 (по местному времени). */
export function formatGameDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** «Бой 3 (28.11.2026)». */
export function battleTitle(n: number, d: Date): string {
  return `Бой ${n} (${formatGameDate(d)})`;
}

/**
 * Название следующей игры по умолчанию: «Бой N (дата)», где N — следующий номер
 * среди уже сыгранных сегодня боёв. Игры с другими названиями и другими датами не считаются.
 */
export function nextBattleTitle(existing: readonly string[], d: Date): string {
  const date = formatGameDate(d).replace(/\./g, '\\.');
  const re = new RegExp(`^Бой (\\d+) \\(${date}\\)$`);
  let max = 0;
  for (const title of existing) {
    const m = re.exec(title.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return battleTitle(max + 1, d);
}
