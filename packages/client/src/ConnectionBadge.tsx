import { CLOCK_SYNC } from '@svoya/shared';
import type { ConnectionStatus } from './net/Connection';

const LABEL: Record<ConnectionStatus, string> = {
  connecting: 'Подключаемся…',
  open: 'На связи',
  closed: 'Нет связи',
};

export function ConnectionBadge({ status, rtt }: { status: ConnectionStatus; rtt: number | null }) {
  const slow = rtt !== null && rtt > CLOCK_SYNC.highRttWarnMs;
  return (
    <div className={`badge badge-${status}${slow ? ' badge-slow' : ''}`}>
      {LABEL[status]}
      {status === 'open' && rtt !== null && <span> · пинг {rtt.toFixed(1)} мс</span>}
    </div>
  );
}
