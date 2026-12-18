// Grab integrity: a dweeb-on-dweeb grab must never outlive its holder or its escape clock.
// Regression: a holder KO'd mid-carry left the victim with grabbedBy set forever — no agency,
// frozen swimFlail — so it free-fell past the lagoon un-KO'd and soak-real matches never ended.
import { describe, it, expect } from 'vitest';
import { Sim } from '../src/sim/Sim.js';

async function twoDweebs() {
  const sim = new Sim({ seed: 7, items: false, botDifficulty: 'normal' });
  await sim.init();
  sim.addSeat({ slot: 0, name: 'Holder', type: 'cube', isBot: false });
  sim.addSeat({ slot: 1, name: 'Victim', type: 'blob', isBot: false });
  sim.startMatch();
  const [h, v] = sim.dweebs.filter(Boolean);
  return { sim, h, v };
}
function forceGrab(h, v, escape = 1.2) {
  h.held = v.id; h.heldKind = 'dweeb';
  v.grabbedBy = h.id; v.escapeTimer = escape;
}

describe('sim grab integrity', () => {
  it("KO'ing the holder frees the victim", async () => {
    const { sim, h, v } = await twoDweebs();
    forceGrab(h, v);
    sim._koBody(h);
    expect(v.grabbedBy).toBe(0);
    expect(h.held).toBe(0);
  });

  it('a holder that respawns empty-handed releases the victim on the next tick', async () => {
    const { sim, h, v } = await twoDweebs();
    forceGrab(h, v, 99);
    h.held = 0; h.heldKind = '';           // what respawn()/park() do to the holder
    sim.step();
    expect(v.grabbedBy).toBe(0);
  });

  it('the victim wriggles free when its escape timer runs out', async () => {
    const { sim, h, v } = await twoDweebs();
    forceGrab(h, v, 0.1);                   // ~6 ticks
    let dropped = false;
    for (let i = 0; i < 20 && v.grabbedBy; i++) {
      for (const e of sim.step()) if (e.type === 'drop' && e.b === v.id) dropped = true;
    }
    expect(v.grabbedBy).toBe(0);
    expect(h.held).toBe(0);
    expect(dropped).toBe(true);
  });

  it('a live grab inside its clock is kept', async () => {
    const { sim, h, v } = await twoDweebs();
    forceGrab(h, v, 5);
    sim.step();
    expect(v.grabbedBy).toBe(h.id);
    expect(h.held).toBe(v.id);
  });
});
