import type { EngineSnapshot, GameEngine } from '../engine';
import type { Storage } from './Storage';

/**
 * Связывает движок с хранилищем:
 * - при запуске восстанавливает незавершённую игру из снимка (N5);
 * - после каждого изменения пишет снимок (несколько изменений за один такт — одна запись);
 * - при завершении переносит итоги и журнал счёта в постоянные таблицы;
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
      try {
        storage.finish({ id: s.game.id, title: s.game.title, settings: s.game.settings }, e.results, engine.events);
      } catch (err) {
        log(`Ошибка сохранения итогов: ${(err as Error).message}`);
      }
    }
  });

  return {
    /** Записать отложенный снимок немедленно (перед остановкой сервера). */
    flushNow: () => {
      if (pending) flush();
    },
    detach: off,
  };
}
