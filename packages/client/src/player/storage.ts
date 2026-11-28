const KEY = 'svoya.player';

export interface PlayerCreds {
  name: string;
  token?: string;
}

export function loadCreds(): PlayerCreds | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && 'name' in v && typeof v.name === 'string') {
      const token = 'token' in v && typeof v.token === 'string' ? v.token : undefined;
      return token ? { name: v.name, token } : { name: v.name };
    }
  } catch {
    // повреждённое хранилище — как будто пусто
  }
  return null;
}

export function saveCreds(creds: PlayerCreds | null): void {
  try {
    if (creds) localStorage.setItem(KEY, JSON.stringify(creds));
    else localStorage.removeItem(KEY);
  } catch {
    // приватный режим Safari и т. п. — живём без сохранения
  }
}
