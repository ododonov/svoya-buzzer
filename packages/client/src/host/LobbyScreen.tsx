import { CLOCK_SYNC, MAX_PLAYERS, MIN_PLAYERS, valueButtons, type HostPlayer, type HostView } from '@svoya/shared';
import { useEffect, useState } from 'react';
import { QrPair } from '../board/QrPair';
import { PlayerDialog } from './PlayerDialogs';
import { PlayerNameCheck, RatingNamesStatus } from './RatingNames';
import { checkPlayerName, useRatingNames } from './useRatingNames';
import { SettingsDialog } from './SettingsForm';
import { WifiForm } from './WifiForm';
import { unlockAudio } from './sound';
import type { HostApi } from './useHost';
import { useNetworks } from './useNetworks';

/** Экран «Лобби» (7.1): QR-код и ссылка, подключившиеся игроки, настройки, старт. */
export function LobbyScreen({ api, view }: { api: HostApi; view: HostView }) {
  // Сети ноутбука читаются при открытии лобби и по кнопке обновления — например, если хот-спот
  // включили уже после запуска программы.
  const [netKey, setNetKey] = useState(0);
  const { lan, wifi, loading: netLoading } = useNetworks(netKey);
  const [selected, setSelected] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState<HostPlayer | null>(null);

  // Выбранная сеть могла пропасть после обновления списка — тогда берём первую.
  const address = (selected && lan.some((a) => a.address === selected) ? selected : lan[0]?.address) ?? null;
  const adapterName = lan.find((a) => a.address === address)?.name ?? null;
  // Порт тот же, что у пульта: в разработке это Vite, в сборке — сам сервер.
  const port = window.location.port ? `:${window.location.port}` : '';
  const link = address ? `http://${address}${port}/play` : null;

  // Табло на проекторе показывает тот же QR-код, что выбран здесь.
  const { send, status } = api;
  useEffect(() => {
    if (link && status === 'open') send({ type: 'setJoinUrl', url: link });
  }, [link, status, send]);

  const enough = view.players.length >= MIN_PLAYERS;
  const s = view.settings;
  // Рейтинговая игра: имена сверяются с таблицей рейтинга, чтобы итоги легли на тех же игроков.
  const ratingNames = useRatingNames(s.rated);
  const names = ratingNames.status === 'ok' ? ratingNames.names : null;
  const unmatched = names ? view.players.filter((p) => checkPlayerName(p.name, names).kind !== 'exact') : [];
  const exactButDiffers = names
    ? view.players.filter((p) => {
        const m = checkPlayerName(p.name, names);
        return m.kind === 'exact' && m.canonical !== p.name;
      })
    : [];

  return (
    <div className="lobby">
      <section className="panel lobby-join">
        <h2>Подключение игроков</h2>
        <div className="lobby-adapter">
          <label htmlFor="lobby-network">Сеть ноутбука</label>
          <span className="lobby-network">
            {lan.length > 0 ? (
              <select
                id="lobby-network"
                value={address ?? ''}
                onChange={(e) => setSelected(e.target.value)}
                disabled={lan.length < 2}
              >
                {lan.map((a) => (
                  <option key={a.address} value={a.address}>
                    {a.name} — {a.address}
                  </option>
                ))}
              </select>
            ) : (
              <span id="lobby-network" className="muted">
                Не найден адрес в локальной сети
              </span>
            )}
            <button
              type="button"
              className={netLoading ? 'lobby-refresh is-loading' : 'lobby-refresh'}
              title={netLoading ? 'Опрашиваем сети…' : 'Обновить список сетей'}
              aria-label="Обновить список сетей"
              aria-busy={netLoading}
              disabled={netLoading}
              onClick={() => setNetKey((k) => k + 1)}
            >
              <RefreshIcon />
            </button>
          </span>
        </div>
        <WifiForm
          adapterName={adapterName}
          interfaces={wifi}
          current={view.wifi ?? null}
          onGenerate={(wifi) => send({ type: 'setWifi', wifi })}
          onClear={() => send({ type: 'setWifi', wifi: null })}
        />
        <QrPair wifi={view.wifi ?? null} link={link} variant="host" qrWidth={320} />
        <p className="muted small">Телефоны должны быть в той же Wi-Fi сети, что и этот ноутбук.</p>
      </section>

      <section className="panel lobby-players">
        <h2>
          {view.title} <span className="muted">· игроки {view.players.length}/{MAX_PLAYERS}</span>
        </h2>
        {view.players.length === 0 && <p className="muted">Ждём подключения…</p>}
        <RatingNamesStatus state={ratingNames} players={view.players} onReload={ratingNames.reload} />
        <ul className="lobby-list">
          {view.players.map((p) => (
            <li key={p.id}>
              <button type="button" className="lobby-player" onClick={() => setEditing(p)}>
                <span className={`dot${p.connected ? ' dot-on' : ''}`} />
                <span className="lobby-player-name">{p.name}</span>
                <span className={`ping${p.rttMs !== null && p.rttMs > CLOCK_SYNC.highRttWarnMs ? ' ping-bad' : ''}`}>
                  {p.connected ? (p.rttMs === null ? '…' : `${Math.round(p.rttMs)} мс`) : 'нет связи'}
                </span>
              </button>
              {names && (
                <div className="lobby-name-check">
                  <PlayerNameCheck api={api} player={p} names={names} />
                </div>
              )}
            </li>
          ))}
        </ul>

        <div className="lobby-summary">
          <span>Нажатие {s.buzzTimeoutMs ? `${s.buzzTimeoutMs / 1000} с` : 'без лимита'}</span>
          <span>Ответ {s.answerTimeoutMs ? `${s.answerTimeoutMs / 1000} с` : 'без лимита'}</span>
          <span>{valueButtons(s).join('/')}</span>
          <span>Минусы: {{ full: 'полные', half: 'половинчатые', none: 'нет' }[s.penaltyMode]}</span>
          <button type="button" className="link" onClick={() => setSettingsOpen(true)}>
            Настройки
          </button>
        </div>

        <button
          type="button"
          className="primary big"
          disabled={!enough}
          onClick={() => {
            const odd = [...unmatched, ...exactButDiffers];
            if (
              odd.length > 0 &&
              !window.confirm(
                `Имена не совпадают с рейтингом: ${odd.map((p) => p.name).join(', ')}.\n\n` +
                  'В рейтинге они появятся как новые игроки. Всё равно начать игру?',
              )
            ) {
              return;
            }
            unlockAudio();
            api.send({ type: 'startGame' });
          }}
        >
          Начать игру
        </button>
        {!enough && <p className="muted small">Нужно хотя бы {MIN_PLAYERS} игрока</p>}
        <button
          type="button"
          className="link danger lobby-cancel"
          onClick={() => {
            const ok = window.confirm(
              `Отменить игру «${view.title}»? Она будет удалена, подключившиеся игроки выйдут из лобби.`,
            );
            if (ok) api.send({ type: 'cancelGame' });
          }}
        >
          Отменить игру
        </button>
      </section>

      {settingsOpen && (
        <SettingsDialog
          initial={view.settings}
          onSave={(next) => api.send({ type: 'updateSettings', settings: next })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {editing && (
        <PlayerDialog
          api={api}
          player={editing}
          canKick
          canAdjust={false}
          names={names}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** Значок «обновить» того же размера, что и «глаз» у пароля Wi-Fi. */
function RefreshIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20 4v5h-5" />
    </svg>
  );
}
