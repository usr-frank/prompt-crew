# CLAUDE.md — prompt-crew

Guidance for Claude Code (and humans) working in this repository.

## Game vision

**prompt-crew** is an open-world, action-packed, top-down 2.5D crime & chaos sandbox for a modern
audience. You play a member of a street gang of *vibe coders*: running heists, hijacking vehicles,
fighting rival crews and tactical units — and firing live natural-language **Prompt Exploits**
mid-action to bend the city itself (signal grids, drones, traffic, weapons).

**Target Platform: Desktop-first (16:9 / widescreen viewport, WASD movement, mouse-cursor aiming,
number-key Prompt Exploit hotkeys).**

- Camera framing is designed for 16:9 (`DESIGN_ASPECT` in `engine/Engine.ts`). Narrower windows
  widen the vertical FOV to keep the 16:9 horizontal playfield; ultrawide reveals more street.
- Controls: `WASD`/arrows move · `Shift`/`Space` dash · mouse cursor aims · hold left click fires ·
  `1`–`3` (number row or numpad) fire Prompt Exploits. Exploit cards are also clickable.
  `E`/`F` hijack the nearest vehicle (and exit) · while driving `W`/`S` throttle/brake, `A`/`D` steer, `Space`
  handbrake, `Q` siren/horn · `T` skips 3 hours of the day · `M` mutes audio.
- Touch-only devices and windows under 960 px wide get a dismissible "desktop-first" notice
  (`ui/DesktopNotice.ts`). Don't add touch/gamepad-only mechanics without a desktop equivalent.

Tone: sleek, kinetic, a little absurd. **Zero retro nostalgia** — no pixel art, no CRT filters, no
chiptune. Think modern premium indie: clean geometry, readable silhouettes, tactile light.

### Visual direction (2.5D)

- Real 3D scene (Three.js) viewed from an **angled top-down camera** (narrow FOV, ~55° pitch) that
  follows the player with light look-ahead toward the aim direction.
- Extruded, chunky city geometry: buildings are boxes with procedural window facades, neon trims,
  rooftop clutter. Readability from above beats realism.
- **Lighting carries the mood**: one low directional "dusk" key light with soft dynamic shadows,
  cool hemisphere fill, warm street-lamp point lights, emissive signage, and bloom for neon/HDR FX.
- Feedback is physical: camera shake, hit flashes, debris that bounces, rings/shockwaves on the
  ground, light flashes on explosions.
- UI is a glassy, minimal HUD in the DOM (not in-canvas): system font stack, crisp edges, accent
  colors per exploit. No skeuomorphic or retro styling.

### Core loop

1. **Street crime** — move, dash, shoot, smash props, wreck vehicles, (later) hijack cars and run heists.
2. **Prompt Exploits** — quick-trigger slots (`1`–`3` now, more later). Each is a natural-language
   "prompt" that executes a city-scale effect with a cooldown, e.g.:
   - `gridlock.pulse` — locks every signal red, freezes traffic, sends a pulse through the grid.
   - `drone.rogue` — deploys a hijacked drone that hunts nearby targets with shockwaves.
   - `weapon.overcharge` — overclocks the sidearm (fire rate, damage, piercing) for a few seconds.
3. **Heat escalation** — crimes and exploits raise Heat (0–5). Heat decays when you lay low.
   Higher Heat will spawn patrols → tactical units → drone grids → lockdowns (not yet implemented).

Every new system should feed this loop: give the player something to break, a prompt to twist it,
and a consequence that escalates.

## Tech stack & conventions

- **Vite** (dev server + build), **TypeScript** (strict, `noEmit`, type-checked in `npm run build`),
  **Three.js** for rendering (post-processing via `three/addons`).
- No framework for UI — plain DOM + CSS in `src/ui/`.
- Simulation runs on a **fixed 120 Hz step** (`engine/Engine.ts`); rendering is per animation frame.
  Movement is velocity/acceleration based with simple AABB/circle collisions (`engine/collision.ts`)
  so a real physics engine (e.g. Rapier) can be dropped in later without rewriting gameplay.
- World units are meters. `y` is up. The ground plane is `y = 0`; sidewalks sit at `y = 0.2`.

### `src/` layout

```
src/
  main.ts              entry point: boots Engine + Game
  styles.css           global + HUD styles
  engine/              renderer, post-processing, game loop, input, camera rig, collision math
  world/               city layout constants, city block builder, procedural textures,
                       destructible props, traffic signals
  audio/               GameAudio (Web Audio engine, beds, sirens, engine) + synth.ts one-shot recipes
  vehicles/            vehicle classes (GLB cars + procedural trucks/buses/bikes), traffic AI, emergency dispatch,
                       hijack + driving (Driving.ts)
  sim/                 trafficConfig.ts (archetypes, personalities, AI timing), timeOfDayConfig.ts (clock keyframes, density),
                       audioConfig.ts (levels, falloff, cooldowns)
  peds/                pedestrians: sidewalk network, crossings, reactions, instanced rendering
  police/              Heat-driven police cruisers (dispatch, pursuit, gunfire, busted)
  player/              player controller (movement, dash, aiming, firing)
  combat/              projectiles and damage helpers
  fx/                  particles, ground rings/shockwaves, light flashes
  exploits/            Prompt Exploit definitions + manager (one file per exploit)
  game/                Game orchestrator, shared GameContext type, heat system
  ui/                  DOM HUD (exploit bar, heat meter, prompt console)
```

Rules of thumb:

- Systems talk through the shared `GameContext` (`game/context.ts`); import it with `import type` to
  avoid circular runtime imports.
- Keep modules focused; a new exploit = a new file in `src/exploits/` implementing `PromptExploit`,
  registered in `exploits/index.ts`.
- Reuse geometries/materials; prefer pooled/instanced meshes for anything spawned at runtime.
- No allocations in hot loops where avoidable (reuse scratch `Vector3`s).
- Keep gameplay tunables as named constants at the top of the file that owns them.

### Commands

```bash
npm install        # install deps
npm run dev        # dev server with HMR (http://localhost:5173)
npm run build      # type-check (tsc) + production build into dist/
npm run preview    # serve the production build
npm run typecheck  # type-check only
```

Run `npm run build` before committing — it must pass with zero TypeScript errors.

Debugging: in dev builds the game is exposed as `window.__promptCrew`. `debugAdvance(seconds)`
fast-forwards the fixed-step simulation (handy when the tab is throttled or for scripted checks),
and `debugContext` gives read access to the live `GameContext`.

## Asset pipeline (Blender, headless)

Assets are built procedurally by Python scripts and exported as GLB for Three.js — no GUI or
live connection needed.

```bash
npm run assets            # rebuild every asset → public/models/<name>.glb (+ preview PNG)
npm run assets:preview    # same, low-sample half-size renders (fast)
npm run assets:peds       # modular pedestrian parts → public/models/pedestrian_parts.glb (+ lineup render)
npm run assets:street     # street kit → public/models/street_kit.glb (+ street_kit.png preview)
npm run blender:mcp        # open Blender with the live MCP bridge on localhost:9876 (optional)
```

- Script: `tools/blender/build_assets.py`. Add an asset by writing a builder returning its parts
  and registering it in `ASSETS`. Materials live in the `MATERIALS` table (Principled BSDF only;
  procedural node materials do not survive glTF).
- Output conventions: meters, +Y up, vehicle length along +Z (matches `vehicles/Car.ts`).
- Preview renders go to `tools/blender/renders/` (gitignored). **Look at the PNG after every change.**
- Blender 5.x: don't set `material.use_nodes`; Cycles runs on the Apple GPU via Metal.
- Blender/Unity MCP live connections are optional extras (`npm run blender:mcp`); the headless commands above
  are the supported path. Unity isn't part of this web game's pipeline.

### Street kit (Blender → instanced)

`tools/blender/build_street.py` builds the modular street kit: modern street lamp, bollard, planted low-poly
tree, bench, projecting neon blade sign, rooftop AC unit / vent / water tank / antenna, and a one-floor fire
escape module. Each piece is exported as one object **per material** named `<piece>__<material>`, origin at
its base (or wall mount), local +Z = toward the street.

- `world/StreetKit.ts` loads it and builds **one InstancedMesh per (piece, material)**: the whole kit is ~30
  draw calls, casts real shadows, and cost ~5% of GPU frame time when measured. `kit_glow_lamp` / `kit_neon` /
  `kit_band` / `kit_beacon` become bloom-friendly basic materials registered with `City.registerGlow`, so they
  follow the day/night cycle and the gridlock pulse; `kit_neon` is tinted per instance.
- `world/StreetDressing.ts` places it (seeded): the Blender lamp replaces the 8 hero lamp posts (which keep
  their real lights) plus extra lamps with fake additive light pools, corner bollards, trees, benches, blade
  signs near facade ends, fire escapes on camera-facing (+Z) walls, rooftop clutter. It avoids props, posters
  (`City.posters`), bus stops, signals and existing roof boxes (`City.roofClutter`). Ground pieces add colliders
  to `city.colliders` and `city.poles`; pedestrians look 3 m ahead and sidestep them (`Pedestrians.sidestep`).
- Key-light shadows: 3072 px map over 80 m with a light PCF blur (`Lighting.ts`), crisper than before at the
  same measured cost.

### Pedestrians

`peds/Pedestrians.ts` runs ~46 people on a '#'-shaped sidewalk network (four lines 9.2 m off the road
centre lines). Where a line crosses a road it is a crosswalk: people wait at the curb until
`signals.redRemaining(axis)` leaves enough time, and cars (`Traffic.drive`) brake for anyone in their
path. States: `walk · wait · flee · film · cower · stun` (stun = knocked down, never killed).

- Anything loud calls `ctx.peds.alert(pos, 'gunshot' | 'blast' | 'surge')`; each person reacts after a
  random delay and picks their own response, so the crowd never moves in lockstep.
- Rendering is one InstancedMesh per body part (`peds/pedModel.ts`); outfit = fabric tile (Gemini
  patterns in `public/textures/ped_pattern_*.jpg`, composed into an atlas at load) + per-part tint.
- Animation is procedural (walk/run cycle, phone pose, cower, fall); the Blender parts have their
  origin at each pivot, so keep that convention in `tools/blender/build_peds.py`.

### Audio

`audio/GameAudio.ts` (`ctx.audio`) is fully synthesized with Web Audio: no sample files, clean and modern (no
chip sounds). The context is created on the first key press or click (browser autoplay rules); `M` mutes
and is remembered. Levels, falloff and per-sound cooldowns live in `sim/audioConfig.ts`.

- **One-shots:** `ctx.audio.play(id, pos?, scale?, gain?)` with recipes in `audio/synth.ts` (shots, explosions,
  crashes, horns, hijack, exploits, Heat stinger, bust). Positional: distance sets loudness, left/right offset
  sets pan; a compressor on the master bus keeps firefights from clipping; simultaneous one-shots are capped.
  Explosions come from `Effects.onExplosion`, so anything that blows up is heard.
- **Layers (driven each frame):** city rumble, crowd murmur (nearby pedestrians), traffic bed (nearby moving
  vehicles), night wind and electrical hum (time of day), up to three siren voices on the nearest sirens
  (wail for police, hi-lo for ambulances, slow wail for fire trucks) and the engine of the vehicle you drive
  (pitch follows speed through simulated gears; bicycles are silent).
- Debug: `window.__promptCrew.debugContext.audio.stats()` reports context state and the live output level.

### Hijacking and driving

`vehicles/Driving.ts` (owned by `ctx.driving`). `E`/`F` next to any vehicle (3.4 m to its hull; the HUD shows
"E hijack <class>") throws the driver out, adds Heat (+6, +12 for emergency vehicles) and puts the crew at the
wheel; it works on every class including emergency vehicles, buses and two-wheelers.

- **Handling** is an arcade model per class (`DRIVE` in `sim/trafficConfig.ts`: top speed, accel, brake,
  steering, grip). Coupes drift, buses and fire trucks turn wide, bikes are quick. `Space` is a handbrake slide.
- **The vehicle is a free (off-lane) member of `traffic.cars`**, so traffic brakes for it, shots/blasts/rams hit
  it, and the police shoot at it instead of the crew (`Police.updateBolts`). The crew is hidden and shares its position.
- **Collisions:** several hull circles slide along buildings and poles; hard hits cost vehicle HP (softened by
  mass); cars trade damage by closing speed and mass; pedestrians are knocked down (never killed) for +3 Heat;
  props are shoved. The map edge is a wall.
- **Losing the ride:** a wreck, or a two-wheeler hitting something hard, throws the crew out (`ejectDamage`).
  Leaving on purpose (`E`) abandons it: it coasts to a stop as an obstacle for 25 s (you can climb back in),
  then returns to the ambient pool once nobody is looking (`Traffic.reclaim`).
- `Q` toggles the siren on vehicles with light bars (cars yield to it like any siren), otherwise it's a horn.

### Time of day

`world/TimeOfDay.ts` runs a 24 h clock (`TIME.dayLengthSeconds` = 360 s per day; the game opens at 18:30
dusk, the original look). `T` skips 3 hours. Everything keys off one number via the keyframes in
`sim/timeOfDayConfig.ts`:

- **Sun/moon rig + sky:** key light color/intensity/direction (sun sweeps 06:00 to 18:00, cool moon at
  night), hemisphere fill, sky/fog color, tone-mapping exposure and bloom (`Lighting.setLook`, `Engine.setLook`).
- **Night factor (0..1):** lit windows, neon, street lamps (`City.setNight`, combined with the gridlock pulse
  in `City.applyLights`) and vehicle headlight pools (`Traffic.setNight`).
- **Density:** `DENSITY_KEYS` scale pedestrians (`Pedestrians.setDensity`) and the ambient vehicle pool
  (`Traffic.setDensity`): busy at the commutes, quiet at 03:00. Cars are retired/returned one at a time and
  only while far from the player; peds head home only once out of sight.
- Debug: `window.__promptCrew.debugContext.clock.setHour(h, ctx)`.

### Traffic

All traffic tuning lives in `sim/trafficConfig.ts` (archetype footprints/mass/speeds/HP, spawn weights,
personality multipliers, AI rate). `vehicles/Traffic.ts` runs ~34 pooled vehicles on a lane graph (8 car
lanes + 4 bike-shoulder lanes) that wrap far outside the camera, so nothing allocates at runtime.

- **Classes:** sedan, coupe (fast lane-weaver), patrol cruiser, ambulance, fire truck, city bus, school bus,
  motorbike, bicycle, e-scooter. Cars use the Blender GLB; the rest are procedural (`vehicleModels.ts`) with
  roof markings that read from the top-down camera.
- **Personalities** (assigned at spawn): cautious 45% (strict, big gaps, yields early), aggressive 30%
  (+20% speed, tailgates, runs late ambers, overtakes, honks), panicky 25% (floors it, swerves, runs reds
  when scared). Horns are a visual ping ring only: there is no audio yet.
- **Behaviours:** emergency yielding (cone ahead of any siren, incl. pursuit cruisers at Heat >= 1), bus stops
  with dwell + hazards, school bus stop arm that holds both lanes, motorbikes filter between queued lanes,
  cyclists/scooters bail on foot at gunshots/blasts (`Riders.ts`) and are knocked off by hits or dashes.
- **Emergency dispatch** (`Emergency.ts`): a wreck sends a fire truck, a downed pedestrian an ambulance, from
  an off-screen road end. Units are normal entries in `traffic.cars` while out; they never attack.
- **Alerts:** `Pedestrians.onAlert` forwards every gunshot/blast (incl. drone pulses) to `Traffic.alert`.
  A car hitting a pedestrian is *not* forwarded (it caused a panic feedback loop).
- **Perf:** heavy per-vehicle queries (obstacle scan, siren cones, lane choice, filtering) run at 25 Hz with
  staggered offsets; speed/following/signals run every fixed step.
- `gridlock.pulse` locks propulsion and steering (sirens keep pulsing) and releases smoothly.

### Police

`police/Police.ts` dispatches pooled `Cruiser`s by `Heat.level` (1 → 1 cruiser … 4 → 4). They enter from
the four road ends, hunt the player along the street grid (switching roads through the intersection),
park ~10 m away and shoot (dodgeable red bolts; **dashing is an i-frame**). Rules of the loop:

- A cruiser with line of sight calls `heat.hold()`, so Heat won't cool until you break contact or wreck it.
- Wrecking a cruiser: +400 score, +8 Heat. Cruisers ram traffic (no Heat/score credit to the player).
- Player HP (`Player.hp`, regen after 5 s): at 0 → `Police.bust` = −500 score, Heat cleared, respawn.
- Heat back under level 1 → cruisers retreat down the road and despawn. `gridlock.pulse` freezes them.
- Levels 4–5 (drone net, lockdown) and on-foot tactical units are still to come.

### Gemini street art (`world/ArtAssets.ts`)

Generated in Gemini, cropped into `public/textures/` (sources in `assets/gemini/`), preloaded in `main.ts`:

- **Seamless tiles:** `asphalt_tile` (ground, 10 m repeat), `sidewalk_tile` (3 m, four slabs), `rooftop_tile`
  (6 m, world-scaled roof UVs per building in `City.remapFacadeUVs`).
- **Street grime** (`grime_0..3`: oil stain, cracks, manhole cover, repaired patch): dark on pure white. At load
  `ArtAssets.grimeTexture` turns luminance into alpha plus a soft radial mask, so no black/white box shows.
  `StreetDressing.addGrime` scatters them as 4 instanced Lambert decals on the roads (Lambert, not Standard:
  measured free vs. ~7% for Standard under ~30 lights).
- **Neon on black, drawn additively:** `glyph_0..3` (two stacked per blade-sign face), `store_0..3` (shop signs
  above doors), `tag_0..3` (graffiti on street walls). All register with `City.registerGlow` so they dim by day
  and brighten at night / on the gridlock pulse. Placement avoids posters, signs and fire escapes (`used`).
- **Posters:** 7 variants (`poster_0..6`). A sneaker poster in the second sheet was dropped because its shoe
  carried a lookalike of a real brand's logo (that source sheet is gitignored); check generated art for brand
  lookalikes before shipping it.

### Gemini-generated art

Image assets (textures, decals, posters) can be generated in Gemini through the Claude Chrome
extension, then saved straight to `~/Downloads`.

- Keep the original in `assets/gemini/<name>_source.jpeg`; ship a resized copy (`sips -Z 1024`) in
  `public/textures/`. Look at the image before wiring it in.
- Gemini can't output transparency. Ask for a **pure black background** and draw the result with
  additive blending (black disappears, neon glows), as `world/Decals.ts` does for the crew tag.
- Several assets can come from one image: ask for an aligned grid with wide black gutters, then
  crop with `sips -c <h> <w> --cropOffset <y> <x>` (see `world/Posters.ts`, 4 posters from one sheet).
- Preload textures in `main.ts` before building the world. Never put personal details in prompts.

## Research stays private

Design research and the prompts behind it live **outside the repo** (`../prompt-crew-research/`).
Never commit or push research, notes about other games' techniques, or those prompts. Only
finished game code and our own assets go in the repo. `docs/research/` is gitignored as a safety net.

## Git workflow

- Keep `main` clean and always buildable.
- Make **small, focused commits** with imperative messages (`Add rogue drone exploit`, not `stuff`).
  One concern per commit; don't mix refactors with features.
- Use short-lived feature branches for anything non-trivial and merge/PR back into `main`.
- **Never commit secrets** (`.env*`, API keys, tokens) or generated output (`node_modules/`, `dist/`).
  `.gitignore` covers these — don't force-add around it.
- Commit `package-lock.json` so installs are reproducible.
