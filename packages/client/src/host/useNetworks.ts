import { useEffect, useState } from 'react';
import { fetchLanAddresses, type LanAddress } from '../board/useJoinLink';
import { fetchWifiInterfaces, type WifiInterface } from './WifiForm';

/** Значок обновления крутится хотя бы столько, чтобы быстрый опрос не выглядел как мигание. */
const MIN_SPIN_MS = 500;

/**
 * Сети ноутбука для лобби: адреса адаптеров и имена Wi-Fi сетей. Смена reloadKey опрашивает
 * их заново (например, хот-спот включили после запуска); loading — пока идёт опрос.
 */
export function useNetworks(reloadKey: number): { lan: LanAddress[]; wifi: WifiInterface[]; loading: boolean } {
  const [lan, setLan] = useState<LanAddress[]>([]);
  const [wifi, setWifi] = useState<WifiInterface[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    setLoading(true);
    void Promise.all([fetchLanAddresses(), fetchWifiInterfaces()]).then(([l, w]) => {
      if (!alive) return;
      setLan(l);
      setWifi(w);
      timer = setTimeout(() => alive && setLoading(false), Math.max(0, MIN_SPIN_MS - (Date.now() - started)));
    });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [reloadKey]);

  return { lan, wifi, loading };
}
