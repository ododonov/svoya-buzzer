import { localDate, type Storage } from '../storage';
import {
  parseServiceKey,
  parseSheetUrl,
  SheetsClient,
  SheetsError,
  type FetchFn,
  type SheetMeta,
  type SheetRef,
  type SheetsProblem,
} from './google';
import { checkStructure, RATING_TEMPLATE } from './templates';

const KEY_CONFIG = 'sheets.serviceKey';
const URL_CONFIG = 'sheets.ratingUrl';

/** Метка файла настроек: так он отличается от ключа Google и любого другого JSON. */
export const SETTINGS_FILE_TYPE = 'svoya-buzzer-settings';

/** Файл настроек, который администратор передаёт ведущему: ссылка на рейтинг и ключ. */
export interface SettingsFile {
  type: typeof SETTINGS_FILE_TYPE;
  version: 1;
  ratingUrl: string;
  /** JSON-ключ сервисного аккаунта как есть. */
  serviceKey: unknown;
}

/** Настройки выгрузки, как их видит пульт (без самого ключа). */
export interface SheetsConfigView {
  ratingUrl: string;
  /** E-mail сервисного аккаунта из загруженного ключа; null — ключ не загружен. */
  serviceEmail: string | null;
}

export interface SheetsConfigPatch {
  ratingUrl?: string;
  /** Текст JSON-ключа; null — удалить ключ. */
  serviceKey?: string | null;
}

export interface ExportResult {
  /** Сколько игр выгружено. */
  games: number;
  /** Сколько строк (игроков) записано. */
  rows: number;
  /** Пропущено нерейтинговых игр. */
  skipped: number;
  /** Название листа, куда записаны строки. */
  sheet: string;
}

/** Имена игроков рейтинга (имя и фамилия, как в таблице) — для сверки имён — и их текущий Эло. */
export interface PlayerNames {
  rating: string[];
  /** Эло по имени из листа «Рейтинг Эло»; null — лист не прочитан (тогда жеребьёвка по Эло недоступна). */
  elo: Record<string, number> | null;
  /** Почему Эло не прочитан. */
  eloError?: string;
}

/** Итог проверки таблицы: ok или причина, почему писать в неё нельзя. */
export interface CheckResult {
  ok: boolean;
  message: string;
  /** Название таблицы в Google; null — прочитать не удалось. */
  title: string | null;
  /** Вид неудачи; null — всё в порядке. */
  problem: SheetsProblem | null;
}

/**
 * Выгрузка итогов рейтинговых игр в общую таблицу рейтинга Google по кнопке ведущего.
 * Строки игры в листе узнаются по game_id в первой колонке: повторная выгрузка заменяет их,
 * а не дублирует. Рейтинг Эло считают формулы самой таблицы. Писать можно только в таблицу
 * эталонной структуры (templates.ts): перед каждой выгрузкой структура проверяется заново.
 */
export class SheetsExporter {
  private client: SheetsClient | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: Storage,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  config(): SheetsConfigView {
    return {
      ratingUrl: this.storage.getConfig(URL_CONFIG) ?? '',
      serviceEmail: this.key()?.client_email ?? null,
    };
  }

  /** Id таблицы рейтинга по текущей ссылке — чтобы показать, какие игры в неё уже выгружены. */
  ratingSheetId(): string | null {
    return parseSheetUrl(this.storage.getConfig(URL_CONFIG) ?? '')?.spreadsheetId ?? null;
  }

  /** Сохранить настройки; при ошибке в ссылке или ключе ничего не меняется. */
  update(patch: SheetsConfigPatch): SheetsConfigView {
    const url = patch.ratingUrl?.trim();
    if (url && !parseSheetUrl(url)) throw new SheetsError('Ссылка на таблицу рейтинга не похожа на ссылку Google Таблицы.', 400);
    if (typeof patch.serviceKey === 'string' && !parseServiceKey(patch.serviceKey)) {
      throw new SheetsError('Это не JSON-ключ сервисного аккаунта Google (нет client_email или private_key).', 400);
    }
    if (patch.ratingUrl !== undefined) this.storage.setConfig(URL_CONFIG, url || null);
    if (patch.serviceKey !== undefined) {
      this.storage.setConfig(KEY_CONFIG, patch.serviceKey);
      this.client = null;
    }
    return this.config();
  }

  /** Файл настроек для другого ведущего: ссылка на рейтинг и ключ. Без ключа и ссылки отдавать нечего. */
  settingsFile(): SettingsFile {
    const text = this.storage.getConfig(KEY_CONFIG);
    const ratingUrl = this.storage.getConfig(URL_CONFIG) ?? '';
    if (!text || !ratingUrl) {
      throw new SheetsError('Сначала укажите ссылку на таблицу рейтинга и загрузите ключ сервисного аккаунта.', 400);
    }
    return { type: SETTINGS_FILE_TYPE, version: 1, ratingUrl, serviceKey: JSON.parse(text) as unknown };
  }

  /** Выгрузить игры в таблицу рейтинга. Выгрузки идут по одной, чтобы не перемешать строки. */
  export(gameIds: readonly string[]): Promise<ExportResult> {
    return this.enqueue(() => this.doExport(gameIds));
  }

  /** Проверить связь и структуру таблицы (для окна настроек); null — нет ссылки или ключа. Ничего не пишет. */
  check(): Promise<CheckResult | null> {
    return this.enqueue(async () => {
      if (!this.storage.getConfig(URL_CONFIG) || !this.key()) return null;
      let title: string | null = null;
      try {
        const { client, ref } = this.prepare();
        const meta = await client.meta(ref.spreadsheetId);
        title = meta.title || null;
        await this.validated(client, ref, meta);
        return {
          ok: true,
          message: `Таблица подходит: ${RATING_TEMPLATE.name}, лист «${RATING_TEMPLATE.dataSheet}».`,
          title,
          problem: null,
        };
      } catch (e) {
        if (!(e instanceof SheetsError)) throw e;
        // Проверка ничего не записывала — отменять нечего.
        return { ok: false, message: e.message.replace(/ Запись отменена\.$/, ''), title, problem: e.problem };
      }
    });
  }

  /** Имена игроков из таблицы рейтинга; таблица проверяется по эталону. */
  players(): Promise<PlayerNames> {
    return this.enqueue(async () => {
      const { client, ref } = this.prepare();
      await this.validated(client, ref);
      const { sheet, column, title } = RATING_TEMPLATE.players;
      const [head, ...names] = await client.columnValues(ref.spreadsheetId, sheet, `${column}1:${column}`);
      if (head !== title) {
        throw new SheetsError(`На листе «${sheet}» в ${column}1 нет заголовка «${title}» — список игроков не найден.`, 409);
      }
      const rating = [...new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean))];
      let elo: Record<string, number> | null = null;
      let eloError: string | undefined;
      try {
        elo = await this.readElo(client, ref);
      } catch (e) {
        if (!(e instanceof SheetsError)) throw e;
        eloError = e.message;
      }
      return { rating: rating.sort((a, b) => a.localeCompare(b, 'ru')), elo, ...(eloError && { eloError }) };
    });
  }

  /** Текущий Эло из листа «Рейтинг Эло»: заголовки колонок проверяются, пустые и нечисловые строки пропускаются. */
  private async readElo(client: SheetsClient, ref: SheetRef): Promise<Record<string, number>> {
    const { sheet, headerRow, name, elo } = RATING_TEMPLATE.elo;
    const [head, ...rows] = await client.rows(ref.spreadsheetId, sheet, `${name[0]}${headerRow}:${elo[0]}`);
    if (String(head?.[0] ?? '').trim() !== name[1] || String(head?.[1] ?? '').trim() !== elo[1]) {
      throw new SheetsError(
        `На листе «${sheet}» в строке ${headerRow} нет заголовков «${name[1]}» и «${elo[1]}» (колонки ${name[0]}–${elo[0]}).`,
        409,
      );
    }
    const out: Record<string, number> = {};
    for (const [n, v] of rows) {
      const player = String(n ?? '').replace(/\s+/g, ' ').trim();
      const value = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'));
      if (player && Number.isFinite(value) && String(v ?? '').trim() !== '') out[player] = value;
    }
    return out;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private prepare(): { client: SheetsClient; ref: SheetRef } {
    const ref = parseSheetUrl(this.storage.getConfig(URL_CONFIG) ?? '');
    if (!ref) throw new SheetsError('Не указана ссылка на таблицу рейтинга — откройте «Google Таблицы» на пульте.', 400);
    const key = this.key();
    if (!key) throw new SheetsError('Не загружен ключ сервисного аккаунта — откройте «Google Таблицы» на пульте.', 400);
    this.client ??= new SheetsClient(key, this.fetchFn);
    return { client: this.client, ref };
  }

  /** Лист данных, если таблица совпадает с эталоном; иначе — отказ с причиной. */
  private async validated(client: SheetsClient, ref: SheetRef, meta?: SheetMeta) {
    const { sheets } = meta ?? (await client.meta(ref.spreadsheetId));
    const data = sheets.find((s) => s.title.trim() === RATING_TEMPLATE.dataSheet);
    const header = data ? await client.headerRow(ref.spreadsheetId, data.title) : null;
    const problem = checkStructure(
      sheets.map((s) => s.title),
      header,
    );
    if (problem || !data) {
      throw new SheetsError(`${problem ?? 'Таблица не совпадает с эталоном.'} Запись отменена.`, 409, 'structure');
    }
    return data;
  }

  private key() {
    const text = this.storage.getConfig(KEY_CONFIG);
    return text ? parseServiceKey(text) : null;
  }

  private async doExport(gameIds: readonly string[]): Promise<ExportResult> {
    const ids = this.storage.ratedIds(gameIds);
    const skipped = gameIds.length - ids.length;
    if (ids.length === 0) {
      throw new SheetsError(
        gameIds.length === 1
          ? 'Игра не отмечена как рейтинговая — в таблицу рейтинга выгружаются только рейтинговые.'
          : 'Среди выбранных нет рейтинговых игр — в таблицу рейтинга выгружаются только они.',
        400,
      );
    }
    const { client, ref } = this.prepare();
    const rows = this.storage.exportRows(ids);
    const { sheetId, title } = await this.validated(client, ref);
    const column = await client.firstColumn(ref.spreadsheetId, title);
    const replace = new Set(ids);
    // Строка 1 — заголовок, её не трогаем, даже если в ней вдруг окажется game_id.
    const stale = column.flatMap((v, i) => (i > 0 && replace.has(v) ? [i] : []));
    await client.replaceRows(
      ref.spreadsheetId,
      sheetId,
      stale,
      rows.map((r) => [
        r.gameId,
        { date: localDate(r.finishedAt) },
        r.title,
        r.players,
        r.place,
        r.name,
        r.score,
        r.plusScore,
      ]),
    );
    this.storage.markExported(ids, ref.spreadsheetId);
    return { games: ids.length, rows: rows.length, skipped, sheet: title };
  }
}
