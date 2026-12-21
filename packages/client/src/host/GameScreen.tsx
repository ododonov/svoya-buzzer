import { CLOCK_SYNC, penaltyFor, valueButtons, type HostView, type Verdict } from '@svoya/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Countdown } from './Countdown';
import { PlayerDialog } from './PlayerDialogs';
import { useRatingNames } from './useRatingNames';
import { SettingsDialog } from './SettingsForm';
import { playBuzz, playCorrect, playTimeout, playWrong } from './sound';
import { useCountdownSound } from './useCountdownSound';
import type { HostApi } from './useHost';

/** Игровой экран пульта (7.1): карточки игроков, фаза и таймер, панель действий, протокол. */
export function GameScreen({ api, view }: { api: HostApi; view: HostView }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const { phase, question, settings } = view;
  const modalOpen = editingId !== null || settingsOpen;
  const nameOf = (id: string | null | undefined) => view.players.find((p) => p.id === id)?.name ?? '—';
  const answering = question?.answeringPlayerId ?? null;
  const values = valueButtons(settings);

  const inQuestion = phase === 'armed' || phase === 'collecting' || phase === 'answering';
  const can = {
    // Между вопросами номинал открывает вопрос; во время вопроса — исправляет номинал.
    value: phase === 'idle' || inQuestion,
    countdown: phase === 'armed' && question !== null && !question.countdownStarted && settings.buzzTimeoutMs > 0,
    judge: phase === 'answering',
    close: phase === 'armed' || phase === 'collecting' || phase === 'answering',
    undo: view.canUndo,
    between: phase === 'idle',
  };

  const judge = (verdict: Verdict) => {
    if (!can.judge) return;
    if (verdict === 'correct') playCorrect();
    if (verdict === 'wrong') playWrong();
    api.send({ type: 'judge', verdict });
  };

  // Звук и крупное имя, когда определился отвечающий; сигнал по истечении времени ответа.
  const prevAnswering = useRef<string | null>(null);
  useEffect(() => {
    if (answering && answering !== prevAnswering.current) playBuzz();
    prevAnswering.current = answering;
  }, [answering, question?.questionId]);
  const timedOut = question?.answerTimedOut ?? false;
  useEffect(() => {
    if (timedOut) playTimeout();
  }, [timedOut]);
  // Звук отсчёта на нажатие — только пока кнопки открыты и отсчёт запущен.
  const buzzDeadline = phase === 'armed' ? (question?.buzzDeadline ?? null) : null;
  useCountdownSound(api.conn, buzzDeadline);

  // Горячие клавиши: ведущий смотрит на игроков, а не на мышь.
  const keyState = useRef({ can, values, judge, modalOpen });
  keyState.current = { can, values, judge, modalOpen };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keyState.current;
      // Любое открытое окно (и свои, и жеребьёвка с таблицами из шапки) отключает горячие клавиши.
      if (k.modalOpen || document.querySelector('.modal')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.ctrlKey && (e.key === 'z' || e.key === 'я' || e.code === 'KeyZ')) {
        e.preventDefault();
        if (k.can.undo) api.send({ type: 'undo' });
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const digit = /^Digit([1-5])$/.exec(e.code);
      if (digit && k.can.value) {
        e.preventDefault();
        api.send({ type: 'setValue', value: k.values[Number(digit[1]) - 1]! });
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (k.can.countdown) api.send({ type: 'startCountdown' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        k.judge('correct');
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        k.judge('wrong');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api]);

  const submitCustom = (e: FormEvent) => {
    e.preventDefault();
    const v = Math.round(Number(custom));
    if (v > 0) {
      api.send({ type: 'setValue', value: v });
      setCustom('');
      (document.activeElement as HTMLElement | null)?.blur();
    }
  };

  const editing = view.players.find((p) => p.id === editingId) ?? null;
  const ratingNames = useRatingNames(settings.rated);
  const penalty = question ? penaltyFor(question.value, settings.penaltyMode) : 0;

  return (
    <div className="game">
      <section className="cards">
        {view.players.map((p) => (
          <button
            key={p.id}
            type="button"
            className={[
              'card',
              p.id === answering ? 'card-answering' : '',
              p.answered ? 'card-answered' : '',
              p.connected ? '' : 'card-offline',
            ].join(' ')}
            onClick={() => setEditingId(p.id)}
            title="Изменить счёт или имя"
          >
            <span className="card-name">{p.name}</span>
            <span className="card-score">
              {p.score}{' '}
              {p.outcome && (
                <span className={`card-outcome is-${p.outcome.result}`}>
                  {p.outcome.delta > 0 ? `+${p.outcome.delta}` : p.outcome.delta === 0 ? 'мимо' : p.outcome.delta}
                </span>
              )}
            </span>
            <span className={`card-status${p.rttMs !== null && p.rttMs > CLOCK_SYNC.highRttWarnMs ? ' ping-bad' : ''}`}>
              <span className={`dot${p.connected ? ' dot-on' : ''}`} />
              {p.connected ? (p.rttMs === null ? 'на связи' : `${Math.round(p.rttMs)} мс`) : 'нет связи'}
            </span>
          </button>
        ))}
      </section>

      <section className={`stage stage-${phase}${timedOut ? ' stage-timeout' : ''}`}>
        {phase === 'idle' && (
          <>
            <div className="stage-title">Выберите номинал</div>
            <div className="stage-hint">клавиши 1–5 или кнопки внизу — кнопки игроков откроются сразу</div>
          </>
        )}
        {phase === 'armed' && question && !question.countdownStarted && (
          <>
            <div className="stage-label">Читаем вопрос · кнопки открыты</div>
            <div className="stage-value">{question.value}</div>
            <div className="stage-hint">
              {settings.buzzTimeoutMs > 0
                ? 'Дочитали — Пробел, начать отсчёт'
                : 'Отсчёт выключен в настройках: ждём нажатия'}
            </div>
          </>
        )}
        {phase === 'armed' && question?.countdownStarted && (
          <>
            <div className="stage-title">Отсчёт · {question.value}</div>
            {question.buzzDeadline !== null ? (
              <Countdown conn={api.conn} deadline={question.buzzDeadline} label="на нажатие" />
            ) : (
              <div className="stage-hint">без ограничения времени</div>
            )}
          </>
        )}
        {phase === 'collecting' && <div className="stage-title">Нажали! Определяем первого…</div>}
        {phase === 'answering' && (
          <>
            <div className="stage-label">Отвечает · {question?.value}</div>
            <div className="stage-name">{nameOf(answering)}</div>
            {timedOut ? (
              <div className="stage-timeout-text">Время вышло</div>
            ) : (
              <Countdown conn={api.conn} deadline={question?.answerDeadline ?? null} label="на ответ" />
            )}
            <div className="stage-hint">Enter — верно · Backspace — неверно</div>
          </>
        )}
      </section>

      <aside className="log panel">
        <h3>Нажатия</h3>
        {view.buzzLog.length === 0 ? (
          <p className="muted small">Пока никто не нажал</p>
        ) : (
          <ol>
            {view.buzzLog.map((l, i) => (
              <li key={l.playerId} className={i === 0 ? 'log-first' : ''}>
                <span className="log-name">{nameOf(l.playerId)}</span>
                <span className="log-time">{(l.reactionMs / 1000).toFixed(3)} с</span>
                <span className="log-lag">{i === 0 ? '' : `+${Math.round(l.lagMs)} мс`}</span>
                {l.adjusted && (
                  <span className="log-adjusted" title="Метка не прошла проверку правдоподобия и была заменена">
                    !
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
      </aside>

      <section className="actions panel">
        <div className="actions-values">
          {values.map((v, i) => (
            <button
              key={v}
              type="button"
              className={`value big${question?.value === v ? ' value-active' : ''}`}
              title={inQuestion ? 'Исправить номинал текущего вопроса' : 'Открыть вопрос с этим номиналом'}
              disabled={!can.value}
              onClick={() => api.send({ type: 'setValue', value: v })}
            >
              <kbd>{i + 1}</kbd>
              {v}
            </button>
          ))}
          <form className="custom-value" onSubmit={submitCustom}>
            <input
              type="number"
              min={1}
              placeholder="другой"
              value={custom}
              disabled={!can.value}
              onChange={(e) => setCustom(e.target.value)}
            />
          </form>
        </div>

        <div className="actions-main">
          <button
            type="button"
            className="primary big"
            disabled={!can.countdown}
            onClick={() => api.send({ type: 'startCountdown' })}
          >
            Начать отсчёт <kbd>Пробел</kbd>
          </button>
          <button type="button" className="good big" disabled={!can.judge} onClick={() => judge('correct')}>
            Верно <kbd>Enter</kbd>
          </button>
          <button type="button" className="bad big" disabled={!can.judge} onClick={() => judge('wrong')}>
            Неверно{can.judge && penalty > 0 ? ` −${penalty}` : ''}{' '}
            <kbd>⌫</kbd>
          </button>
          <button type="button" className="big" disabled={!can.judge} onClick={() => judge('void')}>
            Без очков
          </button>
          <button type="button" className="big" disabled={!can.close} onClick={() => api.send({ type: 'closeQuestion' })}>
            Закрыть вопрос
          </button>
          <button type="button" className="big" disabled={!can.undo} onClick={() => api.send({ type: 'undo' })}>
            Отменить <kbd>Ctrl+Z</kbd>
          </button>
        </div>

        <div className="actions-side">
          <button type="button" disabled={!can.between} onClick={() => setSettingsOpen(true)}>
            Настройки
          </button>
          <button
            type="button"
            className="danger"
            disabled={!can.between}
            onClick={() => window.confirm('Завершить игру и зафиксировать итоги?') && api.send({ type: 'finishGame' })}
          >
            Завершить игру
          </button>
        </div>
      </section>

      {settingsOpen && (
        <SettingsDialog
          initial={settings}
          onSave={(next) => api.send({ type: 'updateSettings', settings: next })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {editing && (
        <PlayerDialog
          api={api}
          player={editing}
          canKick={can.between}
          canAdjust={can.between}
          names={ratingNames.status === 'ok' ? ratingNames.names : null}
          onClose={() => setEditingId(null)}
        />
      )}
    </div>
  );
}
