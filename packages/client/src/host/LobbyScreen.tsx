import { CLOCK_SYNC, MAX_PLAYERS, MIN_PLAYERS, valueButtons, type HostPlayer, type HostView } from '@svoya/shared';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { PlayerDialog } from './PlayerDialogs';
import { SettingsDialog } from './SettingsForm';
import { unlockAudio } from './sound';
import type { HostApi } from './useHost';

interface LanAddress {
  name: string;
  address: string;
}

/** Виртуальные адаптеры (WSL, Hyper-V, VirtualBox) телефонам недоступны — ставим их в конец. */
const isVirtual = (a: LanAddress) => /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback/i.test(a.name);

function useLanAddresses(): LanAddress[] {
  const [list, setList] = useState<LanAddress[]>([]);
  useEffect(() => {
    fetch('/api/lan')
      .then((r) => r.json() as Promise<{ addresses: LanAddress[] }>)
      .then(({ addresses }) => setList([...addresses].sort((a, b) => Number(isVirtual(a)) - Number(isVirtual(b)))))
      .catch(() => setList([]));
  }, []);
  return list;
}

/** Экран «Лобби» (7.1): QR-код и ссылка, подключившиеся игроки, настройки, старт. */
export function LobbyScreen({ api, view }: { api: HostApi; view: HostView }) {
  const lan = useLanAddresses();
  const [selected, setSelected] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState<HostPlayer | null>(null);

  const address = selected ?? lan[0]?.address ?? null;
  // Порт тот же, что у пульта: в разработке это Vite, в сборке — сам сервер.
  const port = window.location.port ? `:${window.location.port}` : '';
  const link = address ? `http://${address}${port}/play` : null;

  useEffect(() => {
    if (!link) return;
    QRCode.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'M' })
      .then(setQr)
      .catch(() => setQr(null));
  }, [link]);

  const enough = view.players.length >= MIN_PLAYERS;
  const s = view.settings;

  return (
    <div className="lobby">
      <section className="panel lobby-join">
        <h2>Подключение игроков</h2>
        {qr ? <img className="qr" src={qr} alt="QR-код для входа" /> : <div className="qr qr-empty">Нет сети</div>}
        {link ? <div className="lobby-link">{link}</div> : <p className="muted">Не найден адрес в локальной сети</p>}
        {lan.length > 1 && (
          <label className="lobby-adapter">
            Сеть:
            <select value={address ?? ''} onChange={(e) => setSelected(e.target.value)}>
              {lan.map((a) => (
                <option key={a.address} value={a.address}>
                  {a.name} — {a.address}
                </option>
              ))}
            </select>
          </label>
        )}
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
          <span>{valueButtons(s.valueStep).join('/')}</span>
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
