import { join } from 'node:path';
import { DEFAULT_PORT } from '@svoya/shared';
import { createApp } from './app';
import { lanAddresses } from './network';
import { Storage } from './storage';

// Своя переменная, а не PORT: PORT часто выставляют чужие инструменты (dev-серверы, превью).
const port = Number(process.env.SVOYA_PORT ?? DEFAULT_PORT);
// Данные лежат в папке data рядом с местом запуска (раздел 9).
const dataDir = process.env.SVOYA_DATA_DIR ?? join(process.cwd(), 'data');
const dbFile = join(dataDir, 'svoya.db');

const storage = new Storage(dbFile);
const app = createApp({ storage, log: (msg) => console.log(msg) });

app.server.listen(port, '0.0.0.0', () => {
  console.log(`Сервер запущен на порту ${port}, данные: ${dbFile}`);
  console.log(`  пульт ведущего: http://localhost:${port}/host`);
  for (const { name, address } of lanAddresses()) {
    console.log(`  игроки (${name}): http://${address}:${port}/play`);
  }
});

const shutdown = () => {
  app
    .close()
    .catch(() => {})
    .finally(() => {
      storage.close();
      process.exit(0);
    });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
