import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { hostPost } from './api';
import { SheetsExportButtons } from './Sheets';

interface GameSummary {
  id: string;
  title: string;
  finishedAt: number;
  players: number;
  winners: string[];
  topScore: number | null;
  /** Все игроки по местам: счёт и счёт без минусов. */
  results: { place: number; name: string; score: number; plusScore: number }[];
  rated: boolean;
  /** Выгружена ли в таблицы по текущим ссылкам. */
  exported: { tournament: boolean; rating: boolean };
}

interface GamesPage {
  games: GameSummary[];
  /** Сколько всего завершённых игр. */
  total: number;
  /** Id всех завершённых игр — для «Выделить все». */
  ids: string[];
}

/** Игр на одной странице списка. */
export const PAGE_SIZE = 20;

export const csvUrl = (gameId: string) => `/api/games/${gameId}/results.csv`;

const postGames = (path: 'export.csv' | 'delete', ids: string[]) => hostPost(`/api/games/${path}`, { ids });

/** Имя файла из Content-Disposition (filename*=UTF-8''…). */
function fileNameOf(r: Response): string {
  const m = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') ?? '');
  return m ? decodeURIComponent(m[1]!) : 'results.csv';
}

function games(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} игру`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} игры`;
  return `${n} игр`;
}

/**
 * Прошлые игры (F12): по 20 на странице, итоги всех игроков, выделение флажками
 * (в том числе всех игр сразу), выгрузка выделенных в CSV и удаление после подтверждения.
 */
export function PastGames() {
  const [data, setData] = useState<GamesPage | null>(null);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetsStatus, setSheetsStatus] = useState<{ ok: boolean; text: string } | null>(null);
  /** Рейтинговые среди всех выделенных (в том числе на других страницах), по данным сервера. */
  const [ratedSelected, setRatedSelected] = useState(false);
  const pageCheckbox = useRef<HTMLInputElement>(null);

  const load = useCallback((p: number) => {
    fetch(`/api/games?limit=${PAGE_SIZE}&offset=${p * PAGE_SIZE}`)
      .then((r) => r.json() as Promise<GamesPage>)
      .then((d) => {
        const lastPage = Math.max(0, Math.ceil(d.total / PAGE_SIZE) - 1);
        // После удаления страница могла опустеть — переходим на последнюю существующую.
        if (p > lastPage) {
          setPage(lastPage);
          return;
        }
        setData(d);
        const all = new Set(d.ids);
        setSelected((prev) => new Set([...prev].filter((id) => all.has(id))));
      })
      .catch(() => setData({ games: [], total: 0, ids: [] }));
  }, []);

  useEffect(() => load(page), [load, page]);

  // На странице видны не все выделенные игры: есть ли среди них рейтинговые, известно только по видимым,
  // поэтому для кнопки «В общий рейтинг» считаем видимые, а невидимые — допускаем (сервер пропустит лишние).
  useEffect(() => {
    if (!data) return;
    const visible = new Map(data.games.map((g) => [g.id, g.rated]));
    setRatedSelected([...selected].some((id) => visible.get(id) ?? true));
  }, [data, selected]);

  const onPage = data?.games ?? [];
  const pageSelected = onPage.filter((g) => selected.has(g.id)).length;
  useEffect(() => {
    if (pageCheckbox.current) pageCheckbox.current.indeterminate = pageSelected > 0 && pageSelected < onPage.length;
  }, [pageSelected, onPage.length]);

  if (data === null) return null;
  const pages = Math.ceil(data.total / PAGE_SIZE);
  const count = selected.size;
  const allSelected = data.total > 0 && count === data.total;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const togglePage = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      const all = onPage.every((g) => next.has(g.id));
      for (const g of onPage) {
        if (all) next.delete(g.id);
        else next.add(g.id);
      }
      return next;
    });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const download = () =>
    run(async () => {
      const r = await postGames('export.csv', [...selected]);
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = fileNameOf(r);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });

  const setRated = (id: string, rated: boolean) =>
    run(async () => {
      await hostPost('/api/games/rated', { ids: [id], rated });
      load(page);
    });

  const remove = () => {
    const titles = data.games.filter((g) => selected.has(g.id)).map((g) => `«${g.title}»`);
    const list = count <= 5 && titles.length === count ? `\n\n${titles.join('\n')}` : '';
    if (!window.confirm(`Удалить результаты: ${games(count)}?${list}\n\nЭто действие нельзя отменить.`)) return;
    void run(async () => {
      await postGames('delete', [...selected]);
      setSelected(new Set());
      load(page);
    });
  };

  return (
    <section className="panel past-games">
      <div className="past-games-head">
        <h2>Прошлые игры</h2>
        {data.total > 0 && (
          <div className="past-games-actions">
            <span className="muted">{count > 0 ? `Выделено: ${count}` : 'Ничего не выделено'}</span>
            <button
              type="button"
              className="link"
              onClick={() => setSelected(allSelected ? new Set() : new Set(data.ids))}
            >
              {allSelected ? 'Снять выделение' : `Выделить все (${data.total})`}
            </button>
            <SheetsExportButtons
              ids={[...selected]}
              rated={ratedSelected}
              onStatus={setSheetsStatus}
              onDone={() => load(page)}
            />
            <button type="button" className="primary" disabled={count === 0 || busy} onClick={() => void download()}>
              Скачать в CSV
            </button>
            <button type="button" className="bad" disabled={count === 0 || busy} onClick={remove}>
              Удалить
            </button>
          </div>
        )}
      </div>
      {error && <p className="past-games-error">{error}</p>}
      {sheetsStatus && <p className={sheetsStatus.ok ? 'sheets-ok' : 'past-games-error'}>{sheetsStatus.text}</p>}
      {data.total === 0 ? (
        <p className="muted">Завершённых игр пока нет</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th className="past-games-check">
                  <input
                    ref={pageCheckbox}
                    type="checkbox"
                    aria-label="Выделить игры на этой странице"
                    title="Выделить игры на этой странице"
                    checked={onPage.length > 0 && pageSelected === onPage.length}
                    onChange={togglePage}
                  />
                </th>
                <th>Дата</th>
                <th>Игра</th>
                <th>Результаты</th>
                <th title="Рейтинговая игра: только такие выгружаются в общую таблицу">Рейт.</th>
                <th title="Выгружена в таблицу турнира (Т) и в общую таблицу рейтинга (Р) по текущим ссылкам">
                  Выгружена
                </th>
                <th />
              </tr>
            </thead>
            <tbody>
              {onPage.map((g) => (
                <tr key={g.id} className={selected.has(g.id) ? 'is-selected' : undefined}>
                  <td className="past-games-check">
                    <input
                      type="checkbox"
                      aria-label={`Выделить «${g.title}»`}
                      checked={selected.has(g.id)}
                      onChange={() => toggle(g.id)}
                    />
                  </td>
                  <td className="nowrap">
                    {new Date(g.finishedAt).toLocaleString('ru-RU', {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </td>
                  <td>{g.title}</td>
                  <td className="past-games-results">
                    {g.results.length === 0
                      ? '—'
                      : g.results.map((r, i) => (
                          <Fragment key={i}>
                            {i > 0 && <span className="past-games-sep"> · </span>}
                            <span className={r.place === 1 ? 'past-games-player winner' : 'past-games-player'}>
                              {r.name} {r.score} <span className="muted">({r.plusScore})</span>
                            </span>
                          </Fragment>
                        ))}
                  </td>
                  <td className="past-games-check">
                    <input
                      type="checkbox"
                      aria-label={`«${g.title}» — рейтинговая`}
                      title="Рейтинговая игра"
                      checked={g.rated}
                      disabled={busy}
                      onChange={(e) => void setRated(g.id, e.target.checked)}
                    />
                  </td>
                  <td className="nowrap past-games-exported">
                    {g.exported.tournament && <span title="Выгружена в таблицу турнира">Т✓</span>}
                    {g.exported.rating && <span title="Выгружена в общую таблицу рейтинга">Р✓</span>}
                  </td>
                  <td>
                    <a href={csvUrl(g.id)} download>
                      CSV
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <nav className="past-games-pager" aria-label="Страницы">
              <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
                ← Назад
              </button>
              <span>
                Страница {page + 1} из {pages}
              </span>
              <button type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
                Вперёд →
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
