import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const serverPort = Number(process.env.SVOYA_PORT ?? 8080);

export default defineConfig({
  plugins: [react()],
  server: {
    // Слушаем все интерфейсы, чтобы телефоны в той же сети открывали /play.
    host: true,
    port: 5173,
    proxy: {
      // xfwd: сервер видит настоящий адрес телефона и не выдаёт ему токен ведущего.
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true, xfwd: true },
      '/api': { target: `http://localhost:${serverPort}`, xfwd: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
