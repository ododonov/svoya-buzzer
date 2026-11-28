/** Константы из ТЗ. Значения по умолчанию для настроек — в settings.ts. */

/** Порт сервера по умолчанию (N7). */
export const DEFAULT_PORT = 8080;

/** Путь WebSocket-соединения (раздел 6). */
export const WS_PATH = '/ws';

/** Число игроков в игре (раздел 2, F2). */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;

/** Длина имени игрока (F2). */
export const PLAYER_NAME_MIN = 1;
export const PLAYER_NAME_MAX = 20;

/** Задержка открытия кнопок: T_open = сейчас + ARM_DELAY_MS (5.2). */
export const ARM_DELAY_MS = 150;

/** Синхронизация часов (5.1). */
export const CLOCK_SYNC = {
  /** Пингов в первой серии при подключении. */
  burstCount: 10,
  /** Интервал между пингами первой серии, мс. */
  burstIntervalMs: 50,
  /** Пингов в периодической серии. */
  periodicCount: 3,
  /** Период повторной серии, мс. */
  periodicIntervalMs: 10_000,
  /** Сколько последних замеров учитывать при выборе смещения. */
  sampleWindow: 20,
  /** Порог пинга, выше которого ведущий видит предупреждение, мс. */
  highRttWarnMs: 300,
} as const;

/** Проверка правдоподобия метки нажатия: допуск сверх пинга, мс (5.3). */
export const PLAUSIBILITY_SLACK_MS = 50;

/** Метки, отличающиеся не более чем на столько, считаются равными (5.3). */
export const TIE_THRESHOLD_MS = 1;

/** Ограничение частоты нажатий с одного клиента (N8). */
export const MAX_BUZZ_PER_SECOND = 20;

/** Минимальная глубина отмены действий со счётом (F10). */
export const UNDO_DEPTH = 20;
