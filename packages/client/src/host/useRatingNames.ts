import { matchName, type NameMatch } from '@svoya/shared';
import { useCallback, useEffect, useState } from 'react';

/** Имена из таблиц: игроки рейтинга и новички, зарегистрированные сегодня в таблице турнира. */
export interface RatingNames {
  rating: string[];
  registered: string[];
  warning: string | null;
}

export type RatingNamesState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ok'; names: RatingNames };

// Список общий для лобби, игры и окна игрока: читается из Google один раз и по кнопке «Обновить».
let cache: { promise: Promise<RatingNames> } | null = null;
const listeners = new Set<() => void>();

function load(force: boolean): Promise<RatingNames> {
  if (!cache || force) {
    const promise = fetch('/api/sheets/players').then(async (r) => {
      const body = (await r.json().catch(() => null)) as (RatingNames & { error?: string }) | null;
      if (!r.ok || !body) throw new Error(body?.error ?? `Сервер ответил ${r.status}`);
      return body;
    });
    cache = { promise };
    // Ошибку не кэшируем: следующий запрос попробует снова.
    promise.catch(() => {
      if (cache?.promise === promise) cache = null;
    });
    listeners.forEach((l) => l());
  }
  return cache.promise;
}

/** Имена из таблиц для рейтинговой игры; при enabled = false ничего не запрашивается. */
export function useRatingNames(enabled: boolean): RatingNamesState & { reload: () => void } {
  const [state, setState] = useState<RatingNamesState>({ status: enabled ? 'loading' : 'off' });
  const [gen, setGen] = useState(0);

  useEffect(() => {
    const l = () => setGen((g) => g + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setState({ status: 'off' });
      return;
    }
    let alive = true;
    setState({ status: 'loading' });
    load(false).then(
      (names) => alive && setState({ status: 'ok', names }),
      (e: Error) => alive && setState({ status: 'error', error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, gen]);

  const reload = useCallback(() => void load(true).catch(() => {}), []);
  return { ...state, reload };
}

/** Все известные имена: рейтинг и новички дня. */
export const knownNames = (n: RatingNames) => [...n.rating, ...n.registered];

/** Сверка имени игрока: совпадение, подсказки или «нет в таблицах»; новичок дня тоже считается совпадением. */
export function checkPlayerName(name: string, n: RatingNames): NameMatch & { newcomer?: boolean } {
  const m = matchName(name, knownNames(n));
  if (m.kind === 'exact') return { ...m, newcomer: !n.rating.includes(m.canonical) };
  return m;
}
