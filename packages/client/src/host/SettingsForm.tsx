import { GameSettingsSchema, valueButtons, type GameSettings, type PenaltyMode } from '@svoya/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';

const PENALTY_OPTIONS: { value: PenaltyMode; label: string; hint: string }[] = [
  { value: 'full', label: 'Полные', hint: '−номинал' },
  { value: 'half', label: 'Половинчатые', hint: '−½ номинала' },
  { value: 'none', label: 'Без минусов', hint: 'счёт не меняется' },
];

/** Поля меню настроек (7.3). Времена на экране — в секундах, в протоколе — в мс. */
export function SettingsFields({
  settings,
  onChange,
}: {
  settings: GameSettings;
  onChange: (next: GameSettings) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const set = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => onChange({ ...settings, [key]: value });
  const seconds = (ms: number) => String(Math.round(ms / 100) / 10);
  const toMs = (s: string, max: number) =>
    Math.min(max, Math.max(0, Math.round(Number(s.replace(',', '.')) * 1000) || 0));

  return (
    <div className="settings">
      <label className="settings-row settings-rated">
        <span>
          Рейтинговая игра
          <small>только рейтинговые игры выгружаются в общую таблицу рейтинга</small>
        </span>
        <input type="checkbox" checked={settings.rated} onChange={(e) => set('rated', e.target.checked)} />
      </label>

      <label className="settings-row">
        <span>
          Время ожидания нажатия, с<small>0 — без ограничения</small>
        </span>
        <input
          type="number"
          min={0}
          max={120}
          step={1}
          value={seconds(settings.buzzTimeoutMs)}
          onChange={(e) => set('buzzTimeoutMs', toMs(e.target.value, 120_000))}
        />
      </label>

      <label className="settings-row">
        <span>
          Время на ответ нажавшего, с<small>0 — без ограничения</small>
        </span>
        <input
          type="number"
          min={0}
          max={300}
          step={1}
          value={seconds(settings.answerTimeoutMs)}
          onChange={(e) => set('answerTimeoutMs', toMs(e.target.value, 300_000))}
        />
      </label>

      <div className="settings-row">
        <span>
          Номиналы вопросов
          <small>{valueButtons(settings).join(' · ')}</small>
        </span>
        <div className="settings-steps">
          <label className="settings-step-custom">
            Стартовый номинал
            <input
              type="number"
              min={1}
              step={1}
              value={settings.valueStart}
              onChange={(e) => set('valueStart', positiveInt(e.target.value))}
            />
          </label>
          <label className="settings-step-custom">
            Шаг
            <input
              type="number"
              min={1}
              step={1}
              value={settings.valueStep}
              onChange={(e) => set('valueStep', positiveInt(e.target.value))}
            />
          </label>
        </div>
      </div>

      <fieldset className="settings-row">
        <legend>Минусы за неверный ответ</legend>
        <div className="settings-penalty">
          {PENALTY_OPTIONS.map((o) => (
            <label key={o.value} className={`chip${settings.penaltyMode === o.value ? ' chip-active' : ''}`}>
              <input
                type="radio"
                name="penalty"
                value={o.value}
                checked={settings.penaltyMode === o.value}
                onChange={() => set('penaltyMode', o.value)}
              />
              {o.label} <small>{o.hint}</small>
            </label>
          ))}
        </div>
      </fieldset>

      <button type="button" className="link" onClick={() => setAdvanced((x) => !x)}>
        {advanced ? 'Скрыть дополнительные' : 'Дополнительно'}
      </button>
      {advanced && (
        <label className="settings-row">
          <span>
            Окно сбора нажатий, мс
            <small>сколько ждать более ранние нажатия после первого пришедшего</small>
          </span>
          <input
            type="number"
            min={20}
            max={1000}
            step={10}
            value={settings.collectWindowMs}
            onChange={(e) => set('collectWindowMs', Math.round(Number(e.target.value)) || 20)}
          />
        </label>
      )}
    </div>
  );
}

const positiveInt = (s: string) => Math.min(100_000, Math.max(1, Math.round(Number(s)) || 1));

export function settingsValid(s: GameSettings): boolean {
  return GameSettingsSchema.safeParse(s).success;
}

/** Модальное меню настроек между вопросами. */
export function SettingsDialog({
  initial,
  onSave,
  onClose,
}: {
  initial: GameSettings;
  onSave: (s: GameSettings) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <Modal title="Настройки игры" onClose={onClose}>
      <SettingsFields settings={draft} onChange={setDraft} />
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Отмена
        </button>
        <button
          type="button"
          className="primary"
          disabled={!settingsValid(draft)}
          onClick={() => {
            onSave(draft);
            onClose();
          }}
        >
          Сохранить
        </button>
      </div>
    </Modal>
  );
}

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Широкое окно (жеребьёвка). */
  wide?: boolean;
}) {
  // Esc закрывает любое окно, где бы ни был фокус (раньше — только если фокус внутри окна).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={wide ? 'modal modal-wide' : 'modal'} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="modal-close" aria-label="Закрыть" title="Закрыть (Esc)" onClick={onClose}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
