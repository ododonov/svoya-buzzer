import { z } from 'zod';

/** Номинал вопроса: положительное целое (F4). */
export const ValueSchema = z.number().int().positive().max(1_000_000);

/** Количество кнопок номиналов на пульте: вопросов в теме всегда пять. */
export const VALUE_BUTTONS = 5;

/**
 * Режим минусов за неверный ответ (7.3):
 * full — −номинал, half — −½ номинала с округлением вниз, none — без штрафа.
 */
export const PenaltyModeSchema = z.enum(['full', 'half', 'none']);
export type PenaltyMode = z.infer<typeof PenaltyModeSchema>;

const fields = {
  /** Стартовый номинал: первая кнопка (10 → 10, 20, 30…). */
  valueStart: z.number().int().positive().max(100_000),
  /** Шаг номиналов: каждая следующая кнопка больше предыдущей на шаг. */
  valueStep: z.number().int().positive().max(100_000),
  penaltyMode: PenaltyModeSchema,
  /** Время ожидания нажатия, мс; 0 — без ограничения (F6). На пульте задаётся в секундах. */
  buzzTimeoutMs: z.number().int().min(0).max(120_000),
  /** Время на ответ нажавшего, мс; 0 — без ограничения (F7). На пульте задаётся в секундах. */
  answerTimeoutMs: z.number().int().min(0).max(300_000),
  /** Окно сбора нажатий после первого полученного, мс (5.3). */
  collectWindowMs: z.number().int().min(20).max(1_000),
  /** Рейтинговая игра: только такие выгружаются в общую таблицу со сквозным рейтингом. */
  rated: z.boolean(),
};

export const DEFAULT_SETTINGS = {
  valueStart: 10,
  valueStep: 10,
  penaltyMode: 'full',
  buzzTimeoutMs: 7_000,
  answerTimeoutMs: 7_000,
  collectWindowMs: 120,
  rated: false,
} as const satisfies { [K in keyof typeof fields]: z.infer<(typeof fields)[K]> };

/** Настройки игры (F1, F13). */
export const GameSettingsSchema = z.object({
  valueStart: fields.valueStart.default(DEFAULT_SETTINGS.valueStart),
  valueStep: fields.valueStep.default(DEFAULT_SETTINGS.valueStep),
  penaltyMode: fields.penaltyMode.default(DEFAULT_SETTINGS.penaltyMode),
  buzzTimeoutMs: fields.buzzTimeoutMs.default(DEFAULT_SETTINGS.buzzTimeoutMs),
  answerTimeoutMs: fields.answerTimeoutMs.default(DEFAULT_SETTINGS.answerTimeoutMs),
  collectWindowMs: fields.collectWindowMs.default(DEFAULT_SETTINGS.collectWindowMs),
  rated: fields.rated.default(DEFAULT_SETTINGS.rated),
});

export type GameSettings = z.output<typeof GameSettingsSchema>;
export type GameSettingsInput = z.input<typeof GameSettingsSchema>;

/** Частичное изменение настроек из меню (в лобби и между вопросами). */
export const GameSettingsPatchSchema = z.object(fields).partial();
export type GameSettingsPatch = z.infer<typeof GameSettingsPatchSchema>;

/** Пять номиналов на кнопках пульта: старт, старт + шаг, … старт + 4 × шаг. */
export function valueButtons({ valueStart, valueStep }: Pick<GameSettings, 'valueStart' | 'valueStep'>): number[] {
  return Array.from({ length: VALUE_BUTTONS }, (_, i) => valueStart + valueStep * i);
}

/**
 * Настройки из старого снимка или записи: до версии 0.3 был только шаг, и кнопки
 * начинались с него (100 → 100–500). Без стартового номинала берём шаг.
 */
export function upgradeSettings(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !('valueStart' in raw) && 'valueStep' in raw) {
    return { ...raw, valueStart: raw.valueStep };
  }
  return raw;
}

/** Штраф за неверный ответ по режиму минусов (положительное число или 0). */
export function penaltyFor(value: number, mode: PenaltyMode): number {
  switch (mode) {
    case 'full':
      return value;
    case 'half':
      return Math.floor(value / 2);
    case 'none':
      return 0;
  }
}
