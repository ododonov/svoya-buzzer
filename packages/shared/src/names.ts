/**
 * Сверка имён игроков с именами из таблиц рейтинга. В рейтинге имена фиксированные
 * («Имя Фамилия»), а с телефона игрок вводит как придётся: «аня», «Балашов», «Иван Б.».
 */

/** Для сравнения: регистр, «ё», лишние пробелы и точки не важны. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type NameMatch =
  /** Имя совпадает с рейтингом (возможно, с точностью до регистра и «ё» — тогда canonical отличается). */
  | { kind: 'exact'; canonical: string }
  /** Похожие имена из рейтинга — от самого вероятного. */
  | { kind: 'suggest'; candidates: string[] }
  | { kind: 'none' };

/** Расстояние Левенштейна (опечатки в коротких строках). */
function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/**
 * Насколько введённое имя похоже на имя из рейтинга (0 — не похоже).
 * Каждое слово ввода должно совпасть со своим словом кандидата: целиком (5),
 * как начало слова — «Иван Б» (3), или с одной-двумя опечатками (2).
 */
function similarity(input: string, candidate: string): number {
  const words = input.split(' ');
  const pool = candidate.split(' ');
  let score = 0;
  for (const w of words) {
    let best = 0;
    let at = -1;
    pool.forEach((c, i) => {
      const s =
        c === w ? 5 : w.length >= 1 && c.startsWith(w) ? 3 : w.length >= 4 && distance(w, c) <= (w.length >= 7 ? 2 : 1) ? 2 : 0;
      if (s > best) {
        best = s;
        at = i;
      }
    });
    if (best === 0) return 0;
    pool.splice(at, 1);
    score += best;
  }
  return score;
}

/** Сопоставить имя игрока с именами из таблиц. */
export function matchName(name: string, known: readonly string[]): NameMatch {
  const n = normalizeName(name);
  if (!n) return { kind: 'none' };
  const exact = known.find((k) => normalizeName(k) === n);
  if (exact) return { kind: 'exact', canonical: exact };
  const scored = known
    .map((k) => ({ k, s: similarity(n, normalizeName(k)) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.k.localeCompare(b.k, 'ru'));
  if (scored.length === 0) {
    // Вся строка целиком с опечаткой (например, слитно или с перестановкой букв).
    const close = known.filter((k) => distance(n, normalizeName(k)) <= 2);
    return close.length ? { kind: 'suggest', candidates: close } : { kind: 'none' };
  }
  return { kind: 'suggest', candidates: scored.slice(0, 5).map((x) => x.k) };
}
