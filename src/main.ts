import './styles.css';
import { Game } from './game/Game';
import { showDesktopNoticeIfNeeded } from './ui/DesktopNotice';
import { loadPedAssets } from './peds/pedModel';
import { loadCarModel } from './vehicles/carModel';
import { loadArtAssets } from './world/ArtAssets';
import { loadDecalTextures } from './world/Decals';
import { loadPosterTextures } from './world/Posters';
import { loadStreetKit } from './world/StreetKit';

const viewport = document.getElementById('viewport');
const hud = document.getElementById('hud');
if (!viewport || !hud) throw new Error('Missing #viewport or #hud in index.html');

// Preload binary assets before the world is built (Car clones the loaded model).
await Promise.all([loadCarModel(), loadDecalTextures(), loadPosterTextures(), loadPedAssets(), loadStreetKit(), loadArtAssets()]);

const game = new Game(viewport, hud);
game.start();
showDesktopNoticeIfNeeded(hud);

// Dev-only debug handle (stripped from production builds): window.__promptCrew.debugAdvance(5)
if (import.meta.env.DEV) {
  (window as unknown as { __promptCrew: Game }).__promptCrew = game;
}
