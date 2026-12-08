import { GameAudio } from '../audio/GameAudio';
import { CameraRig } from '../engine/CameraRig';
import { Engine, SIM_STEP } from '../engine/Engine';
import { Input } from '../engine/Input';
import { Projectiles } from '../combat/Projectiles';
import { ExploitManager, createLoadout } from '../exploits';
import { Effects } from '../fx/Effects';
import { Player } from '../player/Player';
import { Pedestrians } from '../peds/Pedestrians';
import { Police } from '../police/Police';
import { HUD } from '../ui/HUD';
import { Driving } from '../vehicles/Driving';
import { Traffic } from '../vehicles/Traffic';
import { City } from '../world/City';
import { createCrewTag, createRivalTag, type Tag } from '../world/Decals';
import { Lighting } from '../world/Lighting';
import { TimeOfDay } from '../world/TimeOfDay';
import { PropSystem } from '../world/Props';
import { Signals } from '../world/Signals';
import { dressStreets } from '../world/StreetDressing';
import type { GameContext } from './context';
import { Heat } from './Heat';

/**
 * Wires every system together and drives them from the engine loop.
 * Simulation order per fixed step: input → player → exploits → traffic → props → peds → police → projectiles → heat.
 */
export class Game {
  private readonly engine: Engine;
  private readonly ctx: GameContext;
  private readonly lighting: Lighting;
  private readonly exploits: ExploitManager;
  private readonly hud: HUD;
  private readonly tags: Tag[];

  constructor(viewport: HTMLElement, hudRoot: HTMLElement) {
    this.engine = new Engine(viewport);
    const { scene, camera } = this.engine;

    this.lighting = new Lighting(scene);
    const city = new City(scene);
    this.tags = [createCrewTag(scene), createRivalTag(scene)];
    const signals = new Signals(scene);
    const props = new PropSystem(scene, [...city.colliders, ...signals.colliders]);
    dressStreets(scene, city, signals, props);
    const traffic = new Traffic(scene);
    const peds = new Pedestrians(scene);
    const police = new Police(scene);
    const player = new Player(scene);
    const fx = new Effects(scene);
    const audio = new GameAudio();
    fx.onExplosion = (pos, scale) => audio.play('explosion', pos, scale);
    const cameraRig = new CameraRig(camera);

    this.ctx = {
      scene,
      input: new Input(this.engine.canvas),
      cameraRig,
      city,
      signals,
      props,
      traffic,
      peds,
      police,
      player,
      projectiles: new Projectiles(scene),
      fx,
      heat: new Heat(),
      clock: new TimeOfDay(scene, this.engine, this.lighting, city),
      driving: new Driving(),
      audio,
      stats: { propsWrecked: 0, carsWrecked: 0, exploitsFired: 0, pedsStunned: 0, cruisersWrecked: 0, score: 0 },
      time: 0,
    };

    this.exploits = new ExploitManager(createLoadout(scene));
    this.hud = new HUD(hudRoot, this.exploits, this.ctx);
    this.ctx.clock.setHour(this.ctx.clock.hour, this.ctx);
    peds.populate(this.ctx);
    peds.onAlert = (pos, kind) => traffic.alert(pos, kind, this.ctx);
    cameraRig.snapTo(player.pos);
  }

  start(): void {
    this.engine.start(
      (dt) => this.step(dt),
      (dt) => this.frame(dt),
    );
  }

  /**
   * Dev/debug: advance the simulation by `seconds` immediately (fixed steps), then run one
   * render-frame update. Exposed on `window.__promptCrew` in dev builds only.
   */
  debugAdvance(seconds: number): void {
    const steps = Math.round(seconds / SIM_STEP);
    for (let i = 0; i < steps; i++) this.step(SIM_STEP);
    this.frame(SIM_STEP);
  }

  /** Dev/debug: read-only access to the live context. */
  get debugContext(): GameContext {
    return this.ctx;
  }

  private step(dt: number): void {
    const ctx = this.ctx;
    ctx.time += dt;
    ctx.driving.update(dt, ctx);
    ctx.player.step(dt, ctx, this.engine.camera);
    this.exploits.step(dt, ctx);
    ctx.signals.update(dt);
    ctx.traffic.update(dt, ctx);
    ctx.props.update(dt, ctx);
    ctx.peds.update(dt, ctx);
    ctx.police.update(dt, ctx);
    ctx.projectiles.update(dt, ctx);
    ctx.heat.update(dt);
    ctx.clock.update(dt, ctx);
    ctx.audio.update(dt, ctx);
    ctx.input.endStep();
  }

  private frame(dt: number): void {
    const ctx = this.ctx;
    ctx.player.animate(dt, ctx.time);
    ctx.peds.render(ctx.time);
    ctx.fx.update(dt);
    for (const tag of this.tags) tag.update(ctx.time);
    const car = ctx.driving.car;
    if (car) {
      // Look where the vehicle is heading, further ahead the faster it goes.
      ctx.cameraRig.update(dt, ctx.player.pos, car.forward, 4 + Math.min(10, Math.abs(car.speed) * 0.4));
    } else {
      ctx.cameraRig.update(dt, ctx.player.pos, ctx.player.aimDir);
    }
    this.lighting.follow(ctx.player.pos);
    this.hud.update(dt);
  }
}
