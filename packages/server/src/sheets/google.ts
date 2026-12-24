import { createSign } from 'node:crypto';

/**
 * Минимальный клиент Google Sheets API без сторонних библиотек: вход сервисным
 * аккаунтом (JWT, подписанный его ключом) и несколько вызовов REST API.
 */

export type FetchFn = typeof fetch;

/** Нужное из JSON-ключа сервисного аккаунта Google Cloud. */
export interface ServiceKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

/** Чем закончилась неудача — по этому окно настроек выбирает заголовок и подсказку. */
export type SheetsProblem = 'offline' | 'key' | 'api' | 'access' | 'notFound' | 'structure' | 'other';

/** Ошибка для ведущего: текст сразу показывается на пульте. */
export class SheetsError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    readonly problem: SheetsProblem = 'other',
  ) {
    super(message);
  }
}

/** Разобрать JSON-ключ; null — если это не ключ сервисного аккаунта. */
export function parseServiceKey(text: string): ServiceKey | null {
  try {
    const k = JSON.parse(text) as Partial<ServiceKey> & { type?: string };
    if (typeof k.client_email !== 'string' || typeof k.private_key !== 'string') return null;
    if (!k.private_key.includes('PRIVATE KEY')) return null;
    return { client_email: k.client_email, private_key: k.private_key, token_uri: k.token_uri };
  } catch {
    return null;
  }
}

export interface SheetRef {
  spreadsheetId: string;
}

/** Id таблицы из ссылки вида https://docs.google.com/spreadsheets/d/<id>/edit…; лист в ссылке не важен. */
export function parseSheetUrl(url: string): SheetRef | null {
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(url.trim());
  return m ? { spreadsheetId: m[1]! } : null;
}

export interface SheetMeta {
  title: string;
  sheets: { sheetId: number; title: string }[];
}

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/** Значение ячейки; дата — «ГГГГ-ММ-ДД». */
export type Cell = string | number | { date: string };

export class SheetsClient {
  private token: { value: string; expires: number } | null = null;

  constructor(
    private readonly key: ServiceKey,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  get email(): string {
    return this.key.client_email;
  }

  /** Токен доступа: подписанный ключом JWT меняется на токен на час. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > this.now() + 60_000) return this.token.value;
    const aud = this.key.token_uri ?? 'https://oauth2.googleapis.com/token';
    const iat = Math.floor(this.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
      JSON.stringify({ iss: this.key.client_email, scope: SCOPE, aud, iat, exp: iat + 3600 }),
    )}`;
    let signature: string;
    try {
      signature = createSign('RSA-SHA256').update(unsigned).sign(this.key.private_key, 'base64url');
    } catch {
      throw new SheetsError('Ключ сервисного аккаунта повреждён — загрузите JSON-ключ заново.', 400, 'key');
    }
    const res = await this.call(aud, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) {
      throw new SheetsError(
        `Google не принял ключ сервисного аккаунта (${body.error ?? res.status}). ` +
          'Проверьте, что ключ не удалён в Google Cloud, и что время на ноутбуке верное.',
        502,
        'key',
      );
    }
    this.token = { value: body.access_token, expires: this.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new SheetsError('Нет связи с Google. Проверьте, что ноутбук подключён к интернету.', 502, 'offline');
    }
  }

  /** Запрос к Sheets API; ошибки переводятся в понятные ведущему. */
  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.accessToken();
    const res = await this.call(`${API}/${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; status?: string } };
    if (res.ok) return body;
    const msg = body.error?.message ?? '';
    if (res.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(msg + (body.error?.status ?? ''))) {
      throw new SheetsError('В проекте Google Cloud не включён Google Sheets API — включите его и повторите.', 502, 'api');
    }
    if (res.status === 403) {
      throw new SheetsError(`Нет доступа к таблице. Откройте её для ${this.email} с правом редактора.`, 502, 'access');
    }
    if (res.status === 404) throw new SheetsError('Таблица не найдена — проверьте ссылку.', 502, 'notFound');
    throw new SheetsError(`Google ответил ошибкой ${res.status}${msg ? `: ${msg}` : ''}`);
  }

  /** Название таблицы и её листы (id и названия). */
  async meta(spreadsheetId: string): Promise<SheetMeta> {
    const meta = await this.api<{
      properties?: { title?: string };
      sheets?: { properties: { sheetId: number; title: string } }[];
    }>(`${spreadsheetId}?fields=properties.title,sheets.properties(sheetId,title)`);
    return { title: meta.properties?.title ?? '', sheets: (meta.sheets ?? []).map((s) => s.properties) };
  }

  /** Первая строка листа (заголовок) как текст ячеек. */
  async headerRow(spreadsheetId: string, title: string): Promise<string[]> {
    const r = await this.api<{ values?: unknown[][] }>(
      `${spreadsheetId}/values/${encodeURIComponent(`${quote(title)}!1:1`)}`,
    );
    return (r.values?.[0] ?? []).map((v) => String(v ?? ''));
  }

  /** Непустые значения одной колонки диапазона (например, «Бои!K2:K»). */
  async columnValues(spreadsheetId: string, title: string, range: string): Promise<string[]> {
    const r = await this.api<{ values?: unknown[][] }>(
      `${spreadsheetId}/values/${encodeURIComponent(`${quote(title)}!${range}`)}?majorDimension=COLUMNS`,
    );
    return (r.values?.[0] ?? []).map((v) => String(v ?? '').trim()).filter((v) => v !== '');
  }

  /** Значения диапазона по строкам, без форматирования (числа — числами). */
  async rows(spreadsheetId: string, title: string, range: string): Promise<unknown[][]> {
    const r = await this.api<{ values?: unknown[][] }>(
      `${spreadsheetId}/values/${encodeURIComponent(`${quote(title)}!${range}`)}?valueRenderOption=UNFORMATTED_VALUE`,
    );
    return r.values ?? [];
  }

  /** Значения первой колонки листа (по строкам, начиная с первой). */
  async firstColumn(spreadsheetId: string, title: string): Promise<string[]> {
    const r = await this.api<{ values?: string[][] }>(
      `${spreadsheetId}/values/${encodeURIComponent(`${quote(title)}!A:A`)}?majorDimension=COLUMNS`,
    );
    return r.values?.[0] ?? [];
  }

  /**
   * Заменить строки листа: удалить указанные (номера с нуля) и дописать новые после последней
   * заполненной — одним запросом, поэтому сбой связи не оставит лист без старых строк.
   * Именно appendCells, а не вставка строк: вставка под заголовком пустого листа сдвигает
   * формулы таблицы ('Импорт'!A2:H → A50:H), и рейтинг перестаёт видеть выгруженные игры.
   */
  async replaceRows(
    spreadsheetId: string,
    sheetId: number,
    stale: readonly number[],
    rows: readonly (readonly Cell[])[],
  ): Promise<void> {
    // Снизу вверх, чтобы номера ещё не удалённых строк не сдвигались; подряд идущие — одним диапазоном.
    const desc = [...new Set(stale)].sort((a, b) => b - a);
    const ranges: { start: number; end: number }[] = [];
    for (const r of desc) {
      const last = ranges.at(-1);
      if (last && last.start === r + 1) last.start = r;
      else ranges.push({ start: r, end: r + 1 });
    }
    const requests: object[] = ranges.map((g) => ({
      deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: g.start, endIndex: g.end } },
    }));
    if (rows.length > 0) {
      requests.push({
        appendCells: {
          sheetId,
          rows: rows.map((r) => ({ values: r.map(cellData) })),
          fields: 'userEnteredValue,userEnteredFormat.numberFormat',
        },
      });
    }
    if (requests.length === 0) return;
    await this.api(`${spreadsheetId}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests }) });
  }
}

/** Имя листа в нотации A1: в кавычках, кавычки внутри удваиваются. */
function quote(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** Ячейка для Sheets API: текст остаётся текстом (имя «=Вася» не станет формулой), дата — датой. */
function cellData(v: Cell): object {
  if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
  if (typeof v === 'string') return { userEnteredValue: { stringValue: v } };
  // Дата в таблицах — число дней от 30.12.1899.
  const serial = Date.parse(`${v.date}T00:00:00Z`) / 86_400_000 + 25_569;
  return {
    userEnteredValue: { numberValue: serial },
    userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } },
  };
}
