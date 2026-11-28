import { DEFAULT_SETTINGS, type GameSettings } from '@svoya/shared';
import { useState, type FormEvent } from 'react';
import { PastGames } from './PastGames';
import { SettingsFields, settingsValid } from './SettingsForm';
import type { HostApi } from './useHost';

const LAST_SETTINGS_KEY = 'svoya.host.settings';

function loadLastSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(LAST_SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<GameSettings>) };
  } catch {
    // нет сохранённых — берём по умолчанию
  }
  return { ...DEFAULT_SETTINGS };
}

/** Экран «Игры»: новая игра с названием и настройками (F1) и список прошлых игр (F12). */
export function NewGameScreen({ api, onCancel }: { api: HostApi; onCancel?: () => void }) {
  const today = new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const [title, setTitle] = useState(`Игра ${today}`);
  const [settings, setSettings] = useState(loadLastSettings);
  const valid = title.trim().length > 0 && settingsValid(settings);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    localStorage.setItem(LAST_SETTINGS_KEY, JSON.stringify(settings));
    api.send({ type: 'createGame', title: title.trim(), settings });
  };

  return (
    <div className="new-game-page">
    <form className="panel new-game" onSubmit={submit}>
      <h2>Новая игра</h2>
      <label className="settings-row">
        <span>Название</span>
        <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <SettingsFields settings={settings} onChange={setSettings} />
      <div className="modal-actions">
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Назад к итогам
          </button>
        )}
        <button type="submit" className="primary big" disabled={!valid}>
          Создать игру
        </button>
      </div>
    </form>
    <PastGames />
    </div>
  );
}
