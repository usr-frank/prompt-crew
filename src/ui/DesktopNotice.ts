/** Below this viewport width the HUD and camera framing stop fitting comfortably. */
const MIN_WIDTH = 960;
const DISMISS_KEY = 'prompt-crew:desktop-notice-dismissed';

/**
 * prompt-crew is desktop-first (widescreen, WASD + mouse aim + number-key exploits).
 * On touch-only devices or very narrow windows, show a dismissible notice instead of
 * silently presenting controls the player can't use.
 */
export function showDesktopNoticeIfNeeded(root: HTMLElement): void {
  const touchOnly = window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
  const narrow = window.innerWidth < MIN_WIDTH;
  if (!touchOnly && !narrow) return;
  if (sessionStorage.getItem(DISMISS_KEY)) return;

  const overlay = document.createElement('div');
  overlay.className = 'desktop-notice';
  overlay.innerHTML = `
    <div class="desktop-notice-card">
      <div class="desktop-notice-title">Desktop-first build</div>
      <p>prompt-crew is built for a widescreen (16:9) display with a keyboard and mouse:
      <b>WASD</b> to move, <b>mouse</b> to aim, <b>1–3</b> to fire Prompt Exploits.</p>
      <p class="desktop-notice-sub">${touchOnly ? 'Touch controls aren’t supported yet.' : 'Widen the window for the intended framing.'}</p>
      <button type="button">Continue anyway</button>
    </div>`;
  overlay.querySelector('button')!.addEventListener('click', () => {
    sessionStorage.setItem(DISMISS_KEY, '1');
    overlay.remove();
  });
  root.appendChild(overlay);
}
