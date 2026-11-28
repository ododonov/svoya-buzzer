# svoya-buzzer

Кнопочная система для очных игр «Своя игра»: игроки жмут кнопку на смартфоне,
сервер на ноутбуке ведущего честно определяет первого и ведёт счёт.

Техническое задание: [ТЗ: кнопочная система для «Своей игры»](https://claude.ai/artifact/HoWiYmjswjRx9wWao2raoD).

## Структура

```
packages/
  shared/   # zod-схемы сообщений, типы состояния, константы
  server/   # GameEngine, ClockSync, WebSocket-шлюз, Storage, HTTP
  client/   # React: страницы /host и /play
docs/       # заметки по проекту
```

## Требования

Node.js 22 или новее.

## Команды

```powershell
npm install        # установить зависимости
npm run dev        # сервер на :8080 и Vite на :5173
npm test           # автотесты (Vitest)
npm run typecheck  # проверка типов во всех пакетах
```

В режиме разработки:

- пульт ведущего: http://localhost:5173/host
- экран игрока: http://<IP ноутбука>:5173/play
