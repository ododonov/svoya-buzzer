import { networkInterfaces } from 'node:os';

export interface LanAddress {
  name: string;
  address: string;
}

/** IPv4-адреса в локальной сети для QR-кода (N7). Петля и link-local исключены. */
export function lanAddresses(): LanAddress[] {
  const result: LanAddress[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      result.push({ name, address: info.address });
    }
  }
  return result;
}

/** Запрос пришёл с этого же компьютера. */
export function isLoopback(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}
