import type { Wifi } from '@svoya/shared';
import { useEffect, useState, type FormEvent } from 'react';

interface WifiInterface {
  name: string;
  ssid: string | null;
}

/** Имена Wi-Fi сетей адаптеров ноутбука (Windows сообщает их через netsh). */
export function useWifiInterfaces(reloadKey = 0): WifiInterface[] {
  const [list, setList] = useState<WifiInterface[]>([]);
  useEffect(() => {
    fetch('/api/wifi')
      .then((r) => r.json() as Promise<{ interfaces: WifiInterface[] }>)
      .then(({ interfaces }) => setList(interfaces))
      .catch(() => setList([]));
  }, [reloadKey]);
  return list;
}

/**
 * Данные для QR-кода Wi-Fi: имя сети подставляется по выбранному адаптеру, пароль
 * вводится вручную и нигде не сохраняется — только уходит на сервер в память для табло.
 */
export function WifiForm({
  adapterName,
  reloadKey,
  current,
  onGenerate,
  onClear,
}: {
  /** Меняется по кнопке «Обновить список сетей» — перечитываем имена Wi-Fi сетей. */
  reloadKey: number;
  /** Имя выбранного сетевого адаптера — по нему ищем имя Wi-Fi сети. */
  adapterName: string | null;
  current: Wifi | null;
  onGenerate: (wifi: Wifi) => void;
  onClear: () => void;
}) {
  const interfaces = useWifiInterfaces(reloadKey);
  const detected = interfaces.find((i) => i.name === adapterName)?.ssid ?? null;
  const [ssid, setSsid] = useState(current?.ssid ?? '');
  const [ssidEdited, setSsidEdited] = useState(current !== null);
  const [password, setPassword] = useState(current?.password ?? '');
  const [shown, setShown] = useState(false);

  // Пока ведущий не правил имя сети сам, оно следует за выбранным адаптером.
  useEffect(() => {
    if (!ssidEdited) setSsid(detected ?? '');
  }, [detected, ssidEdited]);

  const cleanSsid = ssid.trim();
  const tooShort = password.length > 0 && password.length < 8;
  const valid = cleanSsid.length > 0 && cleanSsid.length <= 32 && !tooShort;
  const unchanged = current !== null && current.ssid === cleanSsid && current.password === password;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) onGenerate({ ssid: cleanSsid, password });
  };

  return (
    <form className="wifi-form" onSubmit={submit} autoComplete="off">
      <label className="wifi-row">
        <span>Wi-Fi сеть</span>
        <input
          value={ssid}
          maxLength={32}
          placeholder={adapterName ? 'имя сети' : 'нет сети'}
          onChange={(e) => {
            setSsid(e.target.value);
            setSsidEdited(true);
          }}
        />
      </label>
      <label className="wifi-row">
        <span>Пароль</span>
        <span className="wifi-password">
          <input
            type={shown ? 'text' : 'password'}
            value={password}
            maxLength={63}
            placeholder="пусто — открытая сеть"
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className="wifi-eye"
            aria-label={shown ? 'Скрыть пароль' : 'Показать пароль'}
            title={shown ? 'Скрыть пароль' : 'Показать пароль'}
            aria-pressed={shown}
            onClick={() => setShown((x) => !x)}
          >
            <EyeIcon crossed={shown} />
          </button>
        </span>
      </label>
      {tooShort && <p className="wifi-error">Пароль Wi-Fi — не короче 8 символов</p>}
      <div className="wifi-actions">
        <button type="submit" className="primary" disabled={!valid || unchanged}>
          Сгенерировать QR
        </button>
        {current && (
          <button type="button" className="link" onClick={onClear}>
            Убрать QR сети
          </button>
        )}
      </div>
    </form>
  );
}

function EyeIcon({ crossed }: { crossed: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {crossed && <path d="M3 3l18 18" />}
    </svg>
  );
}
