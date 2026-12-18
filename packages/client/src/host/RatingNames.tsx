import type { HostPlayer } from '@svoya/shared';
import { checkPlayerName, knownNames, type RatingNames, type RatingNamesState } from './useRatingNames';
import type { HostApi } from './useHost';

/**
 * Сверка имён в лобби рейтинговой игры: строка состояния (список прочитан, сколько игроков
 * найдено в рейтинге) и кнопка повторного чтения таблиц.
 */
export function RatingNamesStatus({
  state,
  players,
  onReload,
}: {
  state: RatingNamesState;
  players: HostPlayer[];
  onReload: () => void;
}) {
  if (state.status === 'off') return null;
  let text: string;
  let cls = 'rating-status muted small';
  if (state.status === 'loading') text = 'Читаем имена игроков из таблиц…';
  else if (state.status === 'error') {
    text = `Имена из рейтинга не прочитаны: ${state.error}`;
    cls = 'rating-status small past-games-error';
  } else {
    // Засчитывается только точное написание: «иван балашов» ещё нужно переименовать в «Иван Балашов».
    const found = players.filter((p) => {
      const m = checkPlayerName(p.name, state.names);
      return m.kind === 'exact' && m.canonical === p.name;
    }).length;
    text =
      `Сверка с рейтингом: найдено ${found} из ${players.length}. ` +
      'Нажмите на подсказку, чтобы переименовать игрока как в таблице — телефон запомнит новое имя.';
  }
  return (
    <div className={cls}>
      <span>{text}</span>
      {state.status === 'ok' && state.names.warning && <span className="muted"> {state.names.warning}</span>}
      {state.status !== 'loading' && (
        <button type="button" className="link" onClick={onReload}>
          Обновить список
        </button>
      )}
    </div>
  );
}

/** Метка у игрока: «в рейтинге», «новичок дня», подсказки для переименования или «нет в таблицах». */
export function PlayerNameCheck({ api, player, names }: { api: HostApi; player: HostPlayer; names: RatingNames }) {
  const m = checkPlayerName(player.name, names);
  const rename = (name: string) => api.send({ type: 'renamePlayer', playerId: player.id, name });
  if (m.kind === 'exact') {
    if (m.canonical !== player.name) {
      return (
        <button type="button" className="name-chip name-suggest" onClick={() => rename(m.canonical)}>
          → {m.canonical}
        </button>
      );
    }
    return m.newcomer ? (
      <span className="name-chip name-new" title="Зарегистрирован сегодня, в рейтинге появится после выгрузки">
        новичок
      </span>
    ) : (
      <span className="name-chip name-ok" title="Имя совпадает с рейтингом">
        ✓ в рейтинге
      </span>
    );
  }
  if (m.kind === 'suggest') {
    return (
      <span className="name-suggestions">
        {m.candidates.slice(0, 3).map((c) => (
          <button key={c} type="button" className="name-chip name-suggest" onClick={() => rename(c)}>
            → {c}
          </button>
        ))}
      </span>
    );
  }
  return (
    <span className="name-chip name-missing" title="Такого имени нет в таблицах: в рейтинге появится новый игрок">
      нет в рейтинге
    </span>
  );
}

/** Подсказки в окне игрока и общий список имён для поля ввода. */
export function NameSuggestions({
  name,
  names,
  onPick,
}: {
  name: string;
  names: RatingNames;
  onPick: (name: string) => void;
}) {
  const m = checkPlayerName(name, names);
  return (
    <>
      <datalist id="rating-names">
        {knownNames(names).map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <p className="small name-hint">
        {m.kind === 'exact' && m.canonical === name.trim() ? (
          <span className="sheets-ok">{m.newcomer ? 'Новичок дня из регистрации' : '✓ Имя есть в рейтинге'}</span>
        ) : m.kind === 'none' ? (
          <span className="muted">Нет в таблицах — начните вводить фамилию, появится список</span>
        ) : (
          <>
            <span className="muted">Как в таблицах: </span>
            {(m.kind === 'exact' ? [m.canonical] : m.candidates).map((c) => (
              <button key={c} type="button" className="name-chip name-suggest" onClick={() => onPick(c)}>
                {c}
              </button>
            ))}
          </>
        )}
      </p>
    </>
  );
}
