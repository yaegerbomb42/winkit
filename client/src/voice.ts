import { VOICE, clamp, voiceGain, type Vec3 } from "@winkit/shared";
import type { MatchState } from "./net";
import { isMate } from "./team-look";
import { settings } from "./settings";

/*
 * Voice chat. Sound travels straight from browser to browser over WebRTC; the match server only passes on
 * the few messages two browsers need to find each other. Everyone who has it switched on is linked to
 * everyone else, and each listener sets how loud each speaker is: anywhere in a lobby, within 25 m in a match.
 */
interface Signal { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit }
interface Peer { pc: RTCPeerConnection; gain: GainNode | null; pan: PannerNode | null; meter: AnalyserNode | null; sink: HTMLAudioElement | null; ice: RTCIceCandidateInit[]; level: number; heard: number; born: number }
export interface VoiceBody extends Vec3 { alive: boolean }
/** Every link is a stream of its own, up and down, so a full house does not get one each. */
const MOST_LINKS = 19;
const ICE: RTCConfiguration = { iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] };

export class Voice {
  private peers = new Map<number, Peer>(); private mic: MediaStream | null = null; private micMeter: AnalyserNode | null = null; private asking = false; private announced = false; private buf = new Float32Array(256);
  /** Why voice is not working, in words for the player. */
  problem = ""; me = 0; /** Muted people, by id. */ readonly muted = new Set<number>();
  /** Is my own voice going out right now? */ sending = false; private loud = 0;
  constructor(private context: () => AudioContext | null, private out: () => AudioNode | null, private send: { voice(on: boolean): void; rtc(to: number, data: Signal): void }) {}

  get on() { return this.mic !== null; }
  get links() { let n = 0; for (const p of this.peers.values()) if (p.pc.connectionState === "connected") n++; return n; }
  /** Asks for the microphone if voice is wanted, and lets go of it if it is not. */
  async apply() {
    if (settings.voice === "off") { this.stop(); return; }
    if (this.mic || this.asking) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") { this.problem = "This browser cannot use a microphone here"; return; }
    this.asking = true; this.problem = "";
    try {
      const m = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (settings.voice as string === "off") { m.getTracks().forEach((t) => t.stop()); return; }
      this.mic = m; const c = this.context(); if (c) { this.micMeter = c.createAnalyser(); this.micMeter.fftSize = 256; c.createMediaStreamSource(m).connect(this.micMeter); }
      m.getAudioTracks()[0]!.onended = () => { this.stop(); this.problem = "The microphone was disconnected"; };
    } catch (e) { this.problem = (e as DOMException).name === "NotAllowedError" ? "Microphone access was refused. Allow it in the browser's address bar." : "No microphone was found"; }
    finally { this.asking = false; }
  }
  private stop() { this.mic?.getTracks().forEach((t) => t.stop()); this.mic = this.micMeter = null; this.sending = false; for (const id of [...this.peers.keys()]) this.drop(id); }
  /** Left the match: the links go, the microphone stays ready for the next one. */
  reset() { for (const id of [...this.peers.keys()]) this.drop(id); this.announced = false; this.me = 0; }
  /** Out of the match for good. The next one has other people behind the same numbers. */
  leave(): void { this.reset(); this.muted.clear(); }
  private drop(id: number) { const p = this.peers.get(id); if (!p) return; this.peers.delete(id); p.pc.onicecandidate = p.pc.ontrack = p.pc.onnegotiationneeded = null; p.pc.close(); p.pan?.disconnect(); if (p.sink) p.sink.srcObject = null; }

  private link(id: number): Peer {
    this.drop(id);
    const pc = new RTCPeerConnection(ICE), p: Peer = { pc, gain: null, pan: null, meter: null, sink: null, ice: [], level: 0, heard: 0, born: performance.now() };
    this.peers.set(id, p); for (const t of this.mic!.getTracks()) pc.addTrack(t, this.mic!);
    pc.onicecandidate = (e) => { if (e.candidate) this.send.rtc(id, { ice: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const c = this.context(), out = this.out(); if (!c || !out) return; const stream = e.streams[0] ?? new MediaStream([e.track]);
      p.sink = new Audio(); p.sink.muted = true; p.sink.srcObject = stream; void p.sink.play().catch(() => {}); // Chrome only feeds a remote stream to Web Audio while an element holds it
      const s = c.createMediaStreamSource(stream); p.gain = c.createGain(); p.gain.gain.value = 0; p.pan = c.createPanner(); p.pan.panningModel = "HRTF"; p.pan.distanceModel = "linear"; p.pan.rolloffFactor = 0; p.meter = c.createAnalyser(); p.meter.fftSize = 256;
      s.connect(p.meter); s.connect(p.gain).connect(p.pan).connect(out);
    };
    return p;
  }
  private async offer(id: number) { const { pc } = this.link(id); try { await pc.setLocalDescription(await pc.createOffer()); this.send.rtc(id, { sdp: pc.localDescription!.toJSON() as RTCSessionDescriptionInit }); } catch { this.drop(id); } }
  async signal(from: number, data: unknown) {
    const d = data as Signal | null; if (!this.mic || !d || typeof d !== "object") return;
    try {
      if (d.sdp?.type === "offer") { if (!this.peers.has(from) && this.peers.size >= MOST_LINKS) return; const p = this.link(from); await p.pc.setRemoteDescription(d.sdp); await p.pc.setLocalDescription(await p.pc.createAnswer()); this.send.rtc(from, { sdp: p.pc.localDescription!.toJSON() as RTCSessionDescriptionInit }); for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c); }
      else if (d.sdp?.type === "answer") { const p = this.peers.get(from); if (p?.pc.signalingState !== "have-local-offer") return; await p.pc.setRemoteDescription(d.sdp); for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c); }
      else if (d.ice) { const p = this.peers.get(from); if (!p) return; if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.ice); else if (p.ice.length < 40) p.ice.push(d.ice); }
    } catch (e) { console.warn("Voice link failed", e); }
  }

  /** Every frame. `body` finds a player in the world, or null when they cannot be placed. */
  update(s: MatchState | null, now: number, talk: boolean, self: VoiceBody, body: (id: number) => VoiceBody | null, clear: (a: Vec3, b: Vec3) => boolean) {
    const open = this.on && (settings.voice === "open" || talk); if (this.mic) for (const t of this.mic.getAudioTracks()) if (t.enabled !== open) t.enabled = open;
    if (this.micMeter && open && this.power(this.micMeter) > 0.012) this.loud = now; this.sending = open && now - this.loud < 260;
    if (!s || !this.me) return;
    for (const id of this.muted) if (!s.players.has(String(id))) this.muted.delete(id);
    if (this.announced !== this.on) { this.announced = this.on; this.send.voice(this.on); }
    if (!this.on) return;
    for (const id of this.peers.keys()) { const r = s.players.get(String(id)); if (!r?.voice) this.drop(id); }
    const lobby = s.phase !== "live", c = this.context();
    for (const r of s.players.values()) {
      if (r.id === this.me || !r.voice || !s.players.get(String(this.me))?.voice) continue; const p = this.peers.get(r.id);
      // The lower number calls; a link that dies or never forms is tried again.
      if (this.me < r.id && (!p ? this.peers.size < MOST_LINKS : p.pc.connectionState === "failed" || (p.pc.connectionState !== "connected" && now - p.born > 12000))) { void this.offer(r.id); continue; }
      if (!p?.gain || !p.meter || !c) continue;
      p.level += (this.power(p.meter) - p.level) * 0.3; if (p.level > 0.012) p.heard = now;
      const b = body(r.id); let g = 0;
      if (this.muted.has(r.id)) g = 0; else if (lobby || (!self.alive && !r.alive) || isMate(s.players, this.me, r.id)) g = 1; // A team hears its own wherever they are
      else if (b) g = voiceGain({ id: r.id, ...b }, { id: this.me, ...self }, !clear(self, b));
      p.gain.gain.setTargetAtTime(g * settings.voiceVolume * 1.4, c.currentTime, 0.06);
      const at = lobby || !b ? { x: self.x, y: self.y, z: self.z - 0.01 } : b, q = p.pan!; q.positionX.value = at.x; q.positionY.value = at.y; q.positionZ.value = at.z;
      if (lobby !== (q.panningModel === "equalpower")) q.panningModel = lobby ? "equalpower" : "HRTF";
    }
  }
  private power(a: AnalyserNode) { a.getFloatTimeDomainData(this.buf); let s = 0; for (const v of this.buf) s += v * v; return Math.sqrt(s / this.buf.length); }
  /** Is this person talking, and close enough to be heard? */
  speaking(id: number, now: number) { if (id === this.me) return this.sending; const p = this.peers.get(id); return !!p && now - p.heard < 260 && (p.gain?.gain.value ?? 0) > 0.02; }
  static readonly range = VOICE.maxDistance; static level = (v: number) => clamp(v, 0, 1);
}
