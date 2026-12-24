import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Storage } from '../storage';
import { SheetsExporter } from './export';
import { parseServiceKey, parseSheetUrl, type FetchFn } from './google';
import { checkStructure, RATING_TEMPLATE } from './templates';

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=42`;
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = JSON.stringify({
  type: 'service_account',
  client_email: 'buzzer@proj.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';

const HEADER = [...RATING_TEMPLATE.header];
const RATING_SHEETS = RATING_TEMPLATE.sheets;
/** Листы прежней таблицы игрового дня — по ним узнаётся перепутанная ссылка. */
const DAY_SHEETS = ['День', 'Регистрация', 'Жеребьёвка', 'Ручной ввод', 'Экспорт приложения', 'Итоги дня'];

/** Запрос внутри batchUpdate. */
interface Request {
  deleteDimension?: { range: object };
  appendCells?: {
    sheetId: number;
    rows: { values: { userEnteredValue: Record<string, unknown>; userEnteredFormat?: object }[] }[];
  };
}

/** Заглушка Google: таблица рейтинга, лист данных «Импорт» (id 2). */
class FakeGoogle {
  titles: readonly string[] = RATING_SHEETS;
  header: string[] = HEADER;
  /** Колонка A листа данных начиная со строки 2 (строка 1 — заголовок). */
  column: string[] = [];
  /** Список игроков «Бои»!K с заголовком. */
  ratingPlayers = ['Игроки', 'Иван Балашов', 'Наргиз Хусаинова', ' Иван  Балашов '];
  /** «Рейтинг Эло»!C3:D — заголовок и строки (числа без форматирования). */
  eloRows: unknown[][] = [['Игрок', 'Эло'], ['Иван Балашов', 1080], ['Наргиз Хусаинова', '1012'], ['', ''], ['Без Эло', '']];
  calls: { method: string; url: string; body: unknown }[] = [];
  status = 200;
  offline = false;

  fetch: FetchFn = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' && url.includes('sheets.googleapis') ? JSON.parse(init.body) : init?.body;
    this.calls.push({ method: init?.method ?? 'GET', url, body });
    const res = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
    if (this.offline) throw new TypeError('fetch failed');
    if (url.includes('oauth2')) return res(200, { access_token: 'tok', expires_in: 3600 });
    if (this.status !== 200) return res(this.status, { error: { message: 'denied' } });
    if (url.includes('?fields=properties.title'))
      return res(200, { properties: { title: 'Рейтинг клуба' }, sheets: this.titles.map((title, i) => ({ properties: { sheetId: i, title } })) });
    if (decodeURIComponent(url).includes('!1:1')) return res(200, this.header.length ? { values: [this.header] } : {});
    if (decodeURIComponent(url).includes("'Бои'!K1:K")) return res(200, { values: [this.ratingPlayers] });
    if (decodeURIComponent(url).includes("'Рейтинг Эло'!C3:D")) return res(200, { values: this.eloRows });
    if (url.includes('majorDimension=COLUMNS')) return res(200, { values: [[this.header[0] ?? '', ...this.column]] });
    return res(200, {});
  };

  of(method: string, part: string) {
    return this.calls.filter((c) => c.method === method && c.url.includes(part));
  }
}

let storage: Storage;
let google: FakeGoogle;
let exporter: SheetsExporter;

function finishGame(id: string, title: string, rated: boolean, at: number) {
  storage.finish(
    { id, title, settings: { rated } },
    [
      { playerId: 'a', name: 'Аня', score: 300, place: 1 },
      { playerId: 'b', name: '=Борис', score: -100, place: 2 },
    ],
    [],
    at,
  );
}

beforeEach(() => {
  storage = new Storage(':memory:');
  google = new FakeGoogle();
  exporter = new SheetsExporter(storage, google.fetch);
  finishGame(G1, 'Бой 1', true, new Date(1970, 0, 1, 12).getTime());
  finishGame(G2, 'Бой 2', false, new Date(1970, 0, 1, 13).getTime());
});
afterEach(() => storage.close());

describe('ссылки и ключ', () => {
  it('из ссылки берутся id таблицы и лист', () => {
    expect(parseSheetUrl(URL)).toEqual({ spreadsheetId: SHEET_ID });
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?usp=sharing`)).toEqual({
      spreadsheetId: SHEET_ID,
    });
    expect(parseSheetUrl('https://example.com')).toBeNull();
  });

  it('ключ сервисного аккаунта проверяется', () => {
    expect(parseServiceKey(KEY)?.client_email).toBe('buzzer@proj.iam.gserviceaccount.com');
    expect(parseServiceKey('{"client_email":"x"}')).toBeNull();
    expect(parseServiceKey('не json')).toBeNull();
  });

  it('настройки сохраняются, неверная ссылка отклоняется', () => {
    expect(exporter.update({ ratingUrl: URL, serviceKey: KEY })).toEqual({
      ratingUrl: URL,
      serviceEmail: 'buzzer@proj.iam.gserviceaccount.com',
    });
    expect(() => exporter.update({ ratingUrl: 'https://example.com' })).toThrow(/не похожа/);
    expect(exporter.update({ serviceKey: null }).serviceEmail).toBeNull();
  });

  it('файл настроек: ссылка на рейтинг и ключ; без них не выдаётся', () => {
    expect(() => exporter.settingsFile()).toThrow(/Сначала укажите/);
    exporter.update({ ratingUrl: URL, serviceKey: KEY });
    const file = exporter.settingsFile();
    expect(file).toMatchObject({ type: 'svoya-buzzer-settings', version: 1, ratingUrl: URL });
    expect(parseServiceKey(JSON.stringify(file.serviceKey))?.client_email).toBe('buzzer@proj.iam.gserviceaccount.com');
  });
});

describe('выгрузка', () => {
  beforeEach(() => exporter.update({ ratingUrl: URL, serviceKey: KEY }));

  it('дописывает строки игры на лист данных эталонной таблицы', async () => {
    const r = await exporter.export([G1]);
    expect(r).toEqual({ games: 1, rows: 2, skipped: 0, sheet: 'Импорт' });
    const { requests } = google.of('POST', ':batchUpdate')[0]!.body as { requests: Request[] };
    expect(requests).toHaveLength(1);
    const { sheetId, rows } = requests[0]!.appendCells!;
    expect(sheetId).toBe(2);
    expect(rows.map((x) => x.values.map((c) => Object.values(c.userEnteredValue)[0]))).toEqual([
      [G1, 25_569, 'Бой 1', 2, 1, 'Аня', 300, 300],
      [G1, 25_569, 'Бой 1', 2, 2, '=Борис', -100, -100],
    ]);
    // Дата — датой, а имя, похожее на формулу, — текстом.
    expect(rows[1]!.values[1]!.userEnteredFormat).toEqual({ numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } });
    expect(rows[1]!.values[5]!.userEnteredValue).toEqual({ stringValue: '=Борис' });
    expect(storage.listFinished(10, 0, exporter.ratingSheetId()).find((g) => g.id === G1)?.exported).toBe(true);
    expect(storage.listFinished(10, 0, null).find((g) => g.id === G1)?.exported).toBe(false);
  });

  it('строки не вставляются: вставка на пустом листе сдвигает формулы таблицы', async () => {
    await exporter.export([G1]);
    expect(JSON.stringify(google.calls)).not.toMatch(/INSERT_ROWS|insertDimension|insertRange/);
  });

  it('повторная выгрузка заменяет строки игры, а не дублирует', async () => {
    google.column = [G2, G1, G1, G2, G1];
    await exporter.export([G1]);
    // Удаление и дозапись — одним запросом.
    expect(google.of('POST', ':batchUpdate')).toHaveLength(1);
    const { requests } = google.of('POST', ':batchUpdate')[0]!.body as { requests: Request[] };
    expect(requests.slice(0, 2).map((r) => r.deleteDimension!.range)).toEqual([
      { sheetId: 2, dimension: 'ROWS', startIndex: 5, endIndex: 6 },
      { sheetId: 2, dimension: 'ROWS', startIndex: 2, endIndex: 4 },
    ]);
    expect(requests[2]!.appendCells!.rows).toHaveLength(2);
    expect(requests).toHaveLength(3);
  });

  it('в общую таблицу уходят только рейтинговые игры', async () => {
    const r = await exporter.export([G1, G2]);
    expect(r).toMatchObject({ games: 1, rows: 2, skipped: 1 });
    await expect(exporter.export([G2])).rejects.toThrow(/не отмечена как рейтинговая/);
  });

  it('нет доступа к таблице — подсказка, кому открыть доступ', async () => {
    google.status = 403;
    await expect(exporter.export([G1])).rejects.toThrow(/buzzer@proj\.iam\.gserviceaccount\.com/);
  });

  it('без ссылки или ключа выгрузка не начинается', async () => {
    exporter.update({ ratingUrl: '' });
    await expect(exporter.export([G1])).rejects.toThrow(/Не указана ссылка/);
    exporter.update({ ratingUrl: URL, serviceKey: null });
    await expect(exporter.export([G1])).rejects.toThrow(/Не загружен ключ/);
    expect(google.calls).toHaveLength(0);
  });
});

describe('структура таблиц', () => {
  beforeEach(() => exporter.update({ ratingUrl: URL, serviceKey: KEY }));

  const writes = () => google.calls.filter((c) => c.method !== 'GET' && !c.url.includes('oauth2'));

  it('нет эталонного листа — запись отменяется', async () => {
    google.titles = RATING_SHEETS.filter((t) => t !== 'История');
    await expect(exporter.export([G1])).rejects.toThrow(/нет листа «История».*Запись отменена/);
    expect(writes()).toHaveLength(0);
  });

  it('заголовок листа данных не совпадает — запись отменяется', async () => {
    google.header = [...HEADER.slice(0, 7), 'очки'];
    await expect(exporter.export([G1])).rejects.toThrow(/первая строка не совпадает/);
    google.header = [];
    await expect(exporter.export([G1])).rejects.toThrow(/в таблице: пусто/);
    google.header = [...HEADER, 'лишняя'];
    await expect(exporter.export([G1])).rejects.toThrow(/не совпадает/);
    expect(writes()).toHaveLength(0);
  });

  it('ссылка на прежнюю таблицу игрового дня распознаётся', () => {
    expect(checkStructure(DAY_SHEETS, HEADER)).toMatch(/таблица игрового дня, а нужна таблица рейтинга/);
  });

  it('лишние листы и пустые ячейки после заголовка допускаются', () => {
    expect(checkStructure([...RATING_SHEETS, 'Мои заметки'], [...HEADER, '', ''])).toBeNull();
  });

  it('проверка из окна настроек сообщает результат', async () => {
    expect(await exporter.check()).toMatchObject({ ok: true, title: 'Рейтинг клуба', problem: null });
    expect(writes()).toHaveLength(0);
    google.titles = DAY_SHEETS;
    expect(await exporter.check()).toMatchObject({
      ok: false,
      title: 'Рейтинг клуба',
      problem: 'structure',
      message: expect.stringMatching(/таблица игрового дня, а нужна таблица рейтинга/),
    });
  });

  it('проверка не пишет об отмене записи: записи и не было', async () => {
    google.titles = RATING_SHEETS.filter((t) => t !== 'История');
    expect((await exporter.check())?.message).toMatch(/нет листа «История»\.$/);
  });

  it('проверка различает причины: нет доступа, не найдена, нет интернета', async () => {
    google.status = 403;
    expect(await exporter.check()).toMatchObject({ ok: false, problem: 'access', title: null });
    google.status = 404;
    expect(await exporter.check()).toMatchObject({ ok: false, problem: 'notFound' });
    google.offline = true;
    expect(await exporter.check()).toMatchObject({ ok: false, problem: 'offline' });
    // Сбой связи не портит настройки: интернет вернулся — всё снова работает.
    google.offline = false;
    google.status = 200;
    expect(await exporter.check()).toMatchObject({ ok: true });
  });

  it('без ссылки или без ключа проверять нечего', async () => {
    exporter.update({ serviceKey: null });
    expect(await exporter.check()).toBeNull();
    exporter.update({ serviceKey: KEY, ratingUrl: '' });
    expect(await exporter.check()).toBeNull();
    expect(google.calls).toHaveLength(0);
  });
});

describe('имена игроков из таблицы рейтинга', () => {
  beforeEach(() => exporter.update({ ratingUrl: URL, serviceKey: KEY }));

  it('без повторов и лишних пробелов, по алфавиту', async () => {
    expect(await exporter.players()).toEqual({
      rating: ['Иван Балашов', 'Наргиз Хусаинова'],
      elo: { 'Иван Балашов': 1080, 'Наргиз Хусаинова': 1012 },
    });
  });

  it('лист Эло не того вида — имена есть, Эло нет, с причиной', async () => {
    google.eloRows = [['Место', '±']];
    const r = await exporter.players();
    expect(r.rating).toHaveLength(2);
    expect(r.elo).toBeNull();
    expect(r.eloError).toMatch(/нет заголовков «Игрок» и «Эло»/);
  });

  it('без списка игроков — ошибка', async () => {
    google.ratingPlayers = [];
    await expect(exporter.players()).rejects.toThrow(/список игроков не найден/);
  });
});

describe('рейтинговая отметка', () => {
  it('меняется у завершённой игры', () => {
    expect(storage.ratedIds([G1, G2])).toEqual([G1]);
    expect(storage.setRated([G2], true)).toBe(1);
    expect(storage.ratedIds([G1, G2])).toEqual([G1, G2]);
    expect(storage.listFinished().map((g) => g.rated)).toEqual([true, true]);
  });
});
