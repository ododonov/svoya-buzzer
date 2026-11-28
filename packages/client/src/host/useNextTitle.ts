import { battleTitle, nextBattleTitle } from '@svoya/shared';
import { useEffect, useState } from 'react';

/**
 * Название следующей игры: «Бой N (дата)», N — следующий номер среди сегодняшних
 * боёв в истории (плюс только что завершённая игра, если она передана).
 */
export function useNextTitle(alsoPlayed?: string): string {
  const [title, setTitle] = useState(() => battleTitle(1, new Date()));
  useEffect(() => {
    let cancelled = false;
    fetch('/api/games')
      .then((r) => r.json() as Promise<{ games: { title: string }[] }>)
      .then(({ games }) => games.map((g) => g.title))
      .catch(() => [] as string[])
      .then((titles) => {
        if (!cancelled) setTitle(nextBattleTitle(alsoPlayed ? [...titles, alsoPlayed] : titles, new Date()));
      });
    return () => {
      cancelled = true;
    };
  }, [alsoPlayed]);
  return title;
}
