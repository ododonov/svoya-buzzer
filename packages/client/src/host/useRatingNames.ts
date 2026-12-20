import { matchName, type NameMatch } from '@svoya/shared';
import { useCallback, useEffect, useState } from 'react';

/** Имена из таблицы рейтинга (имя и фамилия, как в таблице) и текущий Эло. */
export interface RatingNames {
  rating: string[];
  /** Эло по имени; null — лист «Рейтинг Эло» не прочитан. */
  elo: Record<string, number> | null;
  eloError?: string;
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

/** Имена из таблицы рейтинга для рейтинговой игры; при enabled = false ничего не запрашивается. */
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

/** Сверка имени игрока с рейтингом: совпадение, подсказки или «нет в рейтинге». */
export function checkPlayerName(name: string, n: RatingNames): NameMatch {
  return matchName(name, n.rating);
}
