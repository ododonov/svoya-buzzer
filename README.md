# svoya-buzzer

Кнопочная система для очных игр «Своя игра»: игроки жмут кнопку на смартфоне,
сервер на ноутбуке ведущего честно определяет первого и ведёт счёт.

Техническое задание: [ТЗ: кнопочная система для «Своей игры»](https://claude.ai/artifact/HoWiYmjswjRx9wWao2raoD).
Инструкция для ведущего: [docs/first-run.md](docs/first-run.md).
Идеи и планы следующих версий: [План развития](https://claude.ai/artifact/LurweaYcVKXqxKxcG771bm).

## Для ведущего

Нужен только файл `svoya-buzzer.exe` (Windows, без установки; интернет — только для выгрузки в общий рейтинг).

**Скачать последнюю версию:**
[svoya-buzzer.exe](https://github.com/ododonov/svoya-buzzer/releases/latest/download/svoya-buzzer.exe)
· [все версии](https://github.com/ododonov/svoya-buzzer/releases)
— вход в GitHub не нужен. Следующие версии ставятся кнопкой «Обновить» на пульте.

Запустите файл — откроется пульт в браузере. Подробности, брандмауэр и сеть — в
[инструкции первого запуска](docs/first-run.md).

## Структура

```
packages/
  shared/   # zod-схемы сообщений, типы состояния, синхронизация часов
  server/   # GameEngine, WebSocket-шлюз, хранилище SQLite, HTTP, раздача фронтенда
  client/   # React: пульт ведущего /host, экран игрока /play, табло /board
scripts/    # сборка exe
docs/       # инструкция, заметки по реализации
```

## Разработка

Нужен Node.js 22.13 или новее; для сборки exe — 25.5 или новее (`node --build-sea`).

```powershell
npm ci             # установить зависимости
npm run dev        # сервер на :8080 и Vite на :5173 с горячей перезагрузкой
npm test           # автотесты (Vitest)
npm run typecheck  # проверка типов во всех пакетах
npm run build      # собрать фронтенд
npm start          # сервер, раздающий собранный фронтенд, на :8080
npm run build:exe  # release/svoya-buzzer.exe
npm run smoke:exe  # пробный запуск собранного exe: страницы, игра, перезапуск
```

В режиме разработки пульт — http://localhost:5173/host, экран игрока —
http://<IP ноутбука>:5173/play.

### Выпуск версии

Поднимите `version` во всех `package.json` (корень и `packages/*`; пульт показывает и сравнивает
с релизом версию из `packages/server/package.json`), закоммитьте и поставьте тег `vX.Y.Z` — GitHub Actions
прогонит проверки, соберёт exe, запустит его на пробу и опубликует релиз. Если тег не совпадает с версией
или exe не работает, релиза не будет. Собрать и проверить exe без релиза: Actions → Release → Run workflow
([.github/workflows/release.yml](.github/workflows/release.yml)):

```powershell
git tag v0.2.0
git push origin v0.2.0
```

Переменные окружения сервера: `SVOYA_PORT` (порт, 8080), `SVOYA_HOST` (адрес, `0.0.0.0`),
`SVOYA_DATA_DIR` (папка данных), `SVOYA_NO_BROWSER=1` (не открывать браузер при запуске exe).
