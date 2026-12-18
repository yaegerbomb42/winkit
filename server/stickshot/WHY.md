# StickShot: Fracture Protocol — Institutional Knowledge & Architecture (Why File)

**Last Updated**: 2026-11-01  
**Project**: `apps/stickshot` (StickShot: Fracture Protocol)  
**Lead Systems Architect**: B0  

---

## 1. Core Vision & The "Why"
StickShot evolved from a minimalist 2D tactical stick-figure shooter into **StickShot: Fracture Protocol** — a hybrid of tactical shooter, action roguelite, exploration game, and persistent progression RPG.

### Non-Negotiable Directives & Prime Constraints
1. **Preserve Identity**:
   - Minimalist monochrome stick figures.
   - High-contrast noir visual palette with neon accent colors.
   - Physics-driven movement, skill-based headshots, limb-specific damage.
   - Pure procedural HTML5 Canvas 2D rendering and procedural Web Audio API synthesis.
   - **Zero external raster images or bloated audio files**.
   - **Strict lightweight bundle limit (< 500 kB)** — current build is ~263 kB uncompressed (~76 kB gzip).
2. **Deterministic Architecture**:
   - Mulberry32 / SplitMix32 PRNG seed engine (`SeededRandom.ts`) ensures run graphs, room templates, loot tables, and enemy distributions are 100% reproducible for speedrun verification and multiplayer synchronisation.
3. **Decoupled Event-Driven Pipeline**:
   - Pub/sub `EventBus` prevents tight coupling between combat physics, achievement tracking, narrative transmissions, and roguelite drafts.
4. **Backward Compatibility**:
   - V3 save migration seamlessly preserves all legacy v1 and v2 records (stars, best scores, par times, mute preferences).

---

## 2. Architecture & Subsystem Matrix

```
apps/stickshot/src/
├── game/
│   ├── core/
│   │   ├── SeededRandom.ts          # Deterministic PRNG
│   │   └── EventBus.ts              # Decoupled pub/sub event bus
│   ├── operatives/
│   │   ├── OperativeRegistry.ts     # 6 playable classes & silhouettes
│   │   ├── SkillTrees.ts            # 3-branch skill trees (Firepower, Mobility, Survival)
│   │   └── SkillTreeManager.ts      # Skill points, branch unlocks, and compounded stats
│   ├── weapons/
│   │   ├── WeaponRegistry.ts        # 48 weapons across 7 tactical categories
│   │   ├── Attachments.ts           # 32 modular attachments (6 sockets)
│   │   ├── WeaponModManager.ts      # Socket exclusivity & stat modification
│   │   ├── WeaponTraits.ts          # 8 roguelite procedural traits
│   │   └── WeaponTraitManager.ts    # Executioner damage, nanite siphon procs
│   ├── augmentations/
│   │   ├── AugmentationRegistry.ts  # 65 run-based augmentations
│   │   └── AugmentationManager.ts   # Stacking calculations & cross-synergies
│   ├── enemies/
│   │   ├── EnemyRegistry.ts         # 42 enemy archetypes across 4 categories
│   │   └── EnemyAIController.ts     # Perception rays, flank tactics & alert states
│   ├── bosses/
│   │   ├── BossFramework.ts         # Multi-phase state machine & telegraph indicators
│   │   └── BossRoster.ts            # 8 Major Bosses + 15 Handcrafted Minibosses
│   ├── expedition/
│   │   ├── RoomTemplates.ts         # 102 room templates across 16 categories
│   │   ├── RoomGraph.ts             # 5-layer procedural topological generator
│   │   ├── LevelAdapter.ts          # Converts room templates to engine collision levels
│   │   └── ExpeditionEngine.ts      # Run state, room clears & 3-card draft modals
│   ├── environment/
│   │   ├── Biomes.ts                # 12 regional biomes & atmospheric weather
│   │   └── Destructibles.ts         # Brittle cover & explosive canisters
│   ├── narrative/
│   │   └── LoreAudioNarrator.ts     # Intercepted HELIX radio transmissions
│   ├── audio/
│   │   └── AudioSynthesizer.ts      # Procedural Web Audio gunshots, explosions & pings
│   ├── modes/
│   │   ├── AdditionalModes.ts       # 30 tactical challenges + survival rules
│   │   ├── EndlessManager.ts        # Escalating waves, boss milestones & drops
│   │   └── ChallengeManager.ts      # Medal evaluation (Bronze, Silver, Gold)
│   ├── companions/
│   │   ├── CompanionRegistry.ts     # 8 tactical support drones
│   │   └── CompanionController.ts   # Drone hover physics & automated target acquisition
│   ├── progression/
│   │   ├── AchievementRegistry.ts   # 50 achievements with credit rewards
│   │   └── AchievementTracker.ts    # Automated EventBus unlock listeners
│   ├── headquarters/
│   │   └── HeadquartersManager.ts   # 5 facilities & currency sink upgrades
│   ├── sandbox/
│   │   └── SandboxController.ts     # Developer debug & entity spawn playground
│   └── GameEngineFacade.ts          # Central system coordinator
```

---

## 3. Quota Compliance & Verification
All Master Evolution quotas are verified by automated unit tests:
- **Campaign Operations**: 64 operations (Quota: 60+)
- **Weapons**: 48 weapons (Quota: 45+)
- **Attachments**: 32 attachments (Quota: 30+)
- **Augmentations**: 65 augmentations (Quota: 60+)
- **Enemy Archetypes**: 42 types (Quota: 40+)
- **Major Bosses**: 8 bosses (Quota: 8)
- **Minibosses**: 15 minibosses (Quota: 15+)
- **Room Templates**: 102 templates (Quota: 80+)
- **Tactical Challenges**: 30 challenges (Quota: 30+)
- **Support Companions**: 8 companions (Quota: 8+)
- **Achievements**: 50 achievements (Quota: 50+)
- **Operative Classes**: 6 classes (Quota: 6)
- **Unit Tests Passing**: **41 / 41 tests (100% green)**
- **Build Footprint**: **322 kB (< 500 kB constraint)**
- **Dynamic Lighting**: Real-time canvas radial light masking with player lanterns, bullet tracer glow, and muzzle flash bloom integrated cleanly into the render loop.
- **Top-Level Navigation Hub**: Seamless interactive UI access for Campaign (64 Ops), Expedition (Roguelite Graph), Operative Roster (6 Classes), Tactical Challenges (30 Scenarios), Headquarters (Facilities/Currencies), and Training Sandbox (Hostiles/Bosses/Ballistics).


