import { describe, expect, it } from 'vitest';
import { WifiSchema, wifiQrPayload } from './wifi';

describe('QR-код Wi-Fi', () => {
  it('сеть с паролем', () => {
    expect(wifiQrPayload({ ssid: 'Квиз', password: 'secret123' })).toBe('WIFI:T:WPA;S:Квиз;P:secret123;;');
  });

  it('открытая сеть без пароля', () => {
    expect(wifiQrPayload({ ssid: 'Cafe Free', password: '' })).toBe('WIFI:T:nopass;S:Cafe Free;;');
  });

  it('экранирует служебные символы', () => {
    expect(wifiQrPayload({ ssid: 'a;b,c', password: String.raw`p:q"r\s` })).toBe(String.raw`WIFI:T:WPA;S:a\;b\,c;P:p\:q\"r\\s;;`);
  });

  it('ограничивает длину имени сети и пароля', () => {
    expect(WifiSchema.safeParse({ ssid: '', password: '' }).success).toBe(false);
    expect(WifiSchema.safeParse({ ssid: 'x'.repeat(33), password: '' }).success).toBe(false);
    expect(WifiSchema.safeParse({ ssid: 'x', password: 'p'.repeat(64) }).success).toBe(false);
  });
});
