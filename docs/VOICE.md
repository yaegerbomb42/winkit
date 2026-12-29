# Voice

Voice chat is off until a player switches it on, in the menu, the lobby or settings: **hold V to talk**, or **open mic**. Only then does the browser ask for the microphone.

- In a lobby, and after a match, everyone with voice on hears everyone else.
- In a match you hear people within 25 m. They get quieter with distance, come from their direction, and are muffled by walls. The dead are not heard by the living. The rule is `voiceGain()` in `shared/src/voice.ts`.
- Anyone can be muted from the scoreboard.

**How it works.** Sound goes straight from browser to browser over WebRTC, so it costs the server nothing. The match server only passes on the few messages two browsers need to find each other. `client/src/voice.ts` does the rest. The end-to-end scenario `voice` checks it with two real browsers and a test tone.

**Limits.**

- Each browser applies the distance rule to what it receives, so a modified client could listen further than 25 m.
- A direct link means two players' browsers learn each other's network address. Fine among friends; for strangers, use a relay.
- Finding each other uses Google's public STUN servers. Some company, school and mobile networks block direct links, and then those two people do not hear each other. The cure is a TURN relay such as coturn on the VPS (one container, UDP ports open), added to `ICE` in `client/src/voice.ts`.
- A full match of 50 open microphones is a lot of links for a phone. It is meant for groups of friends.
