import { useEffect, useState } from 'react';

interface GameSummary {
  id: string;
  title: string;
  finishedAt: number;
  players: number;
  winners: string[];
  topScore: number | null;
}

export const csvUrl = (gameId: string) => `/api/games/${gameId}/results.csv`;
export const ALL_CSV_URL = '/api/games/results.csv';

/** Список прошлых игр с победителем и выгрузкой итогов в CSV (F12). */
export function PastGames() {
  const [games, setGames] = useState<GameSummary[] | null>(null);
  useEffect(() => {
    fetch('/api/games')
      .then((r) => r.json() as Promise<{ games: GameSummary[] }>)
      .then(({ games }) => setGames(games))
      .catch(() => setGames([]));
  }, []);

  if (games === null) return null;
  return (
    <section className="panel past-games">
      <div className="past-games-head">
        <h2>Прошлые игры</h2>
        {games.length > 0 && (
          <a className="past-games-all" href={ALL_CSV_URL} download>
            Скачать все результаты в CSV
          </a>
        )}
      </div>
      {games.length === 0 ? (
        <p className="muted">Завершённых игр пока нет</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Дата</th>
              <th>Игра</th>
              <th>Победитель</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {games.map((g) => (
              <tr key={g.id}>
                <td className="nowrap">
                  {new Date(g.finishedAt).toLocaleString('ru-RU', {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
                <td>{g.title}</td>
                <td>
                  {g.winners.join(', ') || '—'}
                  {g.topScore !== null && <span className="muted"> · {g.topScore}</span>}
                </td>
                <td>
                  <a href={csvUrl(g.id)} download>
                    Скачать CSV
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
