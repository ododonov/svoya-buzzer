import { useCallback, useEffect, useState } from 'react';
import { hostPost } from './api';

interface Payment {
  enabled: boolean;
  /** Общая сумма сбора за день (без валюты); null — не задана. */
  amount: number | null;
}

interface DayInfo {
  date: string;
  /** Кто играл в завершённых играх этого дня. */
  players: string[];
  /** Добавленные вручную на жеребьёвке: пришли, но ещё не играли. */
  roster: { added: string[]; out: string[] };
  payment: Payment;
}

/** Сегодняшняя дата ГГГГ-ММ-ДД по часам ноутбука — как сервер делит игры по дням. */
export function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Одно и то же имя, набранное по-разному («Аня», « аня ») — один участник. */
const sameName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase().replace(/ё/g, 'е');

/** Участники дня: сыгравшие сегодня и игроки текущей игры, без повторов. */
export function dayParticipants(played: readonly string[], current: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const n of [...played, ...current]) {
    const k = sameName(n);
    if (k && !seen.has(k)) seen.set(k, n.trim());
  }
  return [...seen.values()];
}

/** Доля с человека: сумма поровну на всех, с округлением вверх до целого. */
export const share = (amount: number, people: number) => (people > 0 ? Math.ceil(amount / people) : 0);

const PAYMENT_EVENT = 'svoya-day-payment';

/** Сообщить панели сбора, что состав дня или настройки сбора изменились. */
export const notifyDayChanged = () => window.dispatchEvent(new Event(PAYMENT_EVENT));

const num = (n: number) => n.toLocaleString('ru-RU');

/** Состояние модуля оплаты на сегодня; `refresh` — перечитать после завершения игры. */
export function useDay() {
  const [day, setDay] = useState<DayInfo | null>(null);
  const refresh = useCallback(() => {
    fetch(`/api/day?date=${today()}`)
      .then((r) => (r.ok ? (r.json() as Promise<DayInfo>) : null))
      .then((d) => d && setDay(d))
      .catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    // Переключатель в шапке и панель — разные компоненты: включение модуля сообщается событием.
    window.addEventListener(PAYMENT_EVENT, refresh);
    return () => window.removeEventListener(PAYMENT_EVENT, refresh);
  }, [refresh]);

  const setPayment = useCallback(async (patch: Partial<Payment>) => {
    const r = await hostPost('/api/day/payment', { date: today(), ...patch });
    const payment = (await r.json()) as Payment;
    setDay((d) => (d ? { ...d, payment } : d));
    // Сбор показан в нескольких местах (строка между играми, окно «Игроки дня») — пусть перечитают.
    notifyDayChanged();
  }, []);

  return { day, refresh, setPayment };
}

/** Сумма сбора, число участников и доля с человека — одинаково в строке между играми и в окне «Игроки дня». */
function PaymentFields({
  day,
  current,
  setPayment,
  onError,
}: {
  day: DayInfo;
  current: readonly string[];
  setPayment: (patch: Partial<Payment>) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Участники дня — и добавленные в список игроков: они пришли и платят, даже если ещё не играли.
  const people = dayParticipants(day.players, [...current, ...day.roster.added]);
  const amount = day.payment.amount;

  const commit = () => {
    if (draft === null) return;
    const value = draft.trim() === '' ? null : Number(draft.replace(/\s/g, ''));
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
      onError('Сумма — целое число');
      return;
    }
    onError(null);
    setPayment({ amount: value })
      .then(() => setDraft(null))
      .catch((e: Error) => onError(e.message));
  };

  return (
    <>
      <label className="day-payment-amount">
        <span>Сумма</span>
        <input
          inputMode="numeric"
          value={draft ?? (amount === null ? '' : String(amount))}
          placeholder="сумма"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
      </label>
      <span className="day-payment-people" title={people.join(', ') || 'Пока никого'}>
        участников: <b>{people.length}</b>
      </span>
      <span className="day-payment-share">
        с человека: <b>{amount && people.length ? num(share(amount, people.length)) : '—'}</b>
      </span>
    </>
  );
}

/**
 * Сбор за игровой день (отключаемый модуль): ведущий вводит общую сумму, она делится поровну
 * на всех участников дня — сыгравших сегодня и тех, кто сейчас в игре. Число участников
 * растёт по ходу дня, доля пересчитывается сама. Строка видна между играми, пока сбор включён;
 * включают и настраивают его в окне «Игроки дня».
 */
export function DayPayment({ current, gameKey }: { current: readonly string[]; gameKey?: string | null }) {
  const { day, refresh, setPayment } = useDay();
  const [error, setError] = useState<string | null>(null);

  // Завершённая игра добавляет участников дня: перечитываем при смене игры.
  useEffect(refresh, [refresh, gameKey]);

  if (!day?.payment.enabled) return null;
  return (
    <section className="panel day-payment">
      <span className="day-payment-title">Сбор за день</span>
      <PaymentFields day={day} current={current} setPayment={setPayment} onError={setError} />
      {error && <span className="past-games-error small">{error}</span>}
    </section>
  );
}

/** Сбор за день в окне «Игроки дня»: переключатель и, когда включён, сумма и доля. */
export function DayPaymentBox({ current }: { current: readonly string[] }) {
  const { day, setPayment } = useDay();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!day) return null;
  const on = day.payment.enabled;
  const toggle = () => {
    setBusy(true);
    setError(null);
    setPayment({ enabled: !on })
      .catch((e: Error) => setError(`Не удалось ${on ? 'выключить' : 'включить'} сбор: ${e.message}`))
      .finally(() => setBusy(false));
  };
  return (
    <section className="day-payment-box">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        className="switch"
        disabled={busy}
        title="Общая сумма делится поровну на участников дня — сыгравших сегодня и добавленных в список"
        onClick={toggle}
      >
        <span className="switch-track" aria-hidden="true">
          <span className="switch-thumb" />
        </span>
        Сбор за день
      </button>
      {on && (
        <div className="day-payment">
          <PaymentFields day={day} current={current} setPayment={setPayment} onError={setError} />
        </div>
      )}
      {error && <p className="past-games-error small">{error}</p>}
    </section>
  );
}

/** Кнопка «Игроки · N» в шапке: N — участники дня (сыгравшие, текущая игра, добавленные в список). */
export function PlayersButton({
  current,
  gameKey,
  onClick,
}: {
  current: readonly string[];
  gameKey?: string | null;
  onClick: () => void;
}) {
  const { day, refresh } = useDay();
  useEffect(refresh, [refresh, gameKey]);
  const n = day ? dayParticipants(day.players, [...current, ...day.roster.added]).length : 0;
  return (
    <button
      type="button"
      className="small"
      title="Игроки дня: список, сбор за день и жеребьёвка по столам"
      onClick={onClick}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.4 3.5 5.2" />
      </svg>
      {n > 0 ? `Игроки · ${n}` : 'Игроки'}
    </button>
  );
}
