# Putting Winkit on CrazyGames

Everything to upload is made. What is left needs you: an account, agreeing to their terms, and pressing Submit.

## What only you can do (about 20 minutes)

1. Read [winkit.live/privacy.html](https://winkit.live/privacy.html). It is published in your name, so change anything you disagree with.
2. Make a developer account at [developer.crazygames.com](https://developer.crazygames.com) and read their terms before accepting.
3. Create a new game, choose **HTML5**, and upload `winkit-crazygames.zip`.
4. Copy the answers from the two sections below into the form. Its questions may be worded differently.
5. Upload the three covers and the two videos.
6. Open their preview, press Play, finish one match, and check that the sound stops when you mute the page.
7. Submit. Their team decides whether it starts as a Basic Launch (a trial, without income) or a Full Launch.

## Text to paste

**Title:** Winkit

**Short description:** Jump out of a plane, crash into the ground and be the last of 50 standing. No parachute.

**Description:**

> Fifty players jump out of five planes. Nobody packed a parachute. Hit the ground, climb out of your crater, grab whatever gun is lying around and be the last one standing.
>
> Winkit is a battle royale that starts in seconds. Fight through a pagoda, a cinema, a lighthouse and a canyon with a bridge you can climb. Call in drones, attack dogs, cars and lightning when you stay alive. Watch out for the warheads: their fallout closes in on one last circle.
>
> Bots fill the places nobody took, and they are always marked. Play matches to earn stars for new uniforms, trails, craters and victory poses. They only change how you look, never how well you fight.

**Controls:**

> WASD move, mouse look, left click fire, right click aim
> Shift sprint (twice for a tactical sprint), C crouch or slide, Space jump, climb, or leave the plane
> E pick up, open doors, or get in and out, R reload, T or mouse wheel swap weapon, Q build
> B call in a kill streak, H call in your class, F X Z G powers, I inspect weapon, M map, Tab scoreboard
> Controllers and touch screens work too

**Category and tags, where offered:** Shooting; battle royale, FPS, multiplayer, 3D, first person shooter

## Answers to the form

| Question | Answer |
|---|---|
| Engine | HTML5 |
| Uses their SDK | Yes, version 3 |
| Progress save | **Yes, using the Data Module from the CrazyGames SDK.** Without this, stars are not tied to the player's CrazyGames account |
| Multiplayer | Yes, online, with our own server |
| Lobby size | 1 to 50 |
| Invite friends, instant multiplayer | Yes, both |
| Text chat | No. Voice chat is switched off in this version |
| Ads | None yet |
| Purchases | None |
| Devices | Computer. Offer phones only after you have tried it on one |
| Orientation | Landscape |
| Age | 13 and over: guns and a little blood |

## Files

| File | For |
|---|---|
| `winkit-crazygames.zip` | The game. `npm run portal` makes it |
| `cover-1920x1080.png`, `cover-800x1200.png`, `cover-800x800.png` | Covers. `scripts/promo-cover.mjs` draws them |
| `video-landscape.mp4`, `video-portrait.mp4` | Previews without sound. `scripts/promo-video.mjs` films them |

The zip and videos are too large for the repository, so they are made on your computer.

## After it is live: do not forget this

**The uploaded copy does not update itself.** winkit.live gets a new version whenever there is something new at 5am. When that changes `PROTOCOL_VERSION`, the copy on CrazyGames can no longer connect and tells players to come back later.

So, whenever `PROTOCOL_VERSION` in `shared/src/protocol.ts` goes up:

1. Deploy winkit.live.
2. Run `npm run portal` and upload the new zip the same day.

## What could be refused

- **The look.** CrazyGames is for ages 13 and up. Realistic guns are allowed, but their reviewers decide how much is too much.
- **Slow computers.** It has to run smoothly on a 4 GB Chromebook. The game lowers its own quality, but it has not been tried on a real one.
- **Few real players.** Bots fill matches, so nobody waits, but every lobby is mostly bots at first.
