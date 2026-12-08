import type { ExploitManager, ExploitSlot } from '../exploits';
import type { GameContext } from '../game/context';

const TYPE_SPEED = 85; // chars per second
const CONSOLE_HOLD = 3.2; // seconds the console stays after typing finishes

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: HTMLElement, text?: string) {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

interface CardRefs {
  root: HTMLElement;
  key: HTMLElement;
  cooldown: HTMLElement;
  active: HTMLElement;
  lastLabel: string;
}

/**
 * DOM HUD: brand tag, prompt console, heat meter, dash pips, chaos score and the
 * Prompt Exploit bar. Updated once per rendered frame; only touches cheap style props.
 */
export class HUD {
  private readonly cards: CardRefs[] = [];
  private readonly heatPips: HTMLElement[] = [];
  private readonly heatLabel: HTMLElement;
  private readonly heatPanel: HTMLElement;
  private readonly dashPips: HTMLElement[] = [];
  private readonly overTag: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly hpTitle: HTMLElement;
  private readonly prompt: HTMLElement;
  private promptShown = '';
  private readonly hpPanel: HTMLElement;
  private readonly hurt: HTMLElement;
  private readonly busted: HTMLElement;
  private readonly scoreValue: HTMLElement;
  private readonly scoreDetail: HTMLElement;
  private readonly console: HTMLElement;
  private readonly consoleText: HTMLElement;
  private readonly consoleStatus: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly clock: HTMLElement;
  private clockShown = '';

  private typing = '';
  private typed = 0;
  private consoleTimer = 0;
  private pendingStatus = '';
  private shownScore = 0;
  private hintTimer = 12;

  constructor(root: HTMLElement, private readonly exploits: ExploitManager, private readonly ctx: GameContext) {
    // Brand.
    const brand = el('div', 'panel brand', root);
    el('div', 'brand-mark', brand, '>_');
    const bt = el('div', 'brand-text', brand);
    el('div', 'brand-title', bt, 'PROMPT CREW');
    el('div', 'brand-sub', bt, 'Sector 7 · Halcyon & 5th');
    this.clock = el('div', 'brand-clock', brand);

    // Prompt console.
    this.console = el('div', 'console', root);
    const line = el('div', 'console-line', this.console);
    el('span', 'console-host', line, 'crew@grid');
    el('span', 'console-sep', line, ' ~ % ');
    this.consoleText = el('span', 'console-text', line);
    el('span', 'caret', line);
    this.consoleStatus = el('div', 'console-status', this.console);

    // Heat.
    this.heatPanel = el('div', 'panel heat', root);
    const hh = el('div', 'heat-head', this.heatPanel);
    el('span', 'heat-title', hh, 'HEAT');
    this.heatLabel = el('span', 'heat-label', hh);
    const pips = el('div', 'heat-pips', this.heatPanel);
    for (let i = 0; i < 5; i++) this.heatPips.push(el('div', 'heat-pip', el('div', 'heat-pip-track', pips)));

    // Dash + status.
    const status = el('div', 'panel status', root);
    el('div', 'status-title', status, 'DASH');
    const dp = el('div', 'dash-pips', status);
    for (let i = 0; i < 2; i++) this.dashPips.push(el('div', 'dash-pip', dp));
    this.overTag = el('div', 'over-tag', status, 'OVERCHARGED');
    this.hpPanel = status;
    this.hpTitle = el('div', 'status-title hp-title', status, 'HEALTH');
    this.hpFill = el('div', 'hp-fill', el('div', 'hp-track', status));

    // Context prompt: hijack target / driving controls.
    this.prompt = el('div', 'context-prompt', root);

    // Damage vignette and the busted banner.
    this.hurt = el('div', 'hurt-vignette', root);
    this.busted = el('div', 'busted', root);
    el('div', 'busted-title', this.busted, 'BUSTED');
    el('div', 'busted-sub', this.busted, 'fined 500 · heat cleared · back to the safehouse');

    // Score.
    const score = el('div', 'panel score', root);
    el('div', 'score-title', score, 'CHAOS');
    this.scoreValue = el('div', 'score-value', score, '0');
    this.scoreDetail = el('div', 'score-detail', score);

    // Exploit bar.
    const bar = el('div', 'exploit-bar', root);
    el('div', 'exploit-bar-title', bar, 'PROMPT EXPLOITS');
    const row = el('div', 'exploit-row', bar);
    exploits.slots.forEach((slot, i) => {
      const card = el('button', 'exploit', row);
      card.type = 'button';
      card.style.setProperty('--accent', slot.exploit.accent);
      card.title = `“${slot.exploit.prompt}”`;
      const key = el('div', 'exploit-key', card, slot.keyLabel);
      const body = el('div', 'exploit-body', card);
      el('div', 'exploit-name', body, slot.exploit.name);
      el('div', 'exploit-id', body, slot.exploit.id);
      const cooldown = el('div', 'exploit-cd', card);
      const active = el('div', 'exploit-active', card);
      card.addEventListener('click', () => exploits.trigger(i, ctx));
      this.cards.push({ root: card, key, cooldown, active, lastLabel: slot.keyLabel });
    });

    this.hint = el('div', 'hint', root);
    this.hint.innerHTML =
      '<b>WASD</b> move · <b>Shift</b>/<b>Space</b> dash · <b>Mouse</b> aim · <b>Hold click</b> fire · <b>1–3</b> prompt exploits · <b>E</b> hijack · <b>T</b> skip time · <b>M</b> mute';

    exploits.onActivate = (slot) => this.showPrompt(slot);
    exploits.onDenied = (slot) => this.deny(slot);
  }

  private showPrompt(slot: ExploitSlot): void {
    const { exploit } = slot;
    this.typing = exploit.prompt;
    this.typed = 0;
    this.consoleText.textContent = '';
    this.consoleStatus.textContent = '';
    this.pendingStatus = `✓ executed ${exploit.id}${exploit.duration > 0 ? ` · ${exploit.duration.toFixed(0)}s` : ''} · heat +${exploit.heat}`;
    this.console.style.setProperty('--accent', exploit.accent);
    this.console.classList.add('visible');
    this.consoleTimer = this.typing.length / TYPE_SPEED + CONSOLE_HOLD;
    const card = this.cards[this.exploits.slots.indexOf(slot)];
    card?.root.classList.remove('fired');
    void card?.root.offsetWidth; // restart animation
    card?.root.classList.add('fired');
    this.hintTimer = Math.min(this.hintTimer, 2);
  }

  private deny(slot: ExploitSlot): void {
    const card = this.cards[this.exploits.slots.indexOf(slot)];
    if (!card) return;
    card.root.classList.remove('denied');
    void card.root.offsetWidth;
    card.root.classList.add('denied');
  }

  update(dt: number): void {
    const { ctx } = this;

    // Console typing.
    if (this.consoleTimer > 0) {
      this.consoleTimer -= dt;
      if (this.typed < this.typing.length) {
        this.typed = Math.min(this.typing.length, this.typed + TYPE_SPEED * dt);
        this.consoleText.textContent = this.typing.slice(0, Math.floor(this.typed));
        if (this.typed >= this.typing.length) this.consoleStatus.textContent = this.pendingStatus;
      }
      if (this.consoleTimer <= 0) this.console.classList.remove('visible');
    }

    // Exploit cards.
    this.exploits.slots.forEach((slot, i) => {
      const c = this.cards[i]!;
      const cd = slot.cooldownLeft / slot.exploit.cooldown;
      c.cooldown.style.transform = `scaleX(${cd})`;
      c.root.classList.toggle('ready', slot.cooldownLeft <= 0);
      c.root.classList.toggle('active', slot.activeLeft > 0);
      c.active.style.transform = `scaleX(${slot.exploit.duration > 0 ? slot.activeLeft / slot.exploit.duration : 0})`;
      // The key badge doubles as the cooldown countdown.
      const label = slot.cooldownLeft > 0 ? String(Math.ceil(slot.cooldownLeft)) : slot.keyLabel;
      if (label !== c.lastLabel) {
        c.key.textContent = label;
        c.lastLabel = label;
      }
    });

    // Clock.
    const text = `${ctx.clock.clockText} · ${ctx.clock.label}`;
    if (text !== this.clockShown) {
      this.clock.textContent = text;
      this.clockShown = text;
    }

    // Heat.
    const level = ctx.heat.level;
    this.heatPips.forEach((p, i) => {
      const fill = i < level ? 1 : i === level ? ctx.heat.levelProgress : 0;
      p.style.transform = `scaleX(${fill})`;
    });
    this.heatLabel.textContent = ctx.heat.label;
    this.heatPanel.dataset.level = String(level);

    // Dash + overcharge.
    const { player } = ctx;
    this.dashPips.forEach((p, i) => p.classList.toggle('full', i < player.dashCharges));
    this.overTag.classList.toggle('visible', player.overcharged);
    // Health: the crew's, or the vehicle's while driving.
    const ride = ctx.driving.car;
    const frac = ride ? Math.max(0, ride.hp) / ride.arch.hp : Math.max(0, player.hp) / 100;
    const title = ride ? `${ride.arch.label.toUpperCase()} · ${Math.round(Math.abs(ride.speed) * 3.6)} KM/H` : 'HEALTH';
    if (title !== this.hpTitle.textContent) this.hpTitle.textContent = title;
    this.hpFill.style.transform = `scaleX(${frac})`;
    this.hpPanel.classList.toggle('hp-low', frac < 0.35);

    // Prompt.
    let promptHtml = '';
    if (ride) {
      const toggle = ride.visual.bars ? 'siren' : 'horn';
      promptHtml = `<b>E</b> exit · <b>Q</b> ${toggle} · <b>Space</b> handbrake`;
    } else if (ctx.driving.target) {
      promptHtml = `<b>E</b> hijack ${ctx.driving.target.arch.label.toLowerCase()}`;
    }
    if (promptHtml !== this.promptShown) {
      this.promptShown = promptHtml;
      this.prompt.innerHTML = promptHtml;
      this.prompt.classList.toggle('visible', promptHtml !== '');
    }
    this.hurt.style.opacity = String(Math.min(1, Math.max(0, player.hurtFlash) * 2.2 + (player.hp < 35 ? 0.35 : 0)));
    this.busted.classList.toggle('visible', ctx.police.bustedTimer > 0);

    // Score (count-up).
    this.shownScore += (ctx.stats.score - this.shownScore) * Math.min(1, dt * 8);
    this.scoreValue.textContent = Math.round(this.shownScore).toLocaleString('en-US');
    this.scoreDetail.textContent = `${ctx.stats.propsWrecked} props · ${ctx.stats.carsWrecked} cars · ${ctx.stats.exploitsFired} exploits · ${ctx.stats.cruisersWrecked} cruisers`;

    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) this.hint.classList.add('hidden');
    }
  }
}
