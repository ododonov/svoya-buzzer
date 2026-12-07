import { z } from 'zod';

/**
 * Wi-Fi сети для QR-кода подключения. Пароль вводит ведущий перед игрой; он живёт
 * только в памяти сервера (для табло) и нигде не сохраняется.
 */
export const WifiSchema = z.object({
  /** Имя сети (SSID): до 32 байт, на практике — до 32 символов. */
  ssid: z.string().min(1).max(32),
  /** Пароль WPA/WPA2/WPA3: 8–63 символа; пустая строка — открытая сеть. */
  password: z.string().max(63),
});
export type Wifi = z.infer<typeof WifiSchema>;

/** Экранирование по формату ZXing: \ ; , " : предваряются обратной косой чертой. */
const esc = (s: string) => s.replace(/([\\;,":])/g, '\\$1');

/**
 * Строка для QR-кода «подключиться к Wi-Fi», которую понимают камеры iPhone (iOS 11+)
 * и Android (10+): `WIFI:T:WPA;S:<сеть>;P:<пароль>;;`.
 */
export function wifiQrPayload({ ssid, password }: Wifi): string {
  return password ? `WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;` : `WIFI:T:nopass;S:${esc(ssid)};;`;
}
