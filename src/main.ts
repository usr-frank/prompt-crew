import './styles.css';
import { Game } from './game/Game';
import { showDesktopNoticeIfNeeded } from './ui/DesktopNotice';

const viewport = document.getElementById('viewport');
const hud = document.getElementById('hud');
if (!viewport || !hud) throw new Error('Missing #viewport or #hud in index.html');

const game = new Game(viewport, hud);
game.start();
showDesktopNoticeIfNeeded(hud);

// Dev-only debug handle (stripped from production builds): window.__promptCrew.debugAdvance(5)
if (import.meta.env.DEV) {
  (window as unknown as { __promptCrew: Game }).__promptCrew = game;
}
