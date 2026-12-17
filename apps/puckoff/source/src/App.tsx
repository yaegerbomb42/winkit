import { useEffect, useRef, useState } from "react";
import { H, PERIOD_MS, W, aiInput, createMatch, setRoster, step } from "./sim.mjs";

type Mode = "solo" | "1v1" | "2v2";
type Input = { x: number; y: number };
type MP = {
  online: boolean;
  code: string | null;
  isHost: boolean;
  playerId: string | null;
  players: { id: string; slot?: number; name: string }[];
  send: (e: string, d: unknown) => boolean;
  setState: (s: unknown) => boolean;
  inviteUrl: () => string;
  leave: () => void;
};

declare global {
  interface Window {
    WonderMP?: { join: (o: Record<string, unknown>) => Promise<MP> };
  }
}

const AUDIO_KEY = "puckoff_audio";

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>("solo");
  const [name, setName] = useState(() => safeName(localStorage.getItem("wondermp_name") || "") || "Skater");
  const [audioOn, setAudioOn] = useState(() => localStorage.getItem(AUDIO_KEY) !== "0");
  const [status, setStatus] = useState("Solo — WASD / arrows, gamepad, or the stick");
  const [score, setScore] = useState("0 – 0");
  const [clock, setClock] = useState(fmt(PERIOD_MS));
  const [phase, setPhase] = useState("kickoff");
  const audioOnRef = useRef(audioOn);
  audioOnRef.current = audioOn;

  const api = useRef({ mode: "solo" as Mode, name: "Skater" });
  api.current.mode = mode;
  api.current.name = name;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let match = createMatch();
    applyMode(match, "solo");
    const keys = new Set<string>();
    const touch = { x: 0, y: 0, on: false };
    const remote = new Map<number, Input>();
    let mp: MP | null = null;
    let mySlot = 0;
    let raf = 0;
    let last = performance.now();
    let accSend = 0;
    let prevScore = "0-0";
    const audio = makeAudio();

    const onKey = (e: KeyboardEvent, down: boolean) => {
      const k = e.key.toLowerCase();
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k) || "wasd".includes(k)) e.preventDefault();
      if (down) keys.add(k);
      else keys.delete(k);
      if (down && k === "enter" && match.phase === "end") rematch();
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);

    const stick = document.getElementById("stick")!;
    const moveStick = (ev: TouchEvent) => {
      const t = [...ev.touches].find((x) => x.target === stick) || ev.touches[0];
      if (!t) return;
      const r = stick.getBoundingClientRect();
      touch.x = clamp((t.clientX - (r.left + r.width / 2)) / (r.width / 2), -1, 1);
      touch.y = clamp((t.clientY - (r.top + r.height / 2)) / (r.height / 2), -1, 1);
      touch.on = true;
      ev.preventDefault();
    };
    const endStick = () => {
      touch.on = false;
      touch.x = 0;
      touch.y = 0;
    };
    stick.addEventListener("touchstart", moveStick, { passive: false });
    stick.addEventListener("touchmove", moveStick, { passive: false });
    stick.addEventListener("touchend", endStick);

    function localInput(): Input {
      let x = 0;
      let y = 0;
      if (keys.has("a") || keys.has("arrowleft")) x -= 1;
      if (keys.has("d") || keys.has("arrowright")) x += 1;
      if (keys.has("w") || keys.has("arrowup")) y -= 1;
      if (keys.has("s") || keys.has("arrowdown")) y += 1;
      const pads = navigator.getGamepads?.() || [];
      for (const g of pads) {
        if (!g) continue;
        if (Math.hypot(g.axes[0] || 0, g.axes[1] || 0) > 0.2) {
          x = g.axes[0];
          y = g.axes[1];
        }
      }
      if (touch.on) {
        x = touch.x;
        y = touch.y;
      }
      return { x, y };
    }

    function inputsForSim(): Record<number, Input> {
      const inputs: Record<number, Input> = {};
      const online = Boolean(mp?.online);
      const host = !online || mp!.isHost;
      if (host) {
        const mine = localInput();
        if (!online) {
          inputs[0] = mine;
          if (match.players[1].active) inputs[1] = aiInput(match, 1);
          if (match.players[2].active) inputs[2] = aiInput(match, 2);
          if (match.players[3].active) inputs[3] = aiInput(match, 3);
        } else {
          inputs[mySlot] = mine;
          for (const p of match.players) {
            if (!p.active || p.id === mySlot) continue;
            const human = remote.get(p.id);
            const taken = (mp!.players || []).some((pl) => (pl.slot ?? 0) === p.id);
            inputs[p.id] = human || (taken ? { x: 0, y: 0 } : aiInput(match, p.id));
          }
        }
      }
      return inputs;
    }

    function rematch() {
      match = createMatch();
      applyMode(match, api.current.mode);
      prevScore = "0-0";
    }

    function loop(now: number) {
      const dt = Math.min(32, now - last);
      last = now;
      const online = Boolean(mp?.online);
      const host = !online || Boolean(mp?.isHost);
      if (host) {
        const before = match.score.join("-") + match.phase;
        step(match, dt, inputsForSim());
        const after = match.score.join("-") + match.phase;
        if (before !== after && match.message.includes("goal") && audioOnRef.current) audio.goal();
        if (online && mp) {
          accSend += dt;
          if (accSend > 66) {
            accSend = 0;
            mp.setState(snapshot(match));
          }
          const mine = localInput();
          mp.send("input", { slot: mySlot, ...mine });
        }
      } else if (mp) {
        mp.send("input", { slot: mySlot, ...localInput() });
      }
      draw(ctx, match, api.current.mode);
      const sc = `${match.score[0]} – ${match.score[1]}`;
      if (sc !== prevScore) {
        prevScore = match.score.join("-");
        setScore(sc);
      }
      setClock(match.ot ? "OT" : fmt(match.clock));
      setPhase(match.phase === "end" ? match.message + " — Enter or Rematch" : match.message);
      raf = requestAnimationFrame(loop);
    }
    raf = requestAnimationFrame(loop);

    (window as unknown as { __puck: { rematch: () => void; join: (fresh: boolean) => void } }).__puck = {
      rematch,
      join: (fresh: boolean) => void connect(fresh),
    };

    async function connect(fresh: boolean) {
      setStatus("Connecting…");
      try {
        await loadWonder();
        if (!window.WonderMP) throw new Error("WonderMP missing");
        if (fresh) {
          const clean = new URL(location.href);
          clean.searchParams.delete("room");
          history.replaceState(null, "", clean);
        }
        const max = api.current.mode === "2v2" ? 4 : 2;
        mp?.leave();
        remote.clear();
        const client = await window.WonderMP.join({
          game: "puckoff",
          name: api.current.name.slice(0, 20) || "Skater",
          maxPlayers: max,
          meta: { mode: api.current.mode },
          onRoom: (room: { code?: string; players?: MP["players"]; status?: string }) => {
            const players = room.players || [];
            const me = players.find((p) => p.id === client.playerId);
            mySlot = me?.slot ?? 0;
            setStatus(
              client.online
                ? `${room.code || "room"} · ${players.length}/${max} · you are ${client.isHost ? "host" : "guest"} slot ${mySlot}`
                : `Offline (${room.status || "local"}) — solo AI`
            );
            if (api.current.mode === "1v1") setRoster(match, 2);
            else if (api.current.mode === "2v2") setRoster(match, 4);
          },
          onMsg: (m: { event: string; data: { slot: number; x: number; y: number } }) => {
            if (m.event === "input" && m.data && typeof m.data.slot === "number") {
              remote.set(m.data.slot, { x: m.data.x || 0, y: m.data.y || 0 });
            }
            if (m.event === "rematch" && client.isHost) rematch();
          },
          onState: (state: ReturnType<typeof snapshot> | null) => {
            if (!state || client.isHost) return;
            applySnap(match, state);
          },
          onStatus: (s: { online?: boolean; reason?: string; closed?: boolean }) => {
            if (s.closed) setStatus("Room closed — still playing locally");
            if (s.online === false && s.reason) setStatus(`Offline: ${s.reason}`);
          },
        });
        mp = client;
        if (!fresh && url.searchParams.get("room") == null && client.code) {
          const next = new URL(location.href);
          next.searchParams.set("room", client.code);
          history.replaceState(null, "", next);
        }
      } catch (err) {
        setStatus(`Offline: ${(err as Error).message}`);
        mp = null;
      }
    }

    if (new URLSearchParams(location.search).get("room")) void connect(false);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      mp?.leave();
    };
  }, []);

  return (
    <div className="app">
      <header className="top">
        <h1>PUCKOFF</h1>
        <div className="row">
          <strong>{score}</strong>
          <span>{clock}</span>
          <span className="hud-note">{phase}</span>
        </div>
        <div className="row">
          {(["solo", "1v1", "2v2"] as Mode[]).map((m) => (
            <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
          <input value={name} maxLength={20} onChange={(e) => { const next = safeName(e.target.value); setName(next); localStorage.setItem("wondermp_name", next); }} aria-label="Name" />
          <button className="primary" onClick={() => (window as unknown as { __puck: { join: (f: boolean) => void } }).__puck.join(true)}>Create room</button>
          <button onClick={() => {
            const href = location.href;
            void navigator.clipboard?.writeText(href);
            setStatus("Invite copied");
          }}>Copy invite</button>
          <button onClick={() => (window as unknown as { __puck: { rematch: () => void } }).__puck.rematch()}>Rematch</button>
          <button onClick={() => { const n = !audioOn; setAudioOn(n); localStorage.setItem(AUDIO_KEY, n ? "1" : "0"); }}>{audioOn ? "Audio on" : "Audio off"}</button>
        </div>
      </header>
      <p className="hud-note" style={{ padding: "0 12px", margin: 0 }}>{status}</p>
      <div className="stage">
        <canvas ref={canvasRef} width={W} height={H} />
      </div>
      <div id="stick" className="stick" aria-hidden="true" />
    </div>
  );
}

function applyMode(match: ReturnType<typeof createMatch>, mode: Mode) {
  setRoster(match, mode === "solo" ? 2 : mode === "1v1" ? 2 : 4);
  if (mode === "solo") {
    match.players[0].active = true;
    match.players[1].active = true;
    match.players[2].active = false;
    match.players[3].active = false;
  }
}

function snapshot(m: ReturnType<typeof createMatch>) {
  return {
    phase: m.phase, clock: m.clock, ot: m.ot, score: [...m.score], winner: m.winner, message: m.message,
    puck: { ...m.puck },
    players: m.players.map((p) => ({ id: p.id, x: p.x, y: p.y, active: p.active })),
  };
}

function applySnap(m: ReturnType<typeof createMatch>, s: ReturnType<typeof snapshot>) {
  m.phase = s.phase;
  m.clock = s.clock;
  m.ot = s.ot;
  m.score = [s.score[0], s.score[1]] as [number, number];
  m.winner = s.winner;
  m.message = s.message;
  Object.assign(m.puck, s.puck);
  for (const p of s.players) {
    const t = m.players[p.id];
    if (!t) continue;
    t.x = p.x;
    t.y = p.y;
    t.active = p.active;
  }
}

function draw(ctx: CanvasRenderingContext2D, m: ReturnType<typeof createMatch>, mode: Mode) {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#10203a";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 3;
  ctx.strokeRect(16, 16, W - 32, H - 32);
  ctx.beginPath();
  ctx.moveTo(W / 2, 16);
  ctx.lineTo(W / 2, H - 16);
  ctx.stroke();
  ctx.fillStyle = "rgba(243,94,77,0.35)";
  ctx.fillRect(0, H / 2 - 70, 16, 140);
  ctx.fillRect(W - 16, H / 2 - 70, 16, 140);
  const colors = ["#7dffa8", "#7ecbff", "#d6ff7d", "#ffd27e"];
  for (const p of m.players) {
    if (!p.active) continue;
    ctx.fillStyle = colors[p.id];
    ctx.beginPath();
    ctx.arc(p.x, p.y, 22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#f4f7ff";
  ctx.beginPath();
  ctx.arc(m.puck.x, m.puck.y, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#e8eefc";
  ctx.font = "28px system-ui";
  ctx.fillText(`${m.score[0]}  ${m.ot ? "OT" : fmt(m.clock)}  ${m.score[1]}`, W / 2 - 90, 48);
  ctx.font = "16px system-ui";
  ctx.fillText(`${mode} · ${m.message}`, 28, H - 28);
}

function safeName(raw: string) {
  return raw.replace(/[^\p{L}\p{N} .'-]/gu, "").slice(0, 20);
}

function fmt(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n));
}

function makeAudio() {
  let ctx: AudioContext | null = null;
  return {
    goal() {
      try {
        ctx = ctx || new AudioContext();
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = 520;
        g.gain.value = 0.05;
        o.connect(g);
        g.connect(ctx.destination);
        o.start();
        o.frequency.linearRampToValueAtTime(780, ctx.currentTime + 0.15);
        o.stop(ctx.currentTime + 0.2);
      } catch { /* autoplay */ }
    },
  };
}

function loadWonder() {
  if (window.WonderMP) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/assets/wonder-mp.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("wonder-mp.js failed"));
    document.head.appendChild(s);
  });
}
