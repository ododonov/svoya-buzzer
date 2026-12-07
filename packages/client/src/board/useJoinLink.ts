import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

export interface LanAddress {
  name: string;
  address: string;
}

/** Виртуальные адаптеры (WSL, Hyper-V, VirtualBox) телефонам недоступны — ставим их в конец. */
export const isVirtualAdapter = (a: LanAddress) =>
  /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback/i.test(a.name);

/** Адреса ноутбука в локальной сети, настоящие адаптеры первыми; при ошибке — пустой список. */
export function fetchLanAddresses(): Promise<LanAddress[]> {
  return fetch('/api/lan')
    .then((r) => r.json() as Promise<{ addresses: LanAddress[] }>)
    .then(({ addresses }) => [...addresses].sort((a, b) => Number(isVirtualAdapter(a)) - Number(isVirtualAdapter(b))))
    .catch(() => []);
}

/** Адреса ноутбука в локальной сети. */
export function useLanAddresses(): LanAddress[] {
  const [list, setList] = useState<LanAddress[]>([]);
  useEffect(() => {
    let alive = true;
    void fetchLanAddresses().then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

const isLocalHost = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

/**
 * Ссылка для игроков: выбранная на пульте; если табло открыто не на самом ноутбуке —
 * адрес, по которому открыто табло; иначе первый «настоящий» адаптер ноутбука.
 */
export function useJoinLink(preferred: string | null): string | null {
  const lan = useLanAddresses();
  if (preferred) return preferred;
  const { hostname, host, port } = window.location;
  if (!isLocalHost(hostname)) return `http://${host}/play`;
  const address = lan[0]?.address;
  return address ? `http://${address}${port ? `:${port}` : ''}/play` : null;
}

export function useQr(link: string | null, width = 480): string | null {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!link) {
      setQr(null);
      return;
    }
    QRCode.toDataURL(link, { margin: 1, width, errorCorrectionLevel: 'M' })
      .then(setQr)
      .catch(() => setQr(null));
  }, [link, width]);
  return qr;
}
