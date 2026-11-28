import type { HostView } from '@svoya/shared';
import { csvUrl } from './PastGames';
import type { HostApi } from './useHost';

/** Места по убыванию счёта; равные очки делят место (как на сервере). */
export function standings(view: HostView) {
  const rows = [...view.players].sort((a, b) => b.score - a.score);
  return rows.map((p) => ({ ...p, place: rows.findIndex((x) => x.score === p.score) + 1 }));
}

/** Итоги завершённой игры: сохранены на сервере, доступна выгрузка в CSV. */
export function ResultsScreen({ api, view, onNewGame }: { api: HostApi; view: HostView; onNewGame: () => void }) {
  const rows = standings(view);
  return (
    <section className="panel results">
      <h2>Итоги · {view.title}</h2>
      <ol className="results-list">
        {rows.map((p) => (
          <li key={p.id} className={`results-row place-${p.place}`}>
            <span className="results-place">{p.place}</span>
            <span className="results-name">{p.name}</span>
            <span className="results-score">{p.score}</span>
          </li>
        ))}
      </ol>
      <div className="modal-actions">
        {view.gameId && (
          <a className="button-link" href={csvUrl(view.gameId)} download>
            Скачать CSV
          </a>
        )}
        <button type="button" onClick={onNewGame}>
          Новая игра…
        </button>
        <button
          type="button"
          className="primary big"
          onClick={() => api.send({ type: 'createGame', title: nextTitle(), settings: view.settings })}
        >
          Ещё игра с теми же настройками
        </button>
      </div>
    </section>
  );
}

function nextTitle(): string {
  const now = new Date();
  return `Игра ${now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}, ${now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}
