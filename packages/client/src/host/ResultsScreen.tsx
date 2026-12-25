import type { HostView } from '@svoya/shared';
import { useState } from 'react';
import { csvUrl } from './PastGames';
import { RatingExportButton } from './Sheets';
import type { HostApi } from './useHost';
import { useNextTitle } from './useNextTitle';

/** Места по убыванию счёта; равные очки делят место (как на сервере). */
export function standings(view: HostView) {
  const rows = [...view.players].sort((a, b) => b.score - a.score);
  return rows.map((p) => ({ ...p, place: rows.findIndex((x) => x.score === p.score) + 1 }));
}

/** Итоги завершённой игры: сохранены на сервере, доступна выгрузка в CSV. */
export function ResultsScreen({ api, view, onNewGame }: { api: HostApi; view: HostView; onNewGame: () => void }) {
  const rows = standings(view);
  // Только что завершённая игра уже в истории, но учитываем её и явно — на случай задержки записи.
  const nextTitle = useNextTitle(view.title);
  const unsaved = view.unsaved?.games.some((g) => g.id === view.gameId) ?? false;
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <section className="panel results">
      <h2>
        Итоги · {view.title}
        {view.settings.rated && <span className="rated-badge">рейтинговая</span>}
      </h2>
      <ol className="results-list">
        {rows.map((p) => (
          <li key={p.id} className={`results-row place-${p.place}`}>
            <span className="results-place">{p.place}</span>
            <span className="results-name">{p.name}</span>
            <span className="results-score">{p.score}</span>
          </li>
        ))}
      </ol>
      {/* Выгрузка читает базу, поэтому до сохранения недоступна (плашка — над экраном). */}
      {unsaved && <p className="muted">Скачать CSV и выгрузить в рейтинг можно после сохранения.</p>}
      {view.gameId && !unsaved && (
        <div className="results-export">
          <span className="muted">Выгрузить итоги:</span>
          {view.settings.rated && <RatingExportButton ids={[view.gameId]} rated onStatus={setStatus} />}
          <a className="button small" href={csvUrl(view.gameId)} download>
            Скачать CSV
          </a>
        </div>
      )}
      {status && <p className={status.ok ? 'sheets-ok' : 'past-games-error'}>{status.text}</p>}
      <div className="modal-actions">
        <button type="button" onClick={onNewGame}>
          Новая игра…
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => api.send({ type: 'createGame', title: nextTitle, settings: view.settings })}
        >
          Ещё игра: {nextTitle}
        </button>
      </div>
    </section>
  );
}
