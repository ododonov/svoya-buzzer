/**
 * Обновление программы с пульта: сервер проверяет последний релиз на GitHub,
 * по кнопке ведущего скачивает новый svoya-buzzer.exe, подменяет себя и перезапускается.
 */

/** Что сейчас делает обновление. */
export type UpdateState = 'idle' | 'downloading' | 'restarting' | 'failed';

/** Состояние обновления, как его видит пульт (GET /api/update). */
export interface UpdateStatus {
  /** Версия запущенной программы, например «0.6.0». */
  current: string;
  /** Последняя версия на GitHub; null — ещё не проверяли или проверка не удалась. */
  latest: string | null;
  /** Есть версия новее текущей. */
  available: boolean;
  /** Страница релиза на GitHub: что нового и ручное скачивание. */
  releaseUrl: string | null;
  /** Обновиться кнопкой можно: программа запущена из exe и в релизе есть exe. */
  installable: boolean;
  /** Идёт игра: обновлять нельзя, пока её не завершат или не отменят. */
  busy: boolean;
  state: UpdateState;
  /** Доля скачанного, 0…1; null — не скачиваем или размер неизвестен. */
  progress: number | null;
  /** Почему не удалась проверка или установка. */
  error: string | null;
}

/** Номер версии из тега или строки: «v0.7.0» → [0, 7, 0]; не версия — null. */
export function parseVersion(raw: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Сравнение версий: < 0 — a старше b, 0 — равны, > 0 — a новее. Не версия считается старше любой. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return va ? 1 : vb ? -1 : 0;
  for (let i = 0; i < 3; i++) {
    const d = va[i]! - vb[i]!;
    if (d !== 0) return d;
  }
  return 0;
}
