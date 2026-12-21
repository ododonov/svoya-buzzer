import { useEffect, useState } from 'react';
import { ConnectionBadge } from '../ConnectionBadge';
import { DrawDialog } from '../host/DayDraw';
import { DayPayment, DayPaymentToggle } from '../host/DayPayment';
import { GameScreen } from '../host/GameScreen';
import { LobbyScreen } from '../host/LobbyScreen';
import { NewGameScreen } from '../host/NewGameScreen';
import { ResultsScreen } from '../host/ResultsScreen';
import { SheetsDialog } from '../host/Sheets';
import { unlockAudio } from '../host/sound';
import { UpdateBanner, useUpdate, VersionBadge } from '../host/UpdateBanner';
import { useHost } from '../host/useHost';
import { useRtt } from '../net/useConnection';

/** Пульт ведущего (7.1). Экран выбирается по фазе игры на сервере. */
export function HostPage() {
  const api = useHost();
  const rtt = useRtt(api.conn);
  const update = useUpdate();
  const { view } = api;
  const [newGameForm, setNewGameForm] = useState(false);
  const [sheetsOpen, setSheetsOpen] = useState(false);
  const [drawOpen, setDrawOpen] = useState(false);

  // Браузер разрешает звук только после жеста: открываем его при первом клике или клавише.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Форма новой игры закрывается, как только игра создана.
  const gameId = view?.gameId ?? null;
  useEffect(() => setNewGameForm(false), [gameId]);

  let body;
  if (api.authError) body = <div className="panel error-panel">{api.authError}</div>;
  else if (!view) body = <div className="panel muted">Подключаемся к серверу…</div>;
  else if (view.gameId === null) body = <NewGameScreen api={api} />;
  else if (newGameForm) body = <NewGameScreen api={api} onCancel={() => setNewGameForm(false)} />;
  else if (view.phase === 'lobby') body = <LobbyScreen api={api} view={view} />;
  else if (view.phase === 'finished')
    body = <ResultsScreen api={api} view={view} onNewGame={() => setNewGameForm(true)} />;
  else body = <GameScreen api={api} view={view} />;

  return (
    <main className="host">
      <header className="host-top">
        <h1>Своя игра · пульт</h1>
        {!api.authError && <VersionBadge update={update} />}
        {view?.gameId && view.phase !== 'lobby' && <span className="host-title">{view.title}</span>}
        <button
          type="button"
          className="link board-open"
          title="Открыть табло в новом окне — перетащите его на проектор и включите полный экран"
          onClick={() => window.open('/board', 'svoya-board', 'popup,width=1280,height=720')}
        >
          Табло для проектора ↗
        </button>
        {!api.authError && (
          <button
            type="button"
            className="link"
            title="Игроки дня и расклад по столам"
            onClick={() => setDrawOpen(true)}
          >
            Жеребьёвка
          </button>
        )}
        {!api.authError && <DayPaymentToggle />}
        {!api.authError && (
          <button
            type="button"
            className="link"
            title="Таблица рейтинга и ключ сервисного аккаунта: файл настроек от администратора"
            onClick={() => setSheetsOpen(true)}
          >
            Google Таблицы
          </button>
        )}
        <ConnectionBadge status={api.status} rtt={rtt} />
      </header>
      {!api.authError && <UpdateBanner update={update} />}
      {view?.recovered && (
        <div className="recovered-banner" role="status">
          Сервер был перезапущен — игра восстановлена со счётом. Вопрос, который шёл в этот момент, сброшен; телефоны
          переподключатся сами.
        </div>
      )}
      {view &&
        !api.authError &&
        (view.gameId === null || newGameForm || view.phase === 'lobby' || view.phase === 'finished') && (
          <DayPayment current={view.players.map((p) => p.name)} gameKey={`${view.gameId}:${view.phase}`} />
        )}
      {body}
      {sheetsOpen && <SheetsDialog onClose={() => setSheetsOpen(false)} />}
      {drawOpen && <DrawDialog current={view?.players.map((p) => p.name) ?? []} onClose={() => setDrawOpen(false)} />}
      {api.toast && (
        <div className="toast" role="status" key={api.toast.id}>
          {api.toast.text}
        </div>
      )}
    </main>
  );
}
