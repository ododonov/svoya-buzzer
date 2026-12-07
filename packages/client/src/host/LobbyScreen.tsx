import { CLOCK_SYNC, MAX_PLAYERS, MIN_PLAYERS, valueButtons, type HostPlayer, type HostView } from '@svoya/shared';
import { useEffect, useState } from 'react';
import { QrPair } from '../board/QrPair';
import { useLanAddresses } from '../board/useJoinLink';
import { PlayerDialog } from './PlayerDialogs';
import { SettingsDialog } from './SettingsForm';
import { WifiForm } from './WifiForm';
import { unlockAudio } from './sound';
import type { HostApi } from './useHost';

/** Экран «Лобби» (7.1): QR-код и ссылка, подключившиеся игроки, настройки, старт. */
export function LobbyScreen({ api, view }: { api: HostApi; view: HostView }) {
  // Сети ноутбука читаются при открытии лобби и по кнопке ⟳ — например, если хот-спот
  // включили уже после запуска программы.
  const [netKey, setNetKey] = useState(0);
  const lan = useLanAddresses(netKey);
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
              className="lobby-refresh"
              title="Обновить список сетей"
              aria-label="Обновить список сетей"
              onClick={() => setNetKey((k) => k + 1)}
            >
              ⟳
            </button>
          </span>
        </div>
        <WifiForm
          adapterName={adapterName}
          reloadKey={netKey}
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
            unlockAudio();
            api.send({ type: 'startGame' });
          }}
        >
          Начать игру
        </button>
        {!enough && <p className="muted small">Нужно хотя бы {MIN_PLAYERS} игрока</p>}
      </section>

      {settingsOpen && (
        <SettingsDialog
          initial={view.settings}
          onSave={(next) => api.send({ type: 'updateSettings', settings: next })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {editing && (
        <PlayerDialog api={api} player={editing} canKick canAdjust={false} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
