import { PLAYER_NAME_MAX, type HostPlayer } from '@svoya/shared';
import { useState } from 'react';
import { NameSuggestions } from './RatingNames';
import { Modal } from './SettingsForm';
import type { RatingNames } from './useRatingNames';
import type { HostApi } from './useHost';

/** Действия с игроком: правка счёта (F10), переименование, удаление (F3). */
export function PlayerDialog({
  api,
  player,
  canKick,
  canAdjust,
  names = null,
  onClose,
}: {
  api: HostApi;
  player: HostPlayer;
  canKick: boolean;
  canAdjust: boolean;
  /** Имена из таблиц рейтинга (рейтинговая игра): подсказки для переименования. */
  names?: RatingNames | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(player.name);
  const [delta, setDelta] = useState('');
  const [note, setNote] = useState('');
  const amount = Math.round(Number(delta));
  const amountOk = Number.isFinite(amount) && amount > 0;

  const adjust = (sign: 1 | -1) => {
    if (!amountOk) return;
    api.send(
      note.trim()
        ? { type: 'adjustScore', playerId: player.id, delta: sign * amount, note: note.trim() }
        : { type: 'adjustScore', playerId: player.id, delta: sign * amount },
    );
    onClose();
  };

  return (
    <Modal title={`${player.name} · ${player.score}`} onClose={onClose}>
      {canAdjust && (
        <section className="dialog-section">
          <h3>Изменить счёт</h3>
          <div className="adjust">
            <input
              type="number"
              min={1}
              placeholder="очки"
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
              autoFocus
            />
            <button type="button" className="good" disabled={!amountOk} onClick={() => adjust(1)}>
              + Добавить
            </button>
            <button type="button" className="bad" disabled={!amountOk} onClick={() => adjust(-1)}>
              − Вычесть
            </button>
          </div>
          <input
            className="adjust-note"
            placeholder="комментарий (кот в мешке, спор…)"
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </section>
      )}
      <section className="dialog-section">
        <h3>Имя</h3>
        <div className="adjust">
          <input
            value={name}
            maxLength={PLAYER_NAME_MAX}
            list={names ? 'rating-names' : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            disabled={!name.trim() || name.trim() === player.name}
            onClick={() => {
              api.send({ type: 'renamePlayer', playerId: player.id, name: name.trim() });
              onClose();
            }}
          >
            Переименовать
          </button>
        </div>
        {names && <NameSuggestions name={name} names={names} onPick={setName} />}
      </section>
      <div className="modal-actions">
        {canKick && (
          <button
            type="button"
            className="bad"
            onClick={() => {
              if (window.confirm(`Удалить игрока «${player.name}» из игры?`)) {
                api.send({ type: 'kickPlayer', playerId: player.id });
                onClose();
              }
            }}
          >
            Удалить из игры
          </button>
        )}
        <button type="button" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </Modal>
  );
}
