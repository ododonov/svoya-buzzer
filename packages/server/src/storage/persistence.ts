import type { UnsavedResults } from '@svoya/shared';
import type { EngineSnapshot, GameEngine, PlayerResult, ScoreEvent } from '../engine';
import type { GameMeta, Storage } from './Storage';

/** Как часто сервер сам повторяет сохранение итогов, которые не записались. */
export const SAVE_RETRY_MS = 5000;

interface PendingFinish {
  meta: GameMeta;
  results: PlayerResult[];
  events: ScoreEvent[];
  finishedAt: number;
}

/**
 * Связывает движок с хранилищем:
 * - при запуске восстанавливает незавершённую игру из снимка (N5);
 * - после каждого изменения пишет снимок (несколько изменений за один такт — одна запись);
 * - при завершении переносит итоги и журнал счёта в постоянные таблицы;
 * - итоги, которые не удалось записать, держит в памяти и повторяет запись;
 * - отменённую в лобби игру удаляет из базы.
 */
export function attachPersistence(engine: GameEngine, storage: Storage, log: (msg: string) => void = () => {}) {
  const saved = storage.loadActive();
  if (saved) {
    try {
      engine.restore(saved.state as EngineSnapshot);
      log(`Восстановлена незавершённая игра ${saved.gameId}`);
    } catch (e) {
      log(`Не удалось восстановить игру ${saved.gameId}: ${(e as Error).message}`);
    }
  }

  let unsaved: PendingFinish[] = [];
  let saveError = '';
  let retryTimer: NodeJS.Timeout | null = null;
  let onUnsavedChange = () => {};

  /** Итоги, которых нет в базе, — для предупреждения на пульте; null — всё сохранено. */
  const unsavedView = (): UnsavedResults | null =>
    unsaved.length === 0
      ? null
      : { games: unsaved.map((f) => ({ id: f.meta.id, title: f.meta.title })), error: saveError };
  let lastShown = 'null';

  /** Записать итоги, которые ещё не в базе; true — не осталось ни одних. */
  const saveResults = (): boolean => {
    unsaved = unsaved.filter((f) => {
      try {
        storage.finish(f.meta, f.results, f.events, f.finishedAt);
        return false;
      } catch (err) {
        saveError = (err as Error).message;
        log(`Ошибка сохранения итогов «${f.meta.title}»: ${saveError}`);
        return true;
      }
    });
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = unsaved.length > 0 ? setTimeout(saveResults, SAVE_RETRY_MS) : null;
    retryTimer?.unref();
    // Пульт оповещаем, только если для него что-то изменилось.
    const shown = JSON.stringify(unsavedView());
    if (shown !== lastShown) {
      lastShown = shown;
      onUnsavedChange();
    }
    return unsaved.length === 0;
  };

  let pending = false;
  const flush = () => {
    pending = false;
    const s = engine.snapshot();
    if (!s || s.game.phase === 'finished') return;
    try {
      storage.saveActive({ id: s.game.id, title: s.game.title, settings: s.game.settings }, s, s.version);
    } catch (e) {
      log(`Ошибка записи снимка: ${(e as Error).message}`);
    }
  };

  const off = engine.on((e) => {
    if (e.type === 'changed' && !pending) {
      pending = true;
      setImmediate(flush);
    } else if (e.type === 'cancelled') {
      try {
        storage.deleteActive(e.gameId);
      } catch (err) {
        log(`Ошибка удаления отменённой игры: ${(err as Error).message}`);
      }
    } else if (e.type === 'finished') {
      const s = engine.snapshot();
      if (!s) return;
      unsaved.push({
        meta: { id: s.game.id, title: s.game.title, settings: s.game.settings },
        results: e.results,
        events: [...engine.events],
        finishedAt: Date.now(),
      });
      saveResults();
    }
  });

  return {
    /** Записать отложенный снимок и несохранённые итоги немедленно (перед остановкой сервера). */
    flushNow: () => {
      if (pending) flush();
      if (unsaved.length > 0) saveResults();
    },
    unsaved: unsavedView,
    saveResults,
    onUnsavedChange: (fn: () => void) => {
      onUnsavedChange = fn;
    },
    detach: () => {
      off();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    },
  };
}
