import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Storage } from '../storage';
import { SheetsExporter } from './export';
import { parseServiceKey, parseSheetUrl, type FetchFn } from './google';
import { checkStructure, TEMPLATES } from './templates';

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

const HEADER = [...TEMPLATES.tournament.header];
const DAY_SHEETS = TEMPLATES.tournament.sheets;

/** Заглушка Google: таблица игрового дня, лист данных «Экспорт приложения» (id 4). */
class FakeGoogle {
  titles: readonly string[] = DAY_SHEETS;
  header: string[] = HEADER;
  /** Колонка A листа данных начиная со строки 2 (строка 1 — заголовок). */
  column: string[] = [];
  /** Списки игроков: «Бои»!K (рейтинг) и «Регистрация»!A (день), с заголовком. */
  ratingPlayers = ['Игроки', 'Иван Балашов', 'Наргиз Хусаинова'];
  dayPlayers = ['Игрок', 'Наргиз Хусаинова', 'Новый Игрок'];
  calls: { method: string; url: string; body: unknown }[] = [];
  status = 200;

  fetch: FetchFn = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' && url.includes('sheets.googleapis') ? JSON.parse(init.body) : init?.body;
    this.calls.push({ method: init?.method ?? 'GET', url, body });
    const res = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
    if (url.includes('oauth2')) return res(200, { access_token: 'tok', expires_in: 3600 });
    if (this.status !== 200) return res(this.status, { error: { message: 'denied' } });
    if (url.includes('?fields=sheets'))
      return res(200, { sheets: this.titles.map((title, i) => ({ properties: { sheetId: i, title } })) });
    if (decodeURIComponent(url).includes('!1:1')) return res(200, this.header.length ? { values: [this.header] } : {});
    if (decodeURIComponent(url).includes("'Бои'!K1:K")) return res(200, { values: [this.ratingPlayers] });
    if (decodeURIComponent(url).includes("'Регистрация'!A1:A")) return res(200, { values: [this.dayPlayers] });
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
  finishGame(G1, 'Бой 1', true, 1000);
  finishGame(G2, 'Бой 2', false, 2000);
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
    expect(exporter.update({ tournamentUrl: URL, serviceKey: KEY })).toEqual({
      tournamentUrl: URL,
      ratingUrl: '',
      serviceEmail: 'buzzer@proj.iam.gserviceaccount.com',
    });
    expect(() => exporter.update({ ratingUrl: 'https://example.com' })).toThrow(/не похожа/);
    expect(exporter.update({ serviceKey: null }).serviceEmail).toBeNull();
  });
});

describe('выгрузка', () => {
  beforeEach(() => exporter.update({ tournamentUrl: URL, ratingUrl: URL, serviceKey: KEY }));

  it('дописывает строки игры на лист данных эталонной таблицы', async () => {
    const r = await exporter.export('tournament', [G1]);
    expect(r).toEqual({ games: 1, rows: 2, skipped: 0, sheet: 'Экспорт приложения' });
    const appended = google.of('POST', ':append')[0]!;
    expect(decodeURIComponent(appended.url)).toContain("'Экспорт приложения'!A1");
    expect(appended.body).toEqual({
      values: [
        [G1, expect.stringMatching(/^\d{4}-\d\d-\d\d$/), 'Бой 1', 2, 1, 'Аня', 300, 300],
        [G1, expect.any(String), 'Бой 1', 2, 2, "'=Борис", -100, -100],
      ],
    });
    expect(storage.listFinished(10, 0, exporter.currentSheets()).find((g) => g.id === G1)?.exported).toEqual({
      tournament: true,
      rating: false,
    });
  });

  it('повторная выгрузка заменяет строки игры, а не дублирует', async () => {
    google.column = [G2, G1, G1, G2, G1];
    await exporter.export('tournament', [G1]);
    const del = google.of('POST', ':batchUpdate')[0]!.body as { requests: { deleteDimension: { range: object } }[] };
    expect(del.requests.map((r) => r.deleteDimension.range)).toEqual([
      { sheetId: 4, dimension: 'ROWS', startIndex: 5, endIndex: 6 },
      { sheetId: 4, dimension: 'ROWS', startIndex: 2, endIndex: 4 },
    ]);
  });

  it('в общую таблицу уходят только рейтинговые игры', async () => {
    google.titles = TEMPLATES.rating.sheets;
    const r = await exporter.export('rating', [G1, G2]);
    expect(r).toMatchObject({ games: 1, rows: 2, skipped: 1 });
    await expect(exporter.export('rating', [G2])).rejects.toThrow(/не отмечена как рейтинговая/);
  });

  it('нет доступа к таблице — подсказка, кому открыть доступ', async () => {
    google.status = 403;
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/buzzer@proj\.iam\.gserviceaccount\.com/);
  });

  it('без ссылки или ключа выгрузка не начинается', async () => {
    exporter.update({ tournamentUrl: '' });
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/Не указана ссылка/);
    exporter.update({ tournamentUrl: URL, serviceKey: null });
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/Не загружен ключ/);
    expect(google.calls).toHaveLength(0);
  });
});

describe('структура таблиц', () => {
  beforeEach(() => exporter.update({ tournamentUrl: URL, ratingUrl: URL, serviceKey: KEY }));

  const writes = () => google.calls.filter((c) => c.method !== 'GET' && !c.url.includes('oauth2'));

  it('нет эталонного листа — запись отменяется', async () => {
    google.titles = DAY_SHEETS.filter((t) => t !== 'Итоги дня');
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/нет листа «Итоги дня».*Запись отменена/);
    expect(writes()).toHaveLength(0);
  });

  it('заголовок листа данных не совпадает — запись отменяется', async () => {
    google.header = [...HEADER.slice(0, 7), 'очки'];
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/первая строка не совпадает/);
    google.header = [];
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/в таблице: пусто/);
    google.header = [...HEADER, 'лишняя'];
    await expect(exporter.export('tournament', [G1])).rejects.toThrow(/не совпадает/);
    expect(writes()).toHaveLength(0);
  });

  it('перепутанные ссылки распознаются', () => {
    expect(checkStructure('tournament', TEMPLATES.rating.sheets, HEADER)).toMatch(/таблица рейтинга, а нужна таблица игрового дня/);
    expect(checkStructure('rating', DAY_SHEETS, HEADER)).toMatch(/таблица игрового дня, а нужна таблица рейтинга/);
  });

  it('лишние листы и пустые ячейки после заголовка допускаются', () => {
    expect(checkStructure('rating', [...TEMPLATES.rating.sheets, 'Мои заметки'], [...HEADER, '', ''])).toBeNull();
  });

  it('проверка из окна настроек сообщает по каждой таблице', async () => {
    const r = await exporter.check();
    expect(r.tournament).toMatchObject({ ok: true });
    expect(r.rating).toMatchObject({ ok: false, message: expect.stringMatching(/таблица игрового дня, а нужна таблица рейтинга/) });
  });
});

describe('имена игроков из таблиц', () => {
  // Одна заглушка отвечает за обе таблицы: состав листов выбирается по запрошенной таблице.
  const RATING_ID = '1RatingRatingRatingRatingRating0001';
  const RATING_URL = `https://docs.google.com/spreadsheets/d/${RATING_ID}/edit`;
  beforeEach(() => {
    exporter.update({ tournamentUrl: URL, ratingUrl: RATING_URL, serviceKey: KEY });
    const base = google.fetch;
    google.fetch = async (input, init) => {
      google.titles = String(input).includes(RATING_ID) ? TEMPLATES.rating.sheets : DAY_SHEETS;
      return base(input, init);
    };
    exporter = new SheetsExporter(storage, google.fetch);
  });

  it('рейтинг и новички из регистрации дня', async () => {
    expect(await exporter.players()).toEqual({
      rating: ['Иван Балашов', 'Наргиз Хусаинова'],
      registered: ['Новый Игрок'],
      warning: null,
    });
  });

  it('таблица турнира не подходит — рейтинг всё равно читается', async () => {
    google.dayPlayers = ['Имя', 'Кто-то'];
    const r = await exporter.players();
    expect(r.rating).toHaveLength(2);
    expect(r.registered).toEqual([]);
    expect(r.warning).toMatch(/нет заголовка «Игрок»/);
  });

  it('без подходящей таблицы рейтинга — ошибка', async () => {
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
