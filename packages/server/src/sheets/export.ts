import { localDate, type CurrentSheets, type SheetTarget, type Storage } from '../storage';
import { parseServiceKey, parseSheetUrl, SheetsClient, SheetsError, type FetchFn, type SheetRef } from './google';
import { checkStructure, TEMPLATES } from './templates';

const CONFIG_KEY = 'sheets.serviceKey';
const URL_KEYS: Record<SheetTarget, string> = { tournament: 'sheets.tournamentUrl', rating: 'sheets.ratingUrl' };

/** Настройки выгрузки, как их видит пульт (без самого ключа). */
export interface SheetsConfigView {
  tournamentUrl: string;
  ratingUrl: string;
  /** E-mail сервисного аккаунта из загруженного ключа; null — ключ не загружен. */
  serviceEmail: string | null;
}

export interface SheetsConfigPatch {
  tournamentUrl?: string;
  ratingUrl?: string;
  /** Текст JSON-ключа; null — удалить ключ. */
  serviceKey?: string | null;
}

export interface ExportResult {
  /** Сколько игр выгружено. */
  games: number;
  /** Сколько строк (игроков) записано. */
  rows: number;
  /** Пропущено нерейтинговых игр (только для общей таблицы). */
  skipped: number;
  /** Название листа, куда записаны строки. */
  sheet: string;
}

/** Имена игроков из таблиц: каноническое написание для переименования перед рейтинговой игрой. */
export interface PlayerNames {
  /** Игроки рейтинга (имя и фамилия, как в таблице). */
  rating: string[];
  /** Зарегистрированные сегодня в таблице турнира, которых ещё нет в рейтинге (новички). */
  registered: string[];
  /** Почему не удалось прочитать регистрацию (таблица турнира не задана или не подходит). */
  warning: string | null;
}

/** Итог проверки одной таблицы: ok или причина, почему писать в неё нельзя. */
export interface CheckResult {
  ok: boolean;
  message: string;
}

/**
 * Выгрузка итогов в Google Таблицы по кнопке ведущего: в таблицу текущего турнира
 * (любые игры) и в общую таблицу рейтинга (только рейтинговые). Строки игры
 * в листе узнаются по game_id в первой колонке: повторная выгрузка заменяет их,
 * а не дублирует. Рейтинг в общей таблице считают формулы самого ведущего.
 * Писать можно только в таблицы эталонной структуры (templates.ts): перед каждой
 * выгрузкой структура проверяется заново.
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
      tournamentUrl: this.storage.getConfig(URL_KEYS.tournament) ?? '',
      ratingUrl: this.storage.getConfig(URL_KEYS.rating) ?? '',
      serviceEmail: this.key()?.client_email ?? null,
    };
  }

  /** Id таблиц по текущим ссылкам — чтобы показать, куда игры уже выгружены. */
  currentSheets(): CurrentSheets {
    const out: CurrentSheets = {};
    for (const t of ['tournament', 'rating'] as const) {
      const ref = parseSheetUrl(this.storage.getConfig(URL_KEYS[t]) ?? '');
      if (ref) out[t] = ref.spreadsheetId;
    }
    return out;
  }

  /** Сохранить настройки; при ошибке в ссылке или ключе ничего не меняется. */
  update(patch: SheetsConfigPatch): SheetsConfigView {
    for (const t of ['tournament', 'rating'] as const) {
      const url = patch[`${t}Url`]?.trim();
      if (url && !parseSheetUrl(url)) {
        throw new SheetsError(
          `Ссылка на ${t === 'tournament' ? 'таблицу турнира' : 'общую таблицу'} не похожа на ссылку Google Таблицы.`,
          400,
        );
      }
    }
    if (typeof patch.serviceKey === 'string' && !parseServiceKey(patch.serviceKey)) {
      throw new SheetsError('Это не JSON-ключ сервисного аккаунта Google (нет client_email или private_key).', 400);
    }
    for (const t of ['tournament', 'rating'] as const) {
      const url = patch[`${t}Url`];
      if (url !== undefined) this.storage.setConfig(URL_KEYS[t], url.trim() || null);
    }
    if (patch.serviceKey !== undefined) {
      this.storage.setConfig(CONFIG_KEY, patch.serviceKey);
      this.client = null;
    }
    return this.config();
  }

  /** Выгрузить игры в таблицу. Выгрузки идут по одной, чтобы не перемешать строки. */
  export(target: SheetTarget, gameIds: readonly string[]): Promise<ExportResult> {
    const run = this.queue.then(() => this.doExport(target, gameIds));
    this.queue = run.catch(() => {});
    return run;
  }

  /** Проверить структуру таблиц по сохранённым ссылкам (для окна настроек). */
  check(): Promise<Partial<Record<SheetTarget, CheckResult>>> {
    const run = this.queue.then(async () => {
      const out: Partial<Record<SheetTarget, CheckResult>> = {};
      for (const target of ['tournament', 'rating'] as const) {
        if (!this.storage.getConfig(URL_KEYS[target])) continue;
        try {
          const { client, ref } = this.prepare(target);
          await this.validated(client, ref, target);
          out[target] = { ok: true, message: `Таблица подходит: ${TEMPLATES[target].name}, лист «${TEMPLATES[target].dataSheet}».` };
        } catch (e) {
          if (!(e instanceof SheetsError)) throw e;
          out[target] = { ok: false, message: e.message };
        }
      }
      return out;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Имена игроков из таблиц: из рейтинга обязательно (иначе ошибка), регистрация дня —
   * если таблица турнира задана и подходит. Обе таблицы проверяются по эталону.
   */
  players(): Promise<PlayerNames> {
    const run = this.queue.then(async () => {
      const rating = await this.readPlayers('rating');
      let registered: string[] = [];
      let warning: string | null = null;
      if (this.storage.getConfig(URL_KEYS.tournament)) {
        try {
          const known = new Set(rating);
          registered = (await this.readPlayers('tournament')).filter((n) => !known.has(n));
        } catch (e) {
          if (!(e instanceof SheetsError)) throw e;
          warning = `Регистрация из таблицы турнира не прочитана: ${e.message}`;
        }
      }
      return { rating, registered, warning };
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async readPlayers(target: SheetTarget): Promise<string[]> {
    const { client, ref } = this.prepare(target);
    await this.validated(client, ref, target);
    const { sheet, column, title } = TEMPLATES[target].players;
    const [head, ...names] = await client.columnValues(ref.spreadsheetId, sheet, `${column}1:${column}`);
    if (head !== title) {
      throw new SheetsError(
        `На листе «${sheet}» в ${column}1 нет заголовка «${title}» — список игроков не найден.`,
        409,
      );
    }
    return [...new Set(names.map((n) => n.replace(/\s+/g, ' ')))].sort((a, b) => a.localeCompare(b, 'ru'));
  }

  private prepare(target: SheetTarget): { client: SheetsClient; ref: SheetRef } {
    const name = target === 'tournament' ? 'таблицу турнира' : 'общую таблицу';
    const ref = parseSheetUrl(this.storage.getConfig(URL_KEYS[target]) ?? '');
    if (!ref) throw new SheetsError(`Не указана ссылка на ${name} — откройте «Google Таблицы» на пульте.`, 400);
    const key = this.key();
    if (!key) throw new SheetsError('Не загружен ключ сервисного аккаунта — откройте «Google Таблицы» на пульте.', 400);
    this.client ??= new SheetsClient(key, this.fetchFn);
    return { client: this.client, ref };
  }

  /** Лист данных, если таблица совпадает с эталоном; иначе — отказ с причиной. */
  private async validated(client: SheetsClient, ref: SheetRef, target: SheetTarget) {
    const t = TEMPLATES[target];
    const sheets = await client.sheets(ref.spreadsheetId);
    const data = sheets.find((s) => s.title.trim() === t.dataSheet);
    const header = data ? await client.headerRow(ref.spreadsheetId, data.title) : null;
    const problem = checkStructure(
      target,
      sheets.map((s) => s.title),
      header,
    );
    if (problem || !data) throw new SheetsError(`${problem ?? 'Таблица не совпадает с эталоном.'} Запись отменена.`, 409);
    return data;
  }

  private key() {
    const text = this.storage.getConfig(CONFIG_KEY);
    return text ? parseServiceKey(text) : null;
  }

  private async doExport(target: SheetTarget, gameIds: readonly string[]): Promise<ExportResult> {
    const ids = target === 'rating' ? this.storage.ratedIds(gameIds) : [...gameIds];
    const skipped = gameIds.length - ids.length;
    if (ids.length === 0) {
      throw new SheetsError(
        gameIds.length === 1
          ? 'Игра не отмечена как рейтинговая — в общую таблицу выгружаются только рейтинговые.'
          : 'Среди выбранных нет рейтинговых игр — в общую таблицу выгружаются только они.',
        400,
      );
    }
    const { client, ref } = this.prepare(target);
    const rows = this.storage.exportRows(ids);
    const { sheetId, title } = await this.validated(client, ref, target);
    const column = await client.firstColumn(ref.spreadsheetId, title);
    const replace = new Set(ids);
    // Строка 1 — заголовок, её не трогаем, даже если в ней вдруг окажется game_id.
    const stale = column.flatMap((v, i) => (i > 0 && replace.has(v) ? [i] : []));
    await client.deleteRows(ref.spreadsheetId, sheetId, stale);
    if (rows.length > 0) {
      await client.append(
        ref.spreadsheetId,
        title,
        rows.map((r) => [r.gameId, localDate(r.finishedAt), r.title, r.players, r.place, r.name, r.score, r.plusScore]),
      );
    }
    this.storage.markExported(ids, target, ref.spreadsheetId);
    return { games: ids.length, rows: rows.length, skipped, sheet: title };
  }
}
