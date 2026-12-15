# SHOTCLASH Training Academy

The Training Academy is a guided progression layer over the existing offline Training Range and Bot Skirmish. It does not create a second target system or a second bot implementation.

## Entry point

Open **TRAINING ACADEMY** from the main menu. The dashboard lists ten lessons, shows completion and attempt history, and lets the player choose Rookie, Veteran, or Elite difficulty. Lesson progress is stored in the current browser under \`shotclash.training-academy.v1\`; it is local-device progress, not an account-wide server profile.

## Lessons

| # | Lesson | Existing runtime |
|---:|---|---|
| 1 | Basic movement | Offline training movement controller |
| 2 | Sprinting and jumping | Offline training movement controller |
| 3 | Mouse aiming | Existing five-plate range |
| 4 | Flick aiming | Existing respawning plates and activation timestamps |
| 5 | Tracking moving targets | Existing three moving plates |
| 6 | Recoil control | Existing weapon recoil and range shot evaluation |
| 7 | Weapon switching | Existing five weapon classes |
| 8 | Reload timing | Existing weapon magazines and reload timers |
| 9 | Using cover | Existing Bot Skirmish and shared arena blockers |
| 10 | Combat against AI opponents | Existing three-bot AI skirmish |

## Evaluation

`TrainingAcademySession` consumes typed telemetry emitted by `GameEngine`. The engine reports movement distance, sprint time, jump edges, mouse deltas, trigger-pull hits, moving-target hits, target reaction time, weapon changes, completed low-magazine reloads, cover intervals, bot eliminations, and health.

Accuracy is calculated per trigger pull, matching the existing Training Range stat model. Reaction time is measured from a target's activation/respawn timestamp to the successful hit. Recoil-control scoring combines shot volume, rapid-fire cadence and accuracy so the drill measures control during bursts rather than slow single taps. The AI-combat health objective is evaluated after the required eliminations. The evaluator turns lesson-specific thresholds into live objective progress and a completion snapshot.

Difficulty changes the objective thresholds and maps to the existing EASY, NORMAL, or HARD bot profile for bot lessons.

## Integration boundary

- Target meshes, target movement, target hit tests, weapon firing, magazines, reload timing, bot AI, navigation, line of sight, cover seeking, damage and respawns remain owned by the existing game engine.
- Academy telemetry is observational. It does not change hit validation, bot decision-making, movement simulation, or combat authority.
- The lesson dashboard and HUD are React components; evaluation and local progress serialization are separate from rendering.
- No server schema or multiplayer room behaviour is changed.
