import { describe, expect, it } from 'vitest';
import { HOST_ONLY_TYPES, HostMessageSchema, parseClientMessage, parseServerMessage } from './messages';
import { DEFAULT_SETTINGS, GameSettingsSchema, penaltyFor, upgradeSettings, valueButtons } from './settings';

describe('parseClientMessage', () => {
  it('принимает вход игрока и обрезает пробелы в имени', () => {
    const r = parseClientMessage(JSON.stringify({ type: 'join', name: '  Олег  ' }));
    expect(r).toEqual({ ok: true, msg: { type: 'join', name: 'Олег' } });
  });

  it('отклоняет пустое и слишком длинное имя', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'join', name: '   ' })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'join', name: 'x'.repeat(21) })).ok).toBe(false);
  });

  it('принимает нажатие с questionId и меткой времени', () => {
    const r = parseClientMessage(JSON.stringify({ type: 'buzz', questionId: 'q1', tServer: 1234.5 }));
    expect(r.ok).toBe(true);
  });

  it('отклоняет неизвестный тип и битый JSON', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'falseStart' })).ok).toBe(false);
    expect(parseClientMessage('{not json')).toEqual({ ok: false, error: 'invalid JSON' });
  });

  it('проверяет вердикт и правку счёта', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'judge', verdict: 'void' })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify({ type: 'judge', verdict: 'maybe' })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'adjustScore', playerId: 'p1', delta: 0 })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'adjustScore', playerId: 'p1', delta: -300 })).ok).toBe(true);
  });

  it('отклоняет нецелый и неположительный номинал', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'setValue', value: 0 })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'setValue', value: 150.5 })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: 'setValue', value: 250 })).ok).toBe(true);
  });
});

describe('HOST_ONLY_TYPES', () => {
  it('содержит все команды ведущего, кроме авторизации', () => {
    expect(HOST_ONLY_TYPES.size).toBe(HostMessageSchema.options.length - 1);
    expect(HOST_ONLY_TYPES.has('hostAuth')).toBe(false);
    expect(HOST_ONLY_TYPES.has('judge')).toBe(true);
  });

  it('не содержит сообщений игрока', () => {
    expect(HOST_ONLY_TYPES.has('join')).toBe(false);
    expect(HOST_ONLY_TYPES.has('ping')).toBe(false);
    expect(HOST_ONLY_TYPES.has('buzz')).toBe(false);
  });
});

describe('настройки', () => {
  it('значения по умолчанию соответствуют ТЗ', () => {
    expect(GameSettingsSchema.parse({})).toEqual({
      valueStart: 10,
      valueStep: 10,
      penaltyMode: 'full',
      buzzTimeoutMs: 7000,
      answerTimeoutMs: 7000,
      collectWindowMs: 120,
      rated: false,
    });
    expect(GameSettingsSchema.parse({})).toEqual(DEFAULT_SETTINGS);
  });

  it('пять кнопок номиналов: старт, старт + шаг, …', () => {
    expect(valueButtons({ valueStart: 10, valueStep: 10 })).toEqual([10, 20, 30, 40, 50]);
    expect(valueButtons({ valueStart: 100, valueStep: 100 })).toEqual([100, 200, 300, 400, 500]);
    expect(valueButtons({ valueStart: 50, valueStep: 25 })).toEqual([50, 75, 100, 125, 150]);
    expect(upgradeSettings({ valueStep: 200 })).toEqual({ valueStep: 200, valueStart: 200 });
    expect(upgradeSettings({ valueStart: 10, valueStep: 200 })).toEqual({ valueStart: 10, valueStep: 200 });
  });

  it('штраф по режиму минусов', () => {
    expect(penaltyFor(300, 'full')).toBe(300);
    expect(penaltyFor(300, 'half')).toBe(150);
    expect(penaltyFor(30, 'half')).toBe(15);
    expect(penaltyFor(25, 'half')).toBe(12);
    expect(penaltyFor(300, 'none')).toBe(0);
  });

  it('отклоняет неизвестный режим минусов и нулевой шаг', () => {
    expect(GameSettingsSchema.safeParse({ penaltyMode: 'double' }).success).toBe(false);
    expect(GameSettingsSchema.safeParse({ valueStep: 0 }).success).toBe(false);
  });

  it('0 выключает таймер, отрицательное значение запрещено', () => {
    expect(GameSettingsSchema.safeParse({ buzzTimeoutMs: 0 }).success).toBe(true);
    expect(GameSettingsSchema.safeParse({ buzzTimeoutMs: -1 }).success).toBe(false);
  });
});

describe('parseServerMessage', () => {
  it('исходы нажатия — только won и late', () => {
    const ok = (outcome: string) =>
      parseServerMessage(JSON.stringify({ type: 'buzzResult', questionId: 'q1', outcome })).ok;
    expect(ok('won')).toBe(true);
    expect(ok('late')).toBe(true);
    expect(ok('falseStart')).toBe(false);
  });
});
