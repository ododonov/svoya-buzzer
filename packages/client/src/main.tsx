import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardPage } from './pages/BoardPage';
import { HostPage } from './pages/HostPage';
import { PlayerPage } from './pages/PlayerPage';
import './styles.css';
import './board.css';

// Один бандл, три маршрута: /host — пульт, /board — табло для проектора, всё остальное — экран игрока.
const path = window.location.pathname;
const Page = path.startsWith('/host') ? HostPage : path.startsWith('/board') ? BoardPage : PlayerPage;

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

createRoot(root).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
