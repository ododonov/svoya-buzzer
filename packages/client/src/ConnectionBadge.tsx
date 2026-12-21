import { CLOCK_SYNC } from '@svoya/shared';
import type { ConnectionStatus } from './net/Connection';

const LABEL: Record<ConnectionStatus, string> = {
  connecting: 'Подключаемся…',
  open: 'На связи',
  closed: 'Нет связи',
};

/**
 * Связь пульта с сервером. На связи — только точка (пинг во всплывающей подсказке),
 * чтобы не занимать шапку; без связи — точка с подписью, чтобы это нельзя было не заметить.
 */
export function ConnectionBadge({ status, rtt }: { status: ConnectionStatus; rtt: number | null }) {
  const slow = rtt !== null && rtt > CLOCK_SYNC.highRttWarnMs;
  const title = status === 'open' && rtt !== null ? `${LABEL[status]} · пинг ${rtt.toFixed(1)} мс` : LABEL[status];
  return (
    <span className={`conn conn-${status}${slow ? ' conn-slow' : ''}`} title={title} role="status" aria-label={title}>
      <span className="conn-dot" aria-hidden="true" />
      {status !== 'open' && <span>{LABEL[status]}</span>}
    </span>
  );
}
