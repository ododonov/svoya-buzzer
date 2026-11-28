import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HostPage } from './pages/HostPage';
import { PlayerPage } from './pages/PlayerPage';
import './styles.css';

// Один бандл, два маршрута: /host — пульт ведущего, всё остальное — экран игрока.
const isHost = window.location.pathname.startsWith('/host');

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

createRoot(root).render(<StrictMode>{isHost ? <HostPage /> : <PlayerPage />}</StrictMode>);
