import { execFile } from 'node:child_process';

export interface WifiInterface {
  /** Имя адаптера, как в os.networkInterfaces() и в списке сетей на пульте. */
  name: string;
  /** Имя Wi-Fi сети, к которой подключён адаптер; null — не подключён. */
  ssid: string | null;
}

/**
 * Разбор `netsh wlan show interfaces`. Подписи полей зависят от языка Windows
 * («Name»/«Имя»), поэтому блок адаптера начинается с той же подписи, что и первый.
 * Поле SSID везде называется SSID (не путать с BSSID / AP BSSID).
 */
export function parseNetshInterfaces(output: string): WifiInterface[] {
  const result: WifiInterface[] = [];
  let nameKey: string | null = null;
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*([^:]+?)\s+:\s?(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.trim();
    const value = m[2]!.trim();
    nameKey ??= key;
    if (key === nameKey) result.push({ name: value, ssid: null });
    else if (key === 'SSID' && result.length > 0) result[result.length - 1]!.ssid = value || null;
  }
  return result;
}

/** Вывод netsh приходит в кодировке консоли: UTF-8 или (русская Windows) CP866. */
function decode(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('�')) return utf8;
  try {
    return new TextDecoder('ibm866').decode(buf);
  } catch {
    return utf8;
  }
}

/** Имена Wi-Fi сетей адаптеров ноутбука. Только Windows; на других системах — пусто. */
export function wifiInterfaces(): Promise<WifiInterface[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      'netsh',
      ['wlan', 'show', 'interfaces'],
      { encoding: 'buffer', timeout: 3000, windowsHide: true },
      (err, stdout) => resolve(err ? [] : parseNetshInterfaces(decode(stdout))),
    );
  });
}
