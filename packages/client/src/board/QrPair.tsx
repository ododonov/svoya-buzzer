import { wifiQrPayload, type Wifi } from '@svoya/shared';
import { useQr } from './useJoinLink';

/**
 * QR-коды подключения по порядку: сначала Wi-Fi сеть, потом игра — со стрелкой между ними.
 * Без Wi-Fi — только QR игры. Используется на пульте (компактно) и на табло (крупно).
 */
export function QrPair({
  wifi,
  link,
  variant,
  qrWidth,
}: {
  wifi: Wifi | null;
  link: string | null;
  variant: 'host' | 'board';
  /** Ширина картинки QR в пикселях при генерации (на экране размер задаёт CSS). */
  qrWidth: number;
}) {
  const wifiQr = useQr(wifi ? wifiQrPayload(wifi) : null, qrWidth);
  const gameQr = useQr(link, qrWidth);
  return (
    <div className={`qr-pair qr-pair-${variant}${wifi ? ' has-wifi' : ''}`}>
      {wifi && (
        <>
          <figure className="qr-step">
            <figcaption>
              <b>1.</b> Подключитесь к Wi-Fi
            </figcaption>
            {wifiQr ? <img className="qr-img" src={wifiQr} alt="QR-код Wi-Fi сети" /> : <div className="qr-img" />}
            <div className="qr-sub">{wifi.ssid}</div>
          </figure>
          <div className="qr-arrow" aria-hidden="true">
            →
          </div>
        </>
      )}
      <figure className="qr-step">
        <figcaption>
          {wifi && <b>2. </b>}
          {wifi ? 'Откройте игру' : 'Откройте игру и введите имя'}
        </figcaption>
        {gameQr ? (
          <img className="qr-img" src={gameQr} alt="QR-код для входа в игру" />
        ) : (
          <div className="qr-img qr-img-empty">Нет сети</div>
        )}
        {link && <div className="qr-sub qr-link">{link}</div>}
      </figure>
    </div>
  );
}
