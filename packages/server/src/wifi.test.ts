import { describe, expect, it } from 'vitest';
import { parseNetshInterfaces } from './wifi';

describe('netsh wlan show interfaces', () => {
  it('английская Windows', () => {
    const out = `
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Intel(R) Wi-Fi 6 AX201 160MHz
    GUID                   : 0a1b2c3d-0000-0000-0000-000000000000
    Physical address       : aa:bb:cc:dd:ee:ff
    State                  : connected
    SSID                   : Quiz Night
    AP BSSID               : 11:22:33:44:55:66
    Radio type             : 802.11ax
`;
    expect(parseNetshInterfaces(out)).toEqual([{ name: 'Wi-Fi', ssid: 'Quiz Night' }]);
  });

  it('русская Windows, два адаптера, второй не подключён', () => {
    const out = `
В системе есть 2 интерфейса:

    Имя                    : Беспроводная сеть
    Описание               : Intel(R) Wi-Fi 6
    Физический адрес       : aa:bb:cc:dd:ee:ff
    Состояние              : подключено
    SSID                   : Дом
    BSSID                  : 11:22:33:44:55:66

    Имя                    : Беспроводная сеть 2
    Описание               : USB Wi-Fi
    Состояние              : отключено
`;
    expect(parseNetshInterfaces(out)).toEqual([
      { name: 'Беспроводная сеть', ssid: 'Дом' },
      { name: 'Беспроводная сеть 2', ssid: null },
    ]);
  });

  it('пустой вывод (нет Wi-Fi адаптера)', () => {
    expect(parseNetshInterfaces('')).toEqual([]);
  });
});
