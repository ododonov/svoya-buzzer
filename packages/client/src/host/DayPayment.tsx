import { useCallback, useEffect, useState } from 'react';
import { hostPost } from './api';

interface Payment {
  enabled: boolean;
  /** Общая сумма сбора за день, ₽; null — не задана. */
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

/** Доля с человека: сумма поровну на всех, с округлением вверх до рубля. */
export const share = (amount: number, people: number) => (people > 0 ? Math.ceil(amount / people) : 0);

const PAYMENT_EVENT = 'svoya-day-payment';

/** Сообщить панели сбора, что состав дня или настройки сбора изменились. */
export const notifyDayChanged = () => window.dispatchEvent(new Event(PAYMENT_EVENT));

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`;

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
  }, []);

  return { day, refresh, setPayment };
}

/**
 * Сбор за игровой день (отключаемый модуль): ведущий вводит общую сумму, она делится поровну
 * на всех участников дня — сыгравших сегодня и тех, кто сейчас в игре. Число участников
 * растёт по ходу дня, доля пересчитывается сама.
 */
export function DayPayment({ current, gameKey }: { current: readonly string[]; gameKey?: string | null }) {
  const { day, refresh, setPayment } = useDay();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Завершённая игра добавляет участников дня: перечитываем при смене игры.
  useEffect(refresh, [refresh, gameKey]);

  if (!day?.payment.enabled) return null;
  // Участники дня — и добавленные на жеребьёвке: они пришли и платят, даже если ещё не играли.
  const people = dayParticipants(day.players, [...current, ...day.roster.added]);
  const amount = day.payment.amount;

  const commit = () => {
    if (draft === null) return;
    const value = draft.trim() === '' ? null : Number(draft.replace(/\s/g, ''));
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
      setError('Сумма — целое число рублей');
      return;
    }
    setError(null);
    setPayment({ amount: value })
      .then(() => setDraft(null))
      .catch((e: Error) => setError(e.message));
  };

  return (
    <section className="panel day-payment">
      <label className="day-payment-amount">
        <span>Сбор за день</span>
        <input
          inputMode="numeric"
          value={draft ?? (amount === null ? '' : String(amount))}
          placeholder="сумма"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
        <span>₽</span>
      </label>
      <span className="day-payment-people" title={people.join(', ') || 'Пока никого'}>
        участников: <b>{people.length}</b>
      </span>
      <span className="day-payment-share">
        с человека: <b>{amount && people.length ? rub(share(amount, people.length)) : '—'}</b>
      </span>
      {error && <span className="past-games-error small">{error}</span>}
    </section>
  );
}

/** Переключатель модуля в шапке пульта. */
export function DayPaymentToggle() {
  const { day, setPayment } = useDay();
  if (!day) return null;
  const on = day.payment.enabled;
  return (
    <label className="day-payment-toggle" title="Сбор за день: общая сумма делится поровну на участников дня — сыгравших сегодня и добавленных на жеребьёвке">
      <input
        type="checkbox"
        checked={on}
        onChange={() => void setPayment({ enabled: !on }).then(notifyDayChanged)}
      />
      Сбор за день
    </label>
  );
}
