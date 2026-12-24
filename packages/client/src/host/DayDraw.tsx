import {
  dayStats,
  DRAW_MODES,
  drawTables,
  formatElo,
  matchName,
  nameKey,
  uniqueNames,
  type DayResult,
  type DrawMode,
} from '@svoya/shared';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { hostPost } from './api';
import { DayPaymentBox, notifyDayChanged, today } from './DayPayment';
import { Modal } from './SettingsForm';
import { useRatingNames, type RatingNames } from './useRatingNames';

interface Roster {
  added: string[];
  out: string[];
}

interface DayData {
  players: string[];
  results: DayResult[];
  roster: Roster;
}

const SETTINGS_KEY = 'svoya.host.draw.v1';

interface DrawSettings {
  mode: DrawMode;
  maxPerTable: number;
  seed: number;
}

function loadSettings(): DrawSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { mode: 'swiss', maxPerTable: 4, seed: 1, ...(JSON.parse(raw) as Partial<DrawSettings>) };
  } catch {
    // нет сохранённых — по умолчанию
  }
  return { mode: 'swiss', maxPerTable: 4, seed: 1 };
}

/** Настроена ли таблица рейтинга (ссылка и ключ): только тогда читаем Эло. */
function useRatingConfigured(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    fetch('/api/sheets')
      .then((r) => (r.ok ? (r.json() as Promise<{ ratingUrl: string; serviceEmail: string | null }>) : null))
      .then((c) => setOk(!!c?.ratingUrl && !!c.serviceEmail))
      .catch(() => setOk(false));
  }, []);
  return ok;
}

/** Эло игрока по рейтингу: имя сверяется так же, как в лобби (регистр, «ё», пробелы не важны). */
function eloLookup(names: RatingNames | null) {
  const elo = names?.elo;
  if (!elo) return () => null;
  const list = Object.keys(elo);
  return (name: string): number | null => {
    const m = matchName(name, list);
    return m.kind === 'exact' ? (elo[m.canonical] ?? null) : null;
  };
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('ru-RU');

/**
 * Окно «Игроки дня»: список игроков дня, сбор за день и жеребьёвка.
 * Жеребьёвка игрового дня (как на листе «Жеребьёвка» прежней таблицы дня): игроки дня —
 * сыгравшие сегодня, игроки текущей игры и добавленные вручную; выбывших можно отметить.
 * Расклад только показывается — за столы игроки садятся и подключаются сами.
 */
export function DrawDialog({ current, onClose }: { current: readonly string[]; onClose: () => void }) {
  const [day, setDay] = useState<DayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [settings, setSettings] = useState(loadSettings);
  const configured = useRatingConfigured();
  const rating = useRatingNames(configured);
  const names = rating.status === 'ok' ? rating.names : null;
  const eloReady = !!names?.elo;

  useEffect(() => {
    fetch(`/api/day?date=${today()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`Сервер ответил ${r.status}`);
        setDay((await r.json()) as DayData);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)), [settings]);

  // Режимы по Эло — только при прочитанном рейтинге; иначе переходим на швейцарку.
  const mode: DrawMode = DRAW_MODES[settings.mode].elo && !eloReady ? 'swiss' : settings.mode;

  const stats = useMemo(() => dayStats(day?.results ?? []), [day]);
  const eloOf = useMemo(() => eloLookup(names), [names]);
  const all = useMemo(
    () => (day ? uniqueNames([...day.players, ...current, ...day.roster.added]) : []),
    [day, current],
  );
  const outKeys = new Set((day?.roster.out ?? []).map(nameKey));
  const active = all.filter((n) => !outKeys.has(nameKey(n)));
  // Состав сравнивается строкой: массив active новый на каждый рендер.
  const activeKey = active.join('\n');
  const seats = useMemo(
    () =>
      drawTables({
        names: activeKey ? activeKey.split('\n') : [],
        mode,
        maxPerTable: settings.maxPerTable,
        seed: settings.seed,
        stats,
        eloOf,
      }),
    [activeKey, mode, settings.maxPerTable, settings.seed, stats, eloOf],
  );

  const saveRoster = (roster: Roster) => {
    setError(null);
    setDay((d) => (d ? { ...d, roster } : d));
    hostPost('/api/day/roster', { date: today(), ...roster })
      .then(notifyDayChanged)
      .catch((e: Error) => setError(e.message));
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!day) return;
    const name = newName.trim().replace(/\s+/g, ' ');
    if (!name) return;
    setNewName('');
    const key = nameKey(name);
    const out = day.roster.out.filter((n) => nameKey(n) !== key);
    if (all.some((n) => nameKey(n) === key)) saveRoster({ ...day.roster, out });
    else saveRoster({ added: [...day.roster.added, name], out });
  };

  const toggleOut = (name: string) => {
    if (!day) return;
    const key = nameKey(name);
    const isOut = day.roster.out.some((n) => nameKey(n) === key);
    saveRoster({
      ...day.roster,
      out: isOut ? day.roster.out.filter((n) => nameKey(n) !== key) : [...day.roster.out, name],
    });
  };

  const removeAdded = (name: string) => {
    if (!day) return;
    const key = nameKey(name);
    saveRoster({
      added: day.roster.added.filter((n) => nameKey(n) !== key),
      out: day.roster.out.filter((n) => nameKey(n) !== key),
    });
  };

  const addedKeys = new Set((day?.roster.added ?? []).map(nameKey));
  const playedKeys = new Set([...(day?.players ?? []), ...current].map(nameKey));
  const tables = [...new Set(seats.map((s) => s.table))];

  let eloNote: string | null = null;
  if (!configured) eloNote = 'Режимы по Эло доступны, когда в «Google Таблицы» указаны таблица рейтинга и ключ.';
  else if (rating.status === 'loading') eloNote = 'Читаем текущие рейтинги…';
  else if (rating.status === 'error') eloNote = `Рейтинг не прочитан: ${rating.error}. Режимы по Эло недоступны.`;
  else if (names && !names.elo)
    eloNote = `Эло не прочитан: ${names.eloError ?? 'нет данных'}. Режимы по Эло недоступны.`;

  return (
    <Modal title={all.length > 0 ? `Игроки дня · ${all.length}` : 'Игроки дня'} onClose={onClose} wide>
      {day === null && !error ? (
        <p className="muted">Загружаем игровой день…</p>
      ) : (
        <div className="draw">
          <section className="draw-roster">
            <h3>
              Список{' '}
              {all.length > active.length && (
                <span className="muted">
                  · играют {active.length} из {all.length}
                </span>
              )}
            </h3>
            <form className="draw-add" onSubmit={add}>
              <input
                value={newName}
                list={names ? 'draw-rating-names' : undefined}
                placeholder="Имя Фамилия"
                maxLength={100}
                onChange={(e) => setNewName(e.target.value)}
              />
              {names && (
                <datalist id="draw-rating-names">
                  {names.rating.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              )}
              <button type="submit" disabled={!newName.trim()}>
                Добавить
              </button>
            </form>
            {all.length === 0 ? (
              <p className="muted small">Пока никого: добавьте пришедших или дождитесь подключения в лобби.</p>
            ) : (
              <table className="draw-table">
                <thead>
                  <tr>
                    <th>Игрок</th>
                    {eloReady && <th>Эло</th>}
                    <th title="Боёв сегодня">Боёв</th>
                    <th title="Очки дня: сумма очков за бои">Очки</th>
                    <th title="Выбыл: не участвует в жеребьёвке">Выбыл</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {all.map((n) => {
                    const s = stats.get(nameKey(n));
                    const out = outKeys.has(nameKey(n));
                    const elo = eloOf(n);
                    return (
                      <tr key={n} className={out ? 'is-out' : undefined}>
                        <td>{n}</td>
                        {eloReady && <td className={elo === null ? 'muted' : undefined}>{elo === null ? 'новый' : formatElo(elo)}</td>}
                        <td>{s?.games ?? 0}</td>
                        <td>{s ? fmt(s.points) : '—'}</td>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`${n} выбыл`}
                            checked={out}
                            onChange={() => toggleOut(n)}
                          />
                        </td>
                        <td>
                          {addedKeys.has(nameKey(n)) && !playedKeys.has(nameKey(n)) && (
                            <button type="button" className="small danger" onClick={() => removeAdded(n)}>
                              Убрать
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <DayPaymentBox current={current} />
          </section>

          <section className="draw-result">
            <h3>Жеребьёвка</h3>
            <div className="draw-controls">
              <label>
                <span>Режим</span>
                <select value={mode} onChange={(e) => setSettings((s) => ({ ...s, mode: e.target.value as DrawMode }))}>
                  {(Object.keys(DRAW_MODES) as DrawMode[]).map((m) => (
                    <option key={m} value={m} disabled={DRAW_MODES[m].elo && !eloReady}>
                      {DRAW_MODES[m].title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Макс. за столом</span>
                <input
                  type="number"
                  min={2}
                  max={12}
                  value={settings.maxPerTable}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, maxPerTable: Math.max(2, Number(e.target.value) || 2) }))
                  }
                />
              </label>
              <button type="button" onClick={() => setSettings((s) => ({ ...s, seed: s.seed + 1 }))}>
                Перемешать
              </button>
            </div>
            <p className="small muted">
              {DRAW_MODES[mode].hint}
              {eloNote && (
                <>
                  <br />
                  {eloNote}
                </>
              )}
            </p>
            {seats.length === 0 ? (
              <p className="muted">Нужно минимум 2 игрока, не отмеченных «Выбыл».</p>
            ) : (
              <div className="draw-tables">
                {tables.map((t) => (
                  <div key={t} className="draw-card">
                    <h4>Стол {t}</h4>
                    <ul>
                      {seats
                        .filter((s) => s.table === t)
                        .map((s) => (
                          <li key={s.name}>
                            <span className="draw-name">{s.name}</span>
                            <span className="muted small">
                              {eloReady && `Эло ${s.elo === null ? 'новый' : formatElo(s.elo)} · `}
                              {s.games > 0 ? `очки ${fmt(s.points)}` : 'ещё не играл'}
                            </span>
                            {s.met.length > 0 && (
                              <span className="draw-met small">уже играл с: {s.met.join(', ')}</span>
                            )}
                          </li>
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      {error && <p className="past-games-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </Modal>
  );
}
