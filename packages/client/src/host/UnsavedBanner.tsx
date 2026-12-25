import type { UnsavedResults } from '@svoya/shared';
import { useState } from 'react';
import { hostPost } from './api';
import type { HostApi } from './useHost';

/** «Итоги игры «Бой 3» не сохранены» — одной или нескольких игр. */
export function unsavedTitle(unsaved: UnsavedResults): string {
  const names = unsaved.games.map((g) => `«${g.title}»`).join(', ');
  return `Итоги ${unsaved.games.length === 1 ? 'игры' : 'игр'} ${names} не сохранены`;
}

/**
 * Итоги завершённой игры не записались на диск и есть только в памяти сервера. Он сам
 * повторяет запись; кнопка — повторить сразу. `compact` — одной строкой, чтобы не мешать
 * вести следующую игру. О сохранении сообщает useHost.
 */
export function UnsavedBanner({ api, unsaved, compact }: { api: HostApi; unsaved: UnsavedResults; compact: boolean }) {
  const [busy, setBusy] = useState(false);

  const retry = async () => {
    setBusy(true);
    try {
      const r = await hostPost('/api/games/save-retry', {});
      const { saved } = (await r.json()) as { saved: boolean };
      if (!saved) api.notify('Сохранить пока не удалось');
    } catch (e) {
      api.notify(`Сохранить пока не удалось: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="unsaved-banner" role="alert">
      <div className="unsaved-banner-row">
        <span>
          <b>
            {unsavedTitle(unsaved)}
            {compact && '.'}
          </b>
          {compact && ' Не закрывайте программу.'}
        </span>
        <button
          type="button"
          className={compact ? 'small' : undefined}
          disabled={busy}
          onClick={(e) => {
            // Иначе Пробел и Enter в игре нажимали бы эту кнопку, а не вели вопрос.
            e.currentTarget.blur();
            void retry();
          }}
        >
          {busy ? 'Сохраняем…' : 'Сохранить ещё раз'}
        </button>
      </div>
      {!compact && (
        <>
          <div>
            Не закрывайте программу: итоги пока только в её памяти. Освободите место на диске, программа повторяет
            попытку сама каждые 5 секунд.
          </div>
          <div className="unsaved-banner-reason">Причина: {unsaved.error}</div>
        </>
      )}
    </div>
  );
}
