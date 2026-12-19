/* vocal-gym ear trainer: the session.
   One thing at a time, always in this order: it says the note's name, plays it on a piano, then listens while he sings it back and
   holds it; a click says "long enough", then it says the verdict. A few holds, then a few runs in a new key, round again until he stops.

   Two rules keep it from tripping over itself on a phone:
   - Every sound it makes (piano, spoken words, cues) goes through the one audio clock and is queued behind whatever is still sounding,
     so two sounds can never land on top of each other. The spoken words are recorded clips (say/), not the phone's speech engine:
     that engine runs on its own clock, so its words cannot be queued with the notes (the first build overlapped and dropped sounds on an iPhone).
   - It only listens when it is making no sound of its own, and only a sound that lasts counts as him singing. A cough, a word or the
     tail of the piano note is ignored, never answered.
   Judging lives in ear-core.js; pitch detection is the app's own engine.js. Nothing here leaves the phone. */
(function () {
  "use strict";
  const VG = window.VG, EAR = window.EAR, $ = s => document.querySelector(s);
  const Q = (() => { const o = {}; location.search.replace(/^\?/, "").split("&").forEach(p => { if (!p) return; const kv = p.split("="); o[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || ""); }); return o; })();
  /* test hooks: sim = a built-in singer (cents off, or "rand"), fast = short holds, auto = start without the tap, loop = the listener also hears the
     speaker (as a phone mic does), blip = a short noise before the real note, sim=seq:a,b,c = those cents on successive tries, call = right|wrong|none|off (his own call), short = he lets go after that many seconds, silent = he never sings,
     early = he starts singing before it has opened up,
     note/level/holds/runs/mode/voice = force a value */
  const SIM = Q.sim != null ? Q.sim : null, FAST = Q.fast === "1";
  const KEY = "vg.ear.v1", VER = "4", NRUNS = +Q.runs || 3, LO = 43, HI = 77;
  const TOP = 68;                       // G#4 and up: the notes that tire a voice fastest, so they get fewer tries in a row
  const CALLWAIT = FAST ? 1.2 : 4.5;    // how long it waits for his own call before it gives the verdict anyway
  const REFLEN = FAST ? 0.5 : 1.6;      // how long the piano holds the note
  const GUARD = 0.35;                   // silence after its own last sound before it starts listening
  const PATIENCE = FAST ? 3 : 7;        // how long it waits for him to start
  const GAPMAX = 0.6;                   // a break in his note shorter than this is still the same note
  const MINNOTE = 1.0;                  // anything shorter is not a note: ignored, never scolded
  const fresh = () => ({ v: 1, lo: 50, hi: 67, hold: 4, strict: 15, voice: true, cmp: "voice", line: "first", mode: "both", sayName: true, ref: "piano", callFirst: true, streak: 3, sayCents: true, seen: 0, notes: {}, leaps: {}, stage: null, run: { level: 0, clean: 0, miss: 0 }, tot: { holds: 0, hits: 0, runs: 0, clean: 0, calls: 0, right: 0, leaps: 0, lhits: 0 }, hist: [] });
  let S = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return Object.assign(fresh(), s); } catch (e) {} return fresh(); })();
  let canSave = true;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); canSave = true; } catch (e) { canSave = false; } };
  const fit = () => { S.lo = Math.max(LO, Math.min(S.lo, HI - 7)); S.hi = Math.max(S.lo + 7, Math.min(S.hi, HI)); if ([1, 2, 3].indexOf(S.streak) < 0) S.streak = 3; if (S.compare != null) { if (S.compare === false) S.cmp = "off"; delete S.compare; } if (["voice", "piano", "off"].indexOf(S.cmp) < 0) S.cmp = "voice"; if (["first", "always", "off"].indexOf(S.line) < 0) S.line = "first"; S.tot.calls = S.tot.calls || 0; S.tot.right = S.tot.right || 0; if (!Array.isArray(S.hist)) S.hist = []; S.tot.leaps = S.tot.leaps || 0; S.tot.lhits = S.tot.lhits || 0; if (!S.leaps || typeof S.leaps !== "object") S.leaps = {}; if (["both", "holds", "leaps", "runs"].indexOf(S.mode) < 0) S.mode = "both"; if (S.ref !== "voice") S.ref = "piano"; };
  fit();
  if (Q.level != null) S.run.level = +Q.level; if (Q.mode) S.mode = Q.mode; if (Q.voice != null) S.voice = Q.voice === "1"; if (Q.compare != null) S.cmp = Q.compare === "0" ? "off" : Q.compare === "1" ? "piano" : Q.compare; if (Q.line) S.line = Q.line; if (Q.ref) S.ref = Q.ref; if (Q.streak) S.streak = +Q.streak; if (Q.cents != null) S.sayCents = Q.cents === "1"; if (Q.call != null) S.callFirst = Q.call !== "off";
  const NEED = () => FAST ? 2 : S.hold;
  const NLEAPS = +Q.leaps || 2, inMode = k => S.mode === "both" || S.mode === k;
  const NHOLDS = () => +Q.holds || (S.streak > 1 ? 3 : 5);     // notes per round of holds: fewer when each one has to be hit several times running
  const LOG = [], TL = []; window.__ear = { log: LOG, tl: TL, state: () => S };
  const log = (k, d) => { LOG.push(Object.assign({ k, at: Date.now(), t: AC ? Math.round(AC.currentTime * 1000) / 1000 : 0 }, d || {})); if (LOG.length > 3000) LOG.splice(0, 1000); };

  /* ---------- audio ---------- */
  let AC = null, out = null, mic = null, micNode = null, an = null, buf = null, det = null, simBus = null, wakeL = null, wave = null, noise = null;
  function ctx() {
    if (!AC) { const C = window.AudioContext || window.webkitAudioContext; AC = new C(Q.sr ? { latencyHint: "interactive", sampleRate: +Q.sr } : { latencyHint: "interactive" }); out = AC.createGain(); out.gain.value = 1; out.connect(AC.destination); }
    if (AC.state !== "running") { try { AC.resume(); } catch (e) {} }
    return AC;
  }
  function analyser() {
    det = new VG.Detector(AC.sampleRate, { fmin: 75, fmax: 900, minRms: 0.0002, dip: 1 }); an = AC.createAnalyser();      // reads down to -74 dB; whether a sound counts as him is the gate's call (below), not a fixed level
    hpf = AC.createBiquadFilter(); hpf.type = "highpass"; hpf.frequency.value = 70; hpf.Q.value = 0.707; hpf.connect(an);      // rumble (traffic, a car, handling the phone) stays out of the level and the pitch
    an.fftSize = det.need > 4096 ? 8192 : 4096; an.smoothingTimeConstant = 0;
    const z = AC.createGain(); z.gain.value = 0; an.connect(z); z.connect(AC.destination);     // keeps the analyser running on Safari
    buf = new Float32Array(an.fftSize);
    try { cap = AC.createAnalyser(); cap.fftSize = 32768; cap.smoothingTimeConstant = 0; cap.connect(z); capBuf = new Float32Array(cap.fftSize); capPrev = new Float32Array(cap.fftSize); } catch (e) { cap = null; }     // the tape (below); without it a miss is played back on the piano
  }
  /* ----- his voice on tape, so a miss can be played back to him -----
     The page already reads the mic through an analyser. A second one with a long memory (0.68 s) is read on every tick of the listener and the
     readings are joined end to end by lining up their overlap sample for sample, so nothing new sits in the mic's path. The tape is kept in
     memory for the one note, and is never stored or sent anywhere. */
  let cap = null, capBuf = null, capPrev = null, TAPE = null, lastClip = null, hpf = null;
  const HOLDBACK = 256;                                          // the newest few ms of a reading may still be being written: never used
  function tapeNew() { if (cap && !TAPE) TAPE = new Float32Array(Math.ceil(AC.sampleRate * 16)); return { n: 0, t: 0, bad: 0, on: false }; }
  function lined(a, b, s) { const N = a.length; for (let i = 0; i < 40; i++) { const j = N - HOLDBACK - 40 - i * 41; if (a[j] !== b[j - s]) return false; } return true; }
  function tapeGrab(T, now, idle) {                             // idle: nobody is singing yet, so keep only the last half second
    if (!cap) return; const N = cap.fftSize, sr = AC.sampleRate; cap.getFloatTimeDomainData(capBuf);
    if (!T.on) T.on = true;                                     // the first reading is only something to line the next one up against
    else {
      const adv = Math.round((now - T.t) * sr); let shift = -1;
      for (let k = 0; k <= 24 && shift < 0; k++) { const c = k ? [adv + 128 * k, adv - 128 * k] : [adv]; for (let q = 0; q < c.length; q++) if (c[q] >= 0 && c[q] <= N - 2400 && lined(capPrev, capBuf, c[q])) { shift = c[q]; break; } }
      if (shift < 0) { T.bad++; shift = Math.max(0, Math.min(adv, N - HOLDBACK)); }      // no line-up (a long stall): the tape has a seam, and is not played
      if (shift > 0) { if (T.n + shift > TAPE.length) { T.bad++; } else { TAPE.set(capBuf.subarray(N - HOLDBACK - shift, N - HOLDBACK), T.n); T.n += shift; } }
    }
    capPrev.set(capBuf); T.t = now;
    if (idle && T.n > 3 * sr) { const k = Math.round(sr / 2); TAPE.copyWithin(0, T.n - k, T.n); T.n = k; }
  }
  /* the stretch between two clock times, levelled, as something he can be played; null when the tape is not clean or too short */
  function tapeClip(T, tA, tB) {
    if (!cap || !T || T.bad || !T.n) return null;
    const sr = AC.sampleRate, at = t => Math.round(T.n - 1 + HOLDBACK - (T.t - t) * sr), a = Math.max(0, at(tA)), b = Math.min(T.n, at(tB)), n = b - a;
    if (n < 0.5 * sr) return null;
    const buf = AC.createBuffer(1, n, sr), y = buf.getChannelData(0), f = Math.round(0.02 * sr); let mean = 0, pk = 1e-6;
    for (let i = 0; i < n; i++) mean += TAPE[a + i]; mean /= n;                          // some phone mics sit a little off zero
    for (let i = 0; i < n; i++) { const v = TAPE[a + i] - mean; y[i] = v; if (v > pk) pk = v; else if (-v > pk) pk = -v; }
    const g = Math.min(0.7 / pk, 60);                            // a take sung across the room is brought up as far as its hiss allows
    for (let i = 0; i < n; i++) y[i] *= g * Math.min(1, i / f, (n - 1 - i) / f);
    return (lastClip = { buf, dur: n / sr, gain: g });
  }
  /* his own voice off the tape, queued like every other sound. cents moves the pitch: his miss, undone. For the few cents a miss is, changing
     the speed is the cleanest way to do that (the take gets a percent or two shorter or longer, nothing else about it changes). */
  function own(clip, cents, gap) {
    const when = next(gap), src = AC.createBufferSource(), rate = Math.pow(2, cents / 1200); src.buffer = clip.buf; src.playbackRate.value = rate; src.connect(out); src.start(when); track(src);
    return took("own", when, when + clip.dur / rate, Math.round(cents));
  }
  const micLive = () => !!(mic && mic.active && mic.getAudioTracks()[0] && mic.getAudioTracks()[0].readyState === "live" && !mic.getAudioTracks()[0].muted);
  const heard = () => SIM != null ? !!an : micLive();
  /* must be called from a tap. The mic is asked for once and then kept for as long as the page is in front, so START and STOP never ask again. */
  async function audio() {
    ctx(); if (!an) analyser();
    if (SIM != null) { if (!simBus) { simBus = AC.createGain(); simBus.connect(hpf); if (cap) simBus.connect(cap); if (Q.loop === "1") { out.connect(hpf); if (cap) out.connect(cap); } if (Q.hiss) simHiss(+Q.hiss); } return; }
    if (micLive()) return;
    dropMic();
    try { if (navigator.audioSession) navigator.audioSession.type = "play-and-record"; } catch (e) {}
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("This browser won't give a web page the mic. Open the link in Safari.");
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    const tr = mic.getAudioTracks()[0]; if (tr) { tr.onended = micChip; tr.onmute = micChip; tr.onunmute = micChip; }
    ctx(); micNode = AC.createMediaStreamSource(mic); micNode.connect(hpf); if (cap) micNode.connect(cap);
  }
  function dropMic() { try { if (micNode) micNode.disconnect(); } catch (e) {} micNode = null; try { if (mic) mic.getTracks().forEach(t => t.stop()); } catch (e) {} mic = null; }
  function wake(on) { try { if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then(l => { wakeL = l; }).catch(() => {}); else if (!on && wakeL) { wakeL.release(); wakeL = null; } } catch (e) {} }
  const lat = () => Math.min(0.4, (AC.outputLatency || 0) + (AC.baseLatency || 0));

  /* ---------- the sounds it can make: fetched when the page opens, decoded on the first START ---------- */
  const PN = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  /* FluidR3 GM acoustic grand (CC BY 3.0), C3 to C5. Each sample is a little sharp; these are the cents, measured through this page's own listener. */
  const OFF = { 48: 12, 49: 11, 50: 10, 51: 7, 52: 7, 53: 6, 54: 6, 55: 10, 56: 10, 57: 10, 58: 10, 59: 12, 60: 11, 61: 11, 62: 10, 63: 21, 64: 21, 65: 22, 66: 20, 67: 5, 68: 5, 69: 5, 70: 5, 71: 18, 72: 19 };
  /* what is still left after that, note by note (and for the notes above C5, which are the C5 sample sped up): the piano against an exact tone, both read by the listener */
  const TRIM = { 47: 0.9, 51: -0.8, 53: -0.8, 54: -0.9, 58: 0.9, 60: 1.2, 61: 1.4, 64: 0.9, 65: 2.5, 66: 2.5, 68: 1.0, 69: 1.2, 71: 2.1, 72: 4.0, 73: 4.6, 74: 6.9, 75: 8.0, 76: 7.7, 77: 8.1 };
  const P = {}; let SAY = null, CLIPS = null, rawP = null, rawS = null, SAYGAIN = 1;
  const grab = (u, json) => fetch(u).then(r => { if (!r.ok) throw new Error("load " + u); return json ? r.json() : r.arrayBuffer(); });
  function prefetch() {
    rawP = {}; for (let m = 48; m <= 72; m++) { rawP[m] = grab("piano/" + PN[m % 12] + (Math.floor(m / 12) - 1) + ".mp3"); rawP[m].catch(() => {}); }
    rawS = Promise.all([grab("say/say.mp3?v=" + VER), grab("say/say.json?v=" + VER, true)]); rawS.catch(() => {});
  }
  const decode = ab => new Promise((res, rej) => { try { const p = AC.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); } catch (e) { rej(e); } });
  async function loadSounds() {
    if (!rawP) prefetch();
    for (let m = 48; m <= 72; m++) if (!P[m]) { const b = await decode(await rawP[m]), x = b.getChannelData(0); let pk = 1e-6; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; } P[m] = { buf: b, g: 0.8 / pk }; }
    if (!SAY) { const r = await rawS; SAY = await decode(r[0]); CLIPS = r[1].clips; if (r[1].gain) SAYGAIN = r[1].gain; }
  }

  /* ---------- the queue: one sound at a time ---------- */
  let busy = 0; const live = new Set();
  const next = (gap, lead) => Math.max(AC.currentTime + (lead == null ? 0.05 : lead), busy + (gap == null ? 0.05 : gap));
  function took(k, a, b, x) { busy = Math.max(busy, b); TL.push({ k, a, b, x: x == null ? null : x }); if (TL.length > 4000) TL.splice(0, 1000); return b; }
  function track(src) { live.add(src); src.onended = () => { live.delete(src); }; }
  function hush() { live.forEach(s => { try { s.stop(); } catch (e) {} }); live.clear(); if (AC) busy = AC.currentTime; }

  /* one piano note at any pitch, fractions of a semitone included: the nearest sample, tuned by its playback speed. Returns when it has died away. */
  function pnote(when, midi, dur, level) {
    const s = Math.max(48, Math.min(72, Math.round(midi))), smp = P[s], cents = (midi - s) * 100 - (OFF[s] || 0) + (TRIM[Math.round(midi)] || 0);
    const src = AC.createBufferSource(), g = AC.createGain(); src.buffer = smp.buf; src.playbackRate.value = Math.pow(2, cents / 1200);
    const lv = smp.g * (level || 1), end = when + dur; g.gain.setValueAtTime(lv, when); g.gain.setValueAtTime(lv, end); g.gain.linearRampToValueAtTime(0, end + 0.16);
    src.connect(g); g.connect(out); src.start(when); src.stop(end + 0.18); track(src); return end + 0.18;
  }
  /* the other reference sound, off by default: a sung "ah" (voice-like harmonics through the three formants of a man's "ah"). seq: [{m, d}], legato. */
  function ah(when, seq, level) {
    if (!wave) { const n = 48, re = new Float32Array(n), im = new Float32Array(n); for (let k = 1; k < n; k++) im[k] = 1 / Math.pow(k, 1.55); wave = AC.createPeriodicWave(re, im); }
    const o = AC.createOscillator(), g = AC.createGain(), mix = AC.createGain(); o.setPeriodicWave(wave);
    [[730, 100, 1.0], [1090, 120, 0.6], [2440, 180, 0.25]].forEach(f => { const b = AC.createBiquadFilter(), a = AC.createGain(); b.type = "bandpass"; b.frequency.value = f[0]; b.Q.value = f[0] / f[1]; a.gain.value = f[2]; o.connect(b); b.connect(a); a.connect(mix); });
    const direct = AC.createGain(); direct.gain.value = 0.22; o.connect(direct); direct.connect(mix);
    mix.gain.value = 1.5; mix.connect(g); g.connect(out);
    let t = when; o.frequency.setValueAtTime(VG.midiToHz(seq[0].m), when);
    seq.forEach((n, i) => { if (i) { o.frequency.setValueAtTime(VG.midiToHz(seq[i - 1].m), t); o.frequency.exponentialRampToValueAtTime(VG.midiToHz(n.m), t + 0.03); } t += n.d; });
    const lv = 0.5 * (level || 1); g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(lv, when + 0.05); g.gain.setValueAtTime(lv, t - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.start(when); o.stop(t + 0.16); track(o); return t + 0.16;
  }
  /* the note (or run) he has to sing, queued behind whatever is still sounding. Returns the time it ends. */
  function ref(seq, level, gap) {
    const when = next(gap == null ? 0.12 : gap); let t = when, end = when;
    if (S.ref === "voice") end = ah(when, seq, level); else { const lv = (level || 1) * (seq.length > 1 ? 0.85 : 1); seq.forEach(n => { end = pnote(t, n.m, n.d, lv); t += n.d; }); }    // a run's notes overlap a little, so each sits a touch lower
    return took("ref", when, end, seq.length);
  }
  /* a recorded word or phrase, queued. Returns the time it ends, or null when the voice is off. */
  function say(name, gap) {
    const c = CLIPS && CLIPS[name]; if (!S.voice || !c || !SAY) return null;
    const when = next(gap), src = AC.createBufferSource(), g = AC.createGain(); src.buffer = SAY; g.gain.value = SAYGAIN; src.connect(g); g.connect(out);
    src.start(when, c[0], c[1]); track(src); return took("say", when, when + c[1], name);
  }
  /* cues made of noise, not notes, so they never plant a pitch in his ear */
  function burst(when, dur, type, freq, gain) {
    if (!noise) { noise = AC.createBuffer(1, AC.sampleRate, AC.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); s.buffer = noise; f.type = type; f.frequency.value = freq; f.Q.value = 0.9;
    g.gain.setValueAtTime(gain, when); g.gain.exponentialRampToValueAtTime(0.0001, when + dur); s.connect(f); f.connect(g); g.connect(out); s.start(when, Math.random() * 0.4, dur + 0.02); track(s);
  }
  function cue(kind, gap) {
    if (kind === "click") { const t = next(0, 0.015); burst(t, 0.05, "bandpass", 1700, 2.2); burst(t, 0.025, "highpass", 4500, 0.7); return took("click", t, t + 0.07); }   // long enough: let go
    const t = next(gap); let d;                                                                 // the rest stand in for words when the voice is off
    if (kind === "hit" || kind === "clean") { burst(t, 0.05, "highpass", 3200, 0.5); burst(t + 0.11, 0.07, "highpass", 3200, 0.6); d = 0.3; }
    else if (/flat/.test(kind)) { burst(t, 0.22, "lowpass", 190, 1.6); d = 0.35; }
    else if (/sharp/.test(kind)) { burst(t, 0.07, "bandpass", 5200, 0.9); d = 0.25; }
    else if (kind === "tick") { burst(t, 0.03, "highpass", 2500, 0.18); d = 0.06; }
    else { burst(t, 0.16, "lowpass", 260, 1.2); burst(t + 0.2, 0.16, "lowpass", 260, 1.2); d = 0.45; }
    return took("cue", t, t + d, kind);
  }

  /* ---------- waiting on the audio clock, so a stalled phone delays the session instead of scrambling it ---------- */
  const sleep = s => new Promise(r => setTimeout(r, Math.max(0, s) * 1000));
  const alive = id => RUN === id;
  async function untilAC(t, id) {
    let stuck = 0;
    while (alive(id) && AC.currentTime < t) {
      if (AC.state !== "running") { try { AC.resume(); } catch (e) {} stuck += 50; if (stuck > 3000) { halt(id, "SOUND CUT OFF", "Something else took the phone's audio. Tap START."); return; } await sleep(0.05); continue; }
      stuck = 0; await sleep(Math.min(0.05, Math.max(0.004, t - AC.currentTime)));
    }
  }
  async function wait(e, id) { if (e != null) await untilAC(e, id); return alive(id); }
  async function tellAll(id, kind, clips, gap) {            // several clips back to back ("Hit." "Four flat."); with the voice off, one sound for the lot
    log("tell", { kind, clip: clips.join("+") }); let e = null;
    clips.forEach((c, i) => { const x = say(c, i ? 0.06 : gap); if (x != null) e = x; });
    if (e == null) e = cue(kind, gap); await untilAC(e, id); return alive(id);
  }
  async function tell(id, kind, clip, gap) { log("tell", { kind, clip }); let e = say(clip, gap); if (e == null) e = cue(kind, gap); await untilAC(e, id); return alive(id); }   // say it; with the voice off, the sound for it

  /* ---------- test singer: a plain tone straight into the listener, never to the speaker ---------- */
  function simHiss(rms) { const n = AC.sampleRate * 2, b = AC.createBuffer(1, n, AC.sampleRate), d = b.getChannelData(0), a = rms * Math.sqrt(3); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * a; const src = AC.createBufferSource(); src.buffer = b; src.loop = true; src.connect(simBus); src.start(); }
  const SIMLVS = Q.lvl ? Q.lvl.split(",").map(Number) : [0.3]; let simK = 0, SIMLV = SIMLVS[0];      // how loud the simulated singer is, note by note (0.3 = close to the mic)
  function simSing(when, seq, cents, lastOnly) {
    const o = AC.createOscillator(), g = AC.createGain(); o.type = "triangle"; o.connect(g); g.connect(simBus); let t = when; SIMLV = SIMLVS[simK++ % SIMLVS.length];
    const f = i => VG.midiToHz(seq[i].m + (lastOnly && i < seq.length - 1 ? 0 : cents) / 100);
    o.frequency.setValueAtTime(f(0), when);
    seq.forEach((n, i) => { if (i) { o.frequency.setValueAtTime(f(i - 1), t); o.frequency.exponentialRampToValueAtTime(f(i), t + 0.02); } t += n.d; });
    g.gain.setValueAtTime(SIMLV / 3000, when); g.gain.exponentialRampToValueAtTime(SIMLV, when + 0.03); g.gain.setValueAtTime(SIMLV, t - 0.03); g.gain.exponentialRampToValueAtTime(SIMLV / 3000, t); o.start(when); o.stop(t + 0.05);
  }
  let simN = 0; const simSeq = SIM && SIM.indexOf("seq:") === 0 ? SIM.slice(4).split(",").map(Number) : null;
  const simCents = () => simSeq ? simSeq[simN++ % simSeq.length] : SIM === "rand" ? [0, 0, 5, -8, -22, 26, -40, 45][Math.floor(Math.random() * 8)] : +SIM || 0;
  function simPlan(openAt, seq, lastOnly) {
    if (Q.silent === "1") return; let t = Q.early === "1" ? AC.currentTime + 0.03 : openAt + 0.35;      // early: he comes in the moment the piano stops, before it has opened up
    if (Q.blip === "1") { simSing(openAt + 0.1, [{ m: seq[0].m, d: 0.25 }], 0); t = openAt + 1.3; }
    if (Q.short && !lastOnly) seq = [{ m: seq[0].m, d: +Q.short }];
    simSing(t, seq, simCents(), lastOnly); log("sim", { at: t - openAt });
  }

  /* ---------- screen ---------- */
  function show(cls, word, sub) { const w = $("#word"); w.className = cls || ""; w.textContent = word; if (sub != null) $("#sub").textContent = sub; }
  function big(text, small) { const n = $("#note"); n.textContent = text; n.classList.toggle("small", small === true); n.classList.toggle("mid", small === "mid"); }
  function bar(x) { const b = $("#bar"); b.classList.toggle("on", x >= 0); if (x >= 0) b.firstElementChild.style.width = Math.round(Math.min(1, x) * 100) + "%"; }
  function micChip() { const on = heard(), m = $("#mic"); m.classList.toggle("on", on); if (!on) m.classList.remove("hear"); m.querySelector("b").textContent = on ? "MIC ON" : "MIC OFF"; }
  const hear = on => { $("#mic").classList.toggle("hear", !!on); };
  const mmss = s => Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + Math.floor(s % 60);
  let shown = null;
  function tally(keep) {                                      // keep: redraw the clock only, leave the score as it was (while he is making his call, so the score cannot tip him off)
    if (!keep || !shown) shown = { hits: ses.hits, holds: ses.holds, lhits: ses.lhits, leaps: ses.leaps, right: ses.right, calls: ses.calls, clean: ses.clean, runs: ses.runs };
    $("#tHolds").textContent = shown.hits + "/" + shown.holds; $("#tLeaps").textContent = shown.lhits + "/" + shown.leaps; $("#tCalls").textContent = shown.right + "/" + shown.calls; $("#tRuns").textContent = shown.clean + "/" + shown.runs;
    $("#cHolds").hidden = !(inMode("holds") || shown.holds); $("#cLeaps").hidden = !(inMode("leaps") || shown.leaps); $("#cRuns").hidden = !(inMode("runs") || shown.runs); $("#cCalls").hidden = !((S.callFirst && S.mode !== "runs") || shown.calls); $("#tTime").textContent = mmss(ses.base + (ses.t0 ? (Date.now() - ses.t0) / 1000 : 0)); }
  const SEGS = [["#segHold", () => S.hold], ["#segStrict", () => S.strict], ["#segVoice", () => S.voice ? 1 : 0], ["#segName", () => S.sayName ? 1 : 0], ["#segCmp", () => S.cmp], ["#segLine", () => S.line], ["#segRef", () => S.ref], ["#segMode", () => S.mode], ["#segCall", () => S.callFirst ? 1 : 0], ["#segStreak", () => S.streak], ["#segCents", () => S.sayCents ? 1 : 0]];
  /* ----- the map: where he sits on each note -----
     One bar per note of his range: the middle of his last tries there, in cents (up is sharp, down is flat, the band is the hit window).
     It answers "am I flat everywhere, or on the low ones, or up top" from his own tries, and the line under it says the same in words. */
  const say5 = c => Math.abs(c) < 5 ? "on it" : Math.abs(Math.round(c)) + (c < 0 ? " flat" : " sharp");
  function pitchMap() {
    const cv = $("#map"), rows = []; for (let m = S.lo; m <= S.hi; m++) { const s = S.notes[m], c = s && s.c ? s.c.slice(-8) : []; rows.push({ m, n: c.length, c: c.length ? EAR.median(c) : null, d: s && s.d && s.d.length ? EAR.median(s.d.slice(-8)) : null }); }
    const have = rows.filter(r => r.n >= 2);
    if (!have.length) $("#mapNote").textContent = "Sing a few rounds of Holds and this fills in: where you sit on each note, from the tries you make without the line.";
    else {
      const third = k => { const a = S.lo + Math.round((S.hi - S.lo + 1) * k / 3), b = S.lo + Math.round((S.hi - S.lo + 1) * (k + 1) / 3) - 1, v = have.filter(r => r.m >= a && r.m <= b).map(r => r.c); return v.length >= 2 ? ["Low", "Middle", "High"][k] + " (" + VG.noteName(a) + " to " + VG.noteName(b) + "): " + say5(EAR.median(v)) : ""; };
      const dr = have.filter(r => r.d != null).map(r => r.d), sag = dr.length ? EAR.median(dr) : 0;
      const parts = [third(0), third(1), third(2)].filter(Boolean); if (!parts.length) parts.push(have.slice(0, 4).map(r => VG.noteName(r.m) + ": " + say5(r.c)).join(", "));
      $("#mapNote").textContent = parts.join(". ") + ". " + (Math.abs(sag) >= 8 ? "Across a hold you " + (sag < 0 ? "sag " : "climb ") + Math.abs(Math.round(sag)) + " cents." : "Once you land, you hold it steady.") + " Bars are the middle of your last tries on each note, in cents.";
    }
    const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;                 // the section is closed: drawn when it opens
    const d = Math.min(3, window.devicePixelRatio || 1); cv.width = Math.round(w * d); cv.height = Math.round(h * d);
    const g = cv.getContext("2d"), W = cv.width, H = cv.height, R = 50, top = 12 * d, bot = H - 16 * d, mid = (top + bot) / 2, y = c => mid - Math.max(-R, Math.min(R, c)) / R * (bot - top) / 2, n = rows.length, bw = W / n;
    g.clearRect(0, 0, W, H);
    g.fillStyle = "rgba(73, 214, 128, .14)"; g.fillRect(0, y(S.strict), W, y(-S.strict) - y(S.strict));
    g.strokeStyle = "rgba(244, 241, 234, .38)"; g.lineWidth = d; g.beginPath(); g.moveTo(0, mid); g.lineTo(W, mid); g.stroke();
    g.font = "600 " + 9 * d + "px -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif"; g.textAlign = "center";
    rows.forEach((r, i) => {
      const x = i * bw + bw / 2, nm = VG.noteName(r.m), nat = nm.indexOf("#") < 0;
      g.fillStyle = "rgba(157, 153, 143, " + (nat ? ".95" : ".45") + ")"; g.fillText(nat ? (nm[0] === "C" ? nm : nm[0]) : "\u00b7", x, H - 4 * d);
      if (r.c == null || r.n < 2) return;
      const inwin = Math.abs(Math.round(r.c)) <= S.strict, y0 = y(r.c), bh = Math.max(2 * d, Math.abs(y0 - mid));
      g.fillStyle = inwin ? "#49d680" : "#ffa23a"; g.globalAlpha = r.n >= 4 ? 1 : 0.55;
      const bx = x - Math.max(2 * d, bw * 0.31), bwid = Math.max(4 * d, bw * 0.62), by = r.c >= 0 ? mid - bh : mid, rad = Math.min(3 * d, bh);
      g.beginPath(); if (g.roundRect) g.roundRect(bx, by, bwid, bh, r.c >= 0 ? [rad, rad, 0, 0] : [0, 0, rad, rad]); else g.rect(bx, by, bwid, bh); g.fill(); g.globalAlpha = 1;
      if (!inwin) { g.fillStyle = "#f4f1ea"; g.fillText(String(Math.abs(Math.round(r.c))), x, r.c >= 0 ? Math.max(9 * d, y0 - 3 * d) : Math.min(bot + 0 * d, y0 + 10 * d)); }      // the number only on the notes that are out
    });
    g.textAlign = "left"; g.fillStyle = "rgba(157, 153, 143, .9)"; g.font = "700 " + 8 * d + "px -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif"; g.fillText("SHARP", 2 * d, 9 * d); g.fillText("FLAT", 2 * d, bot + 1 * d);
  }
  function settings() {
    $("#loV").textContent = VG.noteName(S.lo); $("#hiV").textContent = VG.noteName(S.hi); $("#lvV").textContent = (S.run.level + 1) + " of " + EAR.RUNS.length;
    SEGS.forEach(x => { document.querySelectorAll(x[0] + " button").forEach(b => b.classList.toggle("on", b.dataset.v === String(x[1]()))); });
    const rows = Object.keys(S.notes).map(m => { const r = S.notes[m].r || []; return { m: +m, n: r.length, hit: r.reduce((a, b) => a + b, 0) }; }).filter(x => x.n >= 4).sort((a, b) => a.hit / a.n - b.hit / b.n).slice(0, 4);
    const LN = { d57: "down a fourth or fifth", d34: "down a third", d12: "a step down", u12: "a step up", u34: "up a third", u57: "up a fourth or fifth" };
    $("#stage").textContent = S.stage ? "Leaps follow your " + S.stage.src + ". In tune there: " + EAR.LEAPS.filter(L => S.stage.c[L.k] && S.stage.c[L.k][0] >= 8).sort((a, b) => S.stage.c[a.k][1] - S.stage.c[b.k][1]).map(L => { const x = S.stage.c[L.k]; return LN[L.k] + " " + x[1] + " %" + (x[2] > 12 ? " (lands sharp)" : x[2] < -12 ? " (lands flat)" : ""); }).join(", ") + ". Cold starts " + S.stage.base + " %. The lower the number, the more that leap comes up."
      : "Leaps: fourths, fifths and thirds come up most, steps least.";
    const lands = EAR.LEAPS.filter(L => S.leaps[L.k] && S.leaps[L.k].c && S.leaps[L.k].c.length >= 3).map(L => LN[L.k] + " " + say5(EAR.median(S.leaps[L.k].c.slice(-8))));
    if (lands.length) $("#stage").textContent += " Where you land here: " + lands.join(", ") + ".";
    pitchMap();
    $("#weak").textContent = rows.length ? "Your weakest notes lately: " + rows.map(x => VG.noteName(x.m) + " " + x.hit + " of " + x.n).join(", ") + ". They come up more often." : "After a few rounds your weakest notes show here, and they come up more often.";
  }

  /* ---------- listening ---------- */
  let running = false, starting = false, RUN = 0, quiet = 0, ses = null;
  /* ----- the session log: kept on this phone only, never sent anywhere -----
     Every judged rep is written into the current session's row the moment it is judged, so a reload, a dropped tab or a second START loses nothing.
     A START within ten minutes of the last one carries the same session on, score and clock included; later than that starts a new row. */
  const SAME = (+Q.same || 600) * 1000, KEEP = 200;
  function sesFrom(p, t0) {
    return p ? { holds: p.h, hits: p.hi, leaps: p.l || 0, lhits: p.lh || 0, runs: p.r, clean: p.c, calls: p.ca || 0, right: p.cr || 0, noTap: 0, asked: 2, t0, base: p.s || 0, marks: p.mk || 0, rec: p }
             : { holds: 0, hits: 0, leaps: 0, lhits: 0, runs: 0, clean: 0, calls: 0, right: 0, noTap: 0, asked: 0, t0, base: 0, marks: 0, rec: null };
  }
  function recent() { const p = S.hist.length ? S.hist[S.hist.length - 1] : null; return p && Date.now() - p.e < SAME ? p : null; }
  function bank(note, hit, quiet, kind) {                       // kind: this was a leap of that kind, counted under it instead of under a note                                    // write the session as it stands; with a note, count that hold under its note too
    const now = Date.now();
    if (!ses.rec) { if (!(ses.holds + ses.runs + ses.leaps)) return; ses.rec = { t: ses.t0 || now, n: {} }; S.hist.push(ses.rec); if (S.hist.length > KEEP) S.hist.splice(0, S.hist.length - KEEP); }
    const r = ses.rec; r.e = now; r.s = Math.round(ses.base + (ses.t0 ? (now - ses.t0) / 1000 : 0)); r.h = ses.holds; r.hi = ses.hits; r.l = ses.leaps; r.lh = ses.lhits; r.r = ses.runs; r.c = ses.clean; r.ca = ses.calls; r.cr = ses.right; r.mk = ses.marks;
    if (kind) { const L = r.lv || (r.lv = {}), x = L[kind] || (L[kind] = [0, 0]); x[1]++; if (hit) x[0]++; }
    else if (note != null) { const x = r.n[note] || (r.n[note] = [0, 0]); x[1]++; if (hit) x[0]++; }
    save(); if (!quiet) history();
  }
  const pct = (a, b) => b ? Math.round(100 * a / b) + " %" : "";
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  function history() {
    const H = S.hist, T = S.tot, box = $("#sessions"), all = T.holds || T.leaps ? "All time: " + [T.holds ? T.hits + " of " + T.holds + " holds hit (" + pct(T.hits, T.holds) + ")" : "", T.leaps ? T.lhits + " of " + T.leaps + " leaps landed" : ""].filter(Boolean).join(", ") + "." : "";
    const when = t => { const d = new Date(t); return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) + " · " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); };
    const mins = sec => sec < 90 ? Math.max(1, Math.round(sec)) + " sec" : Math.round(sec / 60) + " min";
    $("#histSum").textContent = "Sessions" + (H.length ? " (" + H.length + ")" : "");
    $("#saved").textContent = !canSave ? "This browser is not letting the page save anything, so sessions will not be kept. Open it in Safari, not in a private tab." : H.length ? "Saved on this phone as you go. " + all : T.holds || T.leaps ? all + " Sessions are logged from now on, saved on this phone as you go." : "Every session is saved on this phone as you go.";
    box.textContent = "";
    H.slice(-30).reverse().forEach(r => {
      const row = el("div", "srow"), top = el("div", "top");
      top.appendChild(el("span", "", when(r.t) + " · " + mins(r.s))); top.appendChild(el("b", "", r.h ? pct(r.hi, r.h) : r.l ? pct(r.lh, r.l) : "")); row.appendChild(top);
      row.appendChild(el("div", "det", [r.h ? "Holds " + r.hi + " of " + r.h : "", r.l ? "Leaps " + r.lh + " of " + r.l : "", r.ca ? "Calls right " + r.cr + " of " + r.ca : "", r.r ? "Runs " + r.c + " of " + r.r : ""].filter(Boolean).join(" · ")));
      if (r.h || r.l) { const m = el("div", "meter"), i = el("i"); i.style.width = Math.round(100 * (r.h ? r.hi / r.h : r.lh / r.l)) + "%"; m.appendChild(i); row.appendChild(m); }
      box.appendChild(row);
    });
    if (H.length > 30) box.appendChild(el("p", "note", "Showing the last 30 of " + H.length + "."));
  }
  function frame(target, range) {                              // one pitch reading from the last 64 ms of the mic
    an.getFloatTimeDomainData(buf);
    const p = target != null ? det.detectNear(buf, buf.length - det.need, target, 3.5) : det.detect(buf, buf.length - det.need, range);
    return p && p.clarity >= 0.75 ? p : null;
  }
  /* How loud a sound has to be to count as him starting. Two things could be mistaken for him:
     - the tail of its own piano note, still dying away in the room when it opens up. The listener notes how loud the last moment before
       opening was, and for a fraction of a second he has to be over that. The bar falls away fast, so if that sound was him coming in
       early, he is counted a tenth of a second later instead of never;
     - a steady hum in the room. The room is measured in the quiet before each note (the lowest of the last three readings, in case he
       was humming through one), and he has to be over it. That bar is capped low, so it can never lock out a real voice. */
  const rooms = []; let room = 0;
  function sniff() { if (!an || AC.currentTime - busy < 0.2 + lat()) return; an.getFloatTimeDomainData(buf); det.load(buf, buf.length - det.need); rooms.push(det.rms || 0); if (rooms.length > 3) rooms.shift(); room = Math.min.apply(null, rooms); }
  /* And how loud he himself has to be: there is no fixed level. A phone's bare mic gives very little once he is not singing straight into
     it, so the bar sits at four times the room's own level (12 dB over it: checked on his real notes, a note that far over the room reads
     within about 5 cents of its clean reading, and closer than that it does not), and never under -66 dB. It also follows him: a fifth of the level of his own last few notes,
     so with the phone at his mouth a TV next door does not open it (never stricter than the old fixed bar, -50 dB), and with the phone
     across the room it stays wide open. When it has not heard him, it forgets how loud he was. */
  const FLOOR_MIN = 0.0005, FLOOR_MAX = 0.003, ROOMX = 4, mine = []; let floor = FLOOR_MIN, lastMic = null;
  const bar0 = () => Math.max(floor, Math.min(0.02, ROOMX * room));
  /* pass(r, dt): does a pitched reading at level r, dt seconds after opening, count as him starting? Over the bar: yes. Under his own bar but
     over the room's, and it keeps coming for 0.6 s: that is him singing quieter or from further off than before, so his bar is dropped and he
     counts from there (a TV does not hold one pitch for that long). miss(): a tick with nothing pitched in it. */
  function gate() {
    let hi = 0, run = 0; const tail = dt => 2 * hi * Math.exp(-dt / 0.15);
    return { feed: r => { if (r > hi) hi = r; }, hi: () => hi, at: dt => Math.max(bar0(), tail(dt)), miss: () => { run = 0; },
      pass: (r, dt) => {
        if (r >= Math.max(bar0(), tail(dt))) { run = 0; return true; }
        if (r >= Math.max(FLOOR_MIN, Math.min(0.02, ROOMX * room), tail(dt))) { if (++run >= 36) { run = 0; deaf(); log("lowered"); return true; } } else run = 0;
        return false;
      } };
  }
  const dB = x => x > 1e-7 ? Math.round(20 * Math.log(x) / Math.LN10) + " dB" : "silent";
  /* after every try: what the mic gave (lv: his readings while he counted as singing, pk: the loudest moment of the whole window) */
  function micNote(got, lv, pk) {
    const v = got && lv.length ? EAR.median(lv) : null, was = bar0();
    if (v != null) { mine.push(v); if (mine.length > 5) mine.shift(); floor = Math.max(FLOOR_MIN, Math.min(FLOOR_MAX, 0.2 * EAR.median(mine))); }
    lastMic = { voice: v, peak: pk, room, bar: was }; log("mic", { voice: v == null ? null : dB(v), peak: dB(pk), room: dB(room), bar: dB(was), next: dB(bar0()) }); micLine();
  }
  function deaf() { mine.length = 0; floor = FLOOR_MIN; }
  function micLine() {
    const m = lastMic; $("#lvl").textContent = !m ? "Mic levels show here after your first note."
      : (m.voice != null ? "Mic on the last try: your voice " + dB(m.voice) : "Mic on the last try: nothing counted as singing, loudest sound " + dB(m.peak)) + ", the room " + dB(m.room) + ". It counted sound above " + dB(m.bar) + ".";
  }
  /* A stalled audio clock would leave a listener waiting forever; this notices and stops the session with a reason. */
  function stall(id) { let t = 0; return () => { if (AC.state === "running") { t = 0; return false; } try { AC.resume(); } catch (e) {} t += 16; if (t > 3000) halt(id, "SOUND CUT OFF", "Something else took the phone's audio. Tap START."); return true; }; }

  /* ----- the live line: where his note sits against the target, drawn as he holds it -----
     Seeing the pitch is the fastest way to find a note; having to find it without the picture is what makes it stick. So the first try at a
     note gets the line, and the tries after it are blind. Up is sharp, down is flat, the band is the hit window. */
  const TR = { g: null, w: 0, h: 0, d: 1 };
  function traceOn(on) {
    const cv = $("#trace"); $("#subbox").classList.toggle("live", !!on); cv.hidden = !on; if (!on) return;
    const r = cv.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1); cv.width = Math.max(10, Math.round(r.width * d)); cv.height = Math.max(10, Math.round(r.height * d));
    TR.g = cv.getContext("2d"); TR.w = cv.width; TR.h = cv.height; TR.d = d; traceDraw([], NEED());
  }
  function traceDraw(fr, need) {
    const g = TR.g, w = TR.w, h = TR.h, d = TR.d, R = 60; if (!g) return;
    const y = c => h / 2 - Math.max(-R, Math.min(R, c)) / R * (h / 2 - 4 * d), x = t => Math.min(1, t / need) * (w - 12 * d) + 6 * d;
    g.clearRect(0, 0, w, h);
    g.fillStyle = "rgba(73, 214, 128, .15)"; g.fillRect(0, y(S.strict), w, y(-S.strict) - y(S.strict));                 // the hit window
    g.strokeStyle = "rgba(244, 241, 234, .38)"; g.lineWidth = d; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();     // the note itself
    g.strokeStyle = "rgba(244, 241, 234, .22)"; g.beginPath(); g.moveTo(x(need), 0); g.lineTo(x(need), h); g.stroke();                   // where the click comes
    g.font = "700 " + 9 * d + "px -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif"; g.fillStyle = "rgba(157, 153, 143, .9)"; g.textAlign = "left"; g.fillText("SHARP", 2 * d, 10 * d); g.fillText("FLAT", 2 * d, h - 3 * d);
    if (!fr.length) return;
    g.lineWidth = 2.5 * d; g.lineJoin = "round"; g.lineCap = "round"; g.strokeStyle = "#f4f1ea"; g.beginPath();
    let pen = false, lt = -1;
    for (let i = 0; i < fr.length; i++) { const f = fr[i], X = x(f.t), Y = y(f.c); if (pen && f.t - lt > 0.15) pen = false; if (pen) g.lineTo(X, Y); else g.moveTo(X, Y); pen = true; lt = f.t; }
    g.stroke();
    const l = fr[fr.length - 1]; g.fillStyle = Math.abs(l.c) <= S.strict ? "#49d680" : "#ffa23a"; g.beginPath(); g.arc(x(l.t), y(l.c), 5 * d, 0, 6.2832); g.fill();
  }

  /* Open up at openAt, wait for him to start, then follow the note until he has held it long enough or let go.
     -> {fr, full, dur}; fr is empty when he never sang a real note. */
  function listenHold(id, note, openAt, live) {                // live: draw the line as he holds
    return new Promise(res => {
      const need = NEED(), g = gate(), stuck = stall(id), T = tapeNew(), lv = []; let seg = null, shown = false, since = openAt, tried = 0, pk = 0;
      if (SIM != null) simPlan(openAt, [{ m: note, d: need + 0.5 }]);
      const iv = setInterval(() => {
        const end = r => { clearInterval(iv); hear(false); if (live) traceOn(false); if (r && seg) { r.tape = T; r.t0 = seg.t0; r.last = seg.last; } if (r) micNote(r.fr.length > 0, lv, pk); res(r); };
        if (!alive(id)) return end(null);
        if (stuck()) return;
        const now = AC.currentTime, p = frame(note), ok = p && Math.abs(p.midi - note) < 15;
        if (now < openAt) { if (now > openAt - 0.12) g.feed(det.rms || 0); return; }
        tapeGrab(T, now, !seg); if (det.rms > pk) pk = det.rms;
        if (!shown) { shown = true; show("sing", "SING", "Hold it till the click."); bar(0); log("open", { note, live: !!live }); if (live) traceOn(true); }
        if (!ok) g.miss();
        if (ok) {
          if (!seg && g.pass(p.rms, now - openAt)) seg = { t0: now, last: now, fr: [] };
          if (seg) { seg.last = now; seg.fr.push({ t: now - seg.t0, c: 100 * (p.midi - note) }); lv.push(p.rms); if (live) traceDraw(seg.fr, need); }
        }
        hear(ok && seg);
        if (seg) {
          const dur = EAR.voicedSeconds(seg.fr);
          bar(dur >= 0.2 ? (now - seg.t0) / need : 0);
          if (now - seg.t0 >= need && dur >= 0.75 * need) { cue("click"); return end({ fr: seg.fr, full: true, dur }); }
          if (now - seg.last > GAPMAX) {
            if (dur >= MINNOTE) return end({ fr: seg.fr, full: false, dur });
            log("ignored", { dur: Math.round(dur * 100) / 100 }); since = now; bar(0); seg = null; lv.length = 0; if (live) traceDraw([], need);      // too short to be a note: keep waiting
            if (dur >= 0.4) { tried = Math.max(tried, dur); show("sing", "SING", "That was too short to read. Sing it again and hold it till the click."); }   // long enough to have been a real try
          }
        }
        if (!seg && now - since > (tried ? 2.5 : PATIENCE)) return end({ fr: [], full: false, dur: 0, tried });      // after a real but too-short try it answers sooner
        if (now - openAt > PATIENCE + need + 8) return end(seg ? { fr: seg.fr, full: false, dur: EAR.voicedSeconds(seg.fr) } : { fr: [], full: false, dur: 0 });
      }, 16);
    });
  }
  /* A leap: he sings the first note, then the second, and holds the second. Everything he sings is followed (EAR.LeapTracker); the hold is
     timed from where he lands. -> the same shape as listenHold, with fr = the landing. leap: he was heard on the first note too.
     lost: he sang for a second or more and never settled on the second note; then fr is everything he sang, so it is judged as a wrong note. */
  function listenLeap(id, from, to, openAt, live) {
    return new Promise(res => {
      const need = NEED(), g = gate(), stuck = stall(id), T = tapeNew(), lo = Math.min(from, to) - 5, hi = Math.max(from, to) + 5, lv = [];
      let tr = null, t0 = 0, lastV = 0, lastOn = 0, shown = false, since = openAt, tried = 0, pk = 0;
      if (SIM != null) simPlan(openAt, Q.noleap === "1" ? [{ m: from, d: need + 0.9 }] : [{ m: from, d: 0.45 }, { m: to, d: need + 0.5 }], true);
      const iv = setInterval(() => {
        const end = r => { clearInterval(iv); hear(false); if (live) traceOn(false); if (r && tr && tr.t0 != null && !r.lost) { r.tape = T; r.t0 = t0 + tr.t0; r.last = lastOn; } if (r) micNote(r.fr.length > 0, lv, pk); res(r); };
        if (!alive(id)) return end(null);
        if (stuck()) return;
        const now = AC.currentTime, p = frame(null, { min: lo, max: hi });
        if (now < openAt) { if (now > openAt - 0.12) g.feed(det.rms || 0); return; }
        tapeGrab(T, now, !tr); if (det.rms > pk) pk = det.rms;
        if (!shown) { shown = true; show("sing", "SING", "Both notes. Hold the second till the click."); bar(0); log("open", { leap: [from, to], live: !!live }); if (live) traceOn(true); }
        if (!p) g.miss();
        if (p) {
          if (!tr && g.pass(p.rms, now - openAt)) { tr = new EAR.LeapTracker(from, to); t0 = now; }
          if (tr) { lastV = now; lv.push(p.rms); const was = tr.fr.length; tr.push(now - t0, p.midi); if (tr.fr.length > was) lastOn = now; if (live && tr.t0 != null) traceDraw(tr.fr, need); }
        }
        hear(p && tr);
        if (tr) {
          const landed = tr.t0 != null, dur = landed ? EAR.voicedSeconds(tr.fr) : 0;
          bar(landed && dur >= 0.2 ? (now - t0 - tr.t0) / need : 0);
          if (landed && now - t0 - tr.t0 >= need && dur >= 0.75 * need) { cue("click"); return end({ fr: tr.fr, full: true, dur, leap: tr.fromT >= 0.1 }); }
          if (now - lastV > GAPMAX || (landed && now - lastOn > GAPMAX + 0.4) || now - t0 > need + 6) {      // he stopped, or left the second note, or it has gone on too long
            const sang = EAR.voicedSeconds(tr.all);
            if (landed && dur >= MINNOTE) return end({ fr: tr.fr, full: false, dur, leap: tr.fromT >= 0.1 });
            if (sang >= MINNOTE) return end({ fr: tr.all, full: false, dur: sang, leap: false, lost: true });
            log("ignored", { dur: Math.round(sang * 100) / 100 }); since = now; bar(0); tr = null; lv.length = 0; if (live) traceDraw([], need);
            if (sang >= 0.4) { tried = Math.max(tried, sang); show("sing", "SING", "That was too short to read. Both notes, and hold the second till the click."); }
          }
        }
        if (!tr && now - since > (tried ? 2.5 : PATIENCE)) return end({ fr: [], full: false, dur: 0, tried });
        if (now - openAt > PATIENCE + need + 12) return end({ fr: [], full: false, dur: 0 });
      }, 16);
    });
  }
  /* The same for a run: it ends when he has been quiet for a moment. -> {fr, early}
     early: he was already singing when it opened up (the moment before was about as loud as his own first notes), so the start of his run was lost. */
  function listenRun(id, seq, openAt) {
    return new Promise(res => {
      const total = seq.reduce((a, n) => a + n.d, 0), lo = Math.min.apply(null, seq.map(n => n.m)) - 7, hi = Math.max.apply(null, seq.map(n => n.m)) + 7, least = Math.min(0.5, total * 0.4), g = gate(), stuck = stall(id);
      let seg = null, shown = false, since = openAt, pk = 0;
      if (SIM != null) { const wrong = SIM === "rand" && Math.random() < 0.3; simPlan(openAt, seq.map((n, i) => ({ m: n.m + (wrong && i === 2 ? 2 : 0), d: n.d }))); }
      const iv = setInterval(() => {
        const end = r => { clearInterval(iv); hear(false); if (r) micNote(r.fr.length > 0, r.fr.map(f => f.r), pk); res(r); };
        if (!alive(id)) return end(null);
        if (stuck()) return;
        const now = AC.currentTime, p = frame(null, { min: lo, max: hi });
        if (now < openAt) { if (now > openAt - 0.12) g.feed(det.rms || 0); return; }
        if (det.rms > pk) pk = det.rms;
        if (!shown) { shown = true; show("sing", "SING", "Same notes, same speed."); log("open", { run: seq.length }); }
        if (!p) g.miss();
        if (p) {
          if (!seg && g.pass(p.rms, now - openAt)) seg = { t0: now, last: now, fr: [] };
          if (seg) { seg.last = now; seg.fr.push({ t: now - seg.t0, m: p.midi, r: p.rms }); }
        }
        hear(p && seg);
        if (seg && (now - seg.last > 0.8 || now - seg.t0 > total * 1.7 + 2.5)) {
          if (EAR.voicedSeconds(seg.fr) >= least) return end({ fr: seg.fr, early: seg.t0 - openAt < 0.25 && g.hi() >= 0.4 * EAR.median(seg.fr.slice(0, 20).map(f => f.r)) });
          seg = null; since = now;
        }
        if (!seg && now - since > PATIENCE) return end({ fr: [] });
        if (now - openAt > PATIENCE + total * 1.7 + 10) return end({ fr: seg ? seg.fr : [] });
      }, 16);
    });
  }

  /* ---------- the reps ---------- */
  const WORD = { hit: "HIT", hairflat: "SLIGHTLY FLAT", flat: "FLAT", hairsharp: "SLIGHTLY SHARP", sharp: "SHARP", driftflat: "DRIFTED FLAT", driftsharp: "DRIFTED SHARP", shaky: "SHAKY", wrong: "WRONG NOTE", octave: "AN OCTAVE OFF" };
  const CLS = { hit: "good", clean: "good", hairflat: "warn", hairsharp: "warn", shaky: "warn" };
  function detail(j) {
    const c = Math.round(Math.abs(j.cents)), where = c === 0 ? "Dead centre." : c + (c === 1 ? " cent " : " cents ") + (j.cents < 0 ? "under." : "over.");
    if (j.v === "hit") return where + (j.scoop ? " You slid up to it." : "");
    if (j.v === "driftflat" || j.v === "driftsharp") return "You had it, then it moved " + Math.round(Math.abs(j.drift)) + " cents " + (j.drift < 0 ? "down." : "up.");
    if (j.v === "shaky") return "The middle is right, but it wobbles.";
    if (j.v === "octave") return "Right note, wrong octave.";
    if (j.v === "wrong") return "That's a different note.";
    return where;
  }
  /* j: the judged try. Where he sat (cents) and how far he moved across the hold are kept for the map, from the tries he made without the
     line in front of him (with the line he steers by eye, which says nothing about where he lands on his own). A wrong note is not a tuning reading. */
  function sat(s, j, blind) { if (!j || !blind || j.cents == null || /wrong|octave/.test(j.v)) return; (s.c || (s.c = [])).push(Math.round(j.cents) || 0); if (s.c.length > 12) s.c.shift(); (s.d || (s.d = [])).push(Math.round(j.drift || 0) || 0); if (s.d.length > 12) s.d.shift(); }
  function markLeap(kind, hit, j, blind) { const s = S.leaps[kind] || (S.leaps[kind] = { r: [] }); s.r.push(hit ? 1 : 0); if (s.r.length > 20) s.r.shift(); sat(s, j, blind); }
  /* how often each kind of leap comes up: the usual weights, or his stage numbers when he has loaded them, leaning toward the kinds he has been missing here */
  function leapW() { const w = EAR.leapWeights(S.stage); Object.keys(w).forEach(k => { const r = S.leaps[k] && S.leaps[k].r || []; if (r.length >= 4) w[k] *= 0.6 + 1.2 * (1 - r.reduce((a, b) => a + b, 0) / r.length); }); return w; }
  function mark(note, hit, j, blind) { const s = S.notes[note] || (S.notes[note] = { r: [] }); s.r.push(hit ? 1 : 0); if (s.r.length > 12) s.r.shift(); sat(s, j, blind); }
  function halt(id, word, sub) { if (!alive(id)) return; running = false; stop(word, sub); }
  async function micOK(id) {                                   // a phone can mute the mic for a moment (a notification, a route change): give it a second and a half before calling it gone
    for (let i = 0; i < 30 && alive(id) && !heard(); i++) await sleep(0.05);
    micChip(); if (!alive(id)) return false; if (heard()) return true;
    halt(id, "MIC DROPPED", "The phone took the mic away. Tap START to turn it back on."); return false;
  }
  /* he put it down without tapping stop: three turns of silence in a row and it pauses itself */
  async function unheard(id) {
    deaf(); show("warn", "DIDN'T HEAR YOU", "Sing right after the note. Take your time.");
    if (++quiet >= 3) { await tell(id, "other", "paused", 0.2); halt(id, "PAUSED", "It didn't hear you three times in a row, so it stopped. Tap START when you're ready."); return false; }
    if (!(await tell(id, "other", "silent", 0.1))) return false; await sleep(0.3); return alive(id);
  }

  /* ----- his own call, before the verdict -----
     After the click he taps where he thinks the note sat. People who guess their own miss before they are told learn more than people who are
     just told, and on a stage his own call is the only tuner he has. If nobody taps, the verdict comes anyway; two turns with no tap and it
     stops asking for the rest of the session (he has put the phone down). */
  let callDone = null, modeBase = "";
  function callsOff() { $("#calls").hidden = true; if (callDone) { const f = callDone; callDone = null; f(null); } }
  function askCall(id, truth) {
    return new Promise(res => {
      const box = $("#calls"); box.hidden = false; box.querySelectorAll("button").forEach(b => b.classList.remove("yes", "no"));
      let t = null; callDone = v => { clearTimeout(t); callDone = null; res(v); };
      t = setTimeout(() => { if (callDone) callDone(null); }, CALLWAIT * 1000);
      if (Q.call === "right" || Q.call === "wrong") setTimeout(() => { if (callDone) callDone(Q.call === "right" ? truth : truth === "on" ? "flat" : "on"); }, 350);
    });
  }
  document.querySelectorAll("#calls button").forEach(b => { b.onclick = () => { if (callDone) callDone(b.dataset.v); }; });
  const CALLWORD = { flat: "FLAT", on: "ON IT", sharp: "SHARP" };
  /* what it says for a judged hold: the exact cents when that setting is on ("Hit." "Four flat."), the plain word otherwise */
  function verdictClips(j) {
    const c = Math.round(Math.abs(j.cents)), exact = c === 0 ? "c0" : c <= 60 ? "c" + c + (j.cents < 0 ? "f" : "s") : null;
    if (!S.sayCents || !exact || !CLIPS || !CLIPS[exact]) return [j.v];
    if (j.v === "hit") return ["hit", exact];
    if (/^(hair)?(flat|sharp)$/.test(j.v)) return [exact];
    return [j.v];                                               // drifted, shaky, wrong note, an octave off: the word says more than a number
  }
  /* One note until he owns it: the set number of hits in a row (one fewer tries and a lower bar on the top notes), or it moves on and the note
     comes back later. The first time he gets its name and the full piano note; repeats get a short note and no talk. */
  async function holdRep(id, note, from, kind) {               // from, kind: a leap from that note onto this one (the landing is what is held and judged)
    const leap = from != null, top = note >= TOP, goal = top ? Math.min(S.streak, 2) : S.streak, maxMiss = top ? 3 : goal > 1 ? 6 : 3;
    let streak = 0, misses = 0, shorts = 0, replay = "full", tryNo = 0;
    while (alive(id)) {
      if (!(await micOK(id))) return;
      $("#mode").textContent = modeBase + (goal > 1 ? " · " + streak + " of " + goal + " in a row" : "");
      if (replay !== "none") {
        sniff(); if (leap) big(VG.noteName(from) + " \u2192 " + VG.noteName(note), "mid"); else big(VG.noteName(note)); show("call", "LISTEN", leap ? "Two notes." : ""); bar(-1);
        if (replay === "full" && S.sayName) { if (leap) say("n" + from, 0.3); if (!(await wait(say("n" + note, leap ? 0.05 : 0.3), id))) return; }
        const seq = leap ? [{ m: from, d: FAST ? 0.3 : 0.55 }, { m: note, d: FAST ? 0.45 : replay === "full" ? 1.1 : 0.8 }] : [{ m: note, d: replay === "full" ? REFLEN : Math.min(REFLEN, 1.0) }];
        if (!(await wait(ref(seq, 1, replay === "full" ? 0.12 : 0.25), id))) return;
      }
      const live = S.line === "always" || (S.line === "first" && tryNo === 0);
      const r = await (leap ? listenLeap(id, from, note, busy + GUARD + lat(), live) : listenHold(id, note, busy + GUARD + lat(), live)); if (!r || !alive(id)) return;
      bar(-1);
      const need = NEED(), j = EAR.judgeHold(r.fr, need, S.strict, MINNOTE); if (j.v !== "silent") tryNo++;
      log("hold", { note, from: leap ? from : null, lost: !!r.lost, v: j.v, live, full: r.full, cents: j.cents == null ? null : Math.round(j.cents), drift: j.drift == null ? null : Math.round(j.drift), land: j.land == null ? null : Math.round(j.land), dur: j.dur == null ? 0 : Math.round(j.dur * 100) / 100 });
      if (j.v === "silent" && r.tried) {                         // he sang, but under a second: nothing to judge, so the only thing to say is hold it
        quiet = 0; streak = 0; show("warn", "TOO SHORT", leap ? "That was under a second. Both notes, and hold the second till the click." : "That was under a second. Hold it till the click.");
        if (!(await tell(id, "other", "short", 0.1)) || ++shorts >= 3) return;
        await sleep(0.3); replay = "note"; continue;
      }
      if (j.v === "silent") { if (!(await unheard(id))) return; replay = "full"; continue; }
      quiet = 0;
      const held = "Held " + j.dur.toFixed(1) + " of " + need + " seconds.";
      if (j.v === "short") {                                    // on the note, but he let go early
        streak = 0; show("warn", "HOLD IT", "You were on it. Keep it going till the click. " + held);
        if (!(await tell(id, "other", "short", 0.25)) || ++shorts >= 3) return;
        await sleep(0.3); replay = "note"; continue;
      }
      const hit = j.v === "hit";                                // counted and saved the moment it is judged; shown after his call
      if (leap) { ses.leaps++; S.tot.leaps++; if (hit) { ses.lhits++; S.tot.lhits++; } markLeap(kind, hit, j, !live || S.line === "always"); bank(null, hit, true, kind); }
      else { ses.holds++; S.tot.holds++; if (hit) { ses.hits++; S.tot.hits++; } mark(note, hit, j, !live || S.line === "always"); bank(note, hit, true); }
      let called = "";
      if (S.callFirst && !live && ses.noTap < 2) {              // his call first, then the truth (not when he has just watched the line: he has seen the answer)
        const truth = EAR.callTruth(j.cents, S.strict); show("sing", "CALL IT", "Flat, on it, or sharp?");
        if (ses.asked++ < 2) say("callit", 0.15);
        const c = await askCall(id, truth); if (!alive(id)) return;
        if (c == null) { $("#calls").hidden = true; ses.noTap++; if (ses.noTap >= 2) called = " No tap twice, so it stops asking this session."; }
        else {
          ses.noTap = 0; ses.calls++; S.tot.calls++; const ok = c === truth; if (ok) { ses.right++; S.tot.right++; }
          document.querySelectorAll("#calls button").forEach(b => { if (b.dataset.v === truth) b.classList.add("yes"); else if (b.dataset.v === c) b.classList.add("no"); });
          called = " You called " + CALLWORD[c] + (ok ? ": right." : ": it was " + (truth === "on" ? "on it." : truth + ".")); log("call", { c, truth, ok });
        }
      }
      bank();
      show(CLS[j.v] || "bad", WORD[j.v], (r.lost ? "You never settled on the second note." : detail(j)) + (j.partial && !r.lost ? " " + held : "") + (leap && !r.lost && r.leap === false ? " Sing the first note too." : "") + called); tally(); settings();
      if (!(await tellAll(id, j.v, verdictClips(j), 0.2))) return;
      $("#calls").hidden = true;
      if (j.v === "hit") {
        if (++streak >= goal) { if (goal > 1) { $("#mode").textContent = modeBase + " · " + streak + " of " + goal + " in a row"; show("good", goal + " IN A ROW", leap ? "Next leap." : "Next note."); await tell(id, "hit", "row" + goal, 0.15); } return; }
        await sleep(0.15); replay = "note"; continue;
      }
      streak = 0;
      if (++misses >= maxMiss) { if (goal > 1) { show("warn", "MOVING ON", "This one comes back later."); await tell(id, "other", "moveon", 0.2); } return; }
      await sleep(0.3); if (!alive(id)) return;
      replay = "note";
      if (S.cmp !== "off" && /flat|sharp/.test(j.v) && !/drift/.test(j.v)) {
        const clip = S.cmp === "voice" && Math.abs(j.cents) <= 100 ? tapeClip(r.tape, r.t0 + 0.35, Math.min(r.last - 0.06, r.t0 + 0.35 + 1.5)) : null;
        if (clip) {                                             // flat or sharp: his own take, then the same take moved onto the note, so the gap is all that changes
          show("call", "YOU", "This is what you sang.");
          if (!(await wait(say("you", 0.1), id))) return;
          if (!(await wait(own(clip, 0, 0.15), id))) return;
          show("call", "YOU, IN TUNE", "The same take, moved onto the note. Then sing it again.");
          if (!(await wait(say("intune", 0.25), id))) return;
          if (!(await wait(own(clip, -j.cents, 0.15), id))) return;
        } else {                                                // the same on the piano: his note, then the right one
          show("call", "YOU", "This is what you sang.");
          if (!(await wait(say("you", 0.1), id))) return;
          if (!(await wait(ref([{ m: note + j.cents / 100, d: 0.9 }], 0.9, 0.15), id))) return;
          show("call", "THE NOTE", "This is the note. Then sing it again.");
          if (!(await wait(say("thenote", 0.3), id))) return;
          if (!(await wait(ref([{ m: note, d: 1.3 }], 1, 0.15), id))) return;
        }
        log("back", { on: clip ? "voice" : "piano", bad: r.tape ? r.tape.bad : null });
        replay = "none";                                        // he just heard it: straight to singing
      }
    }
  }
  async function runRep(id, key) {
    const R = EAR.makeRun(S.run.level, S.lo, S.hi, key, Math.random), seq = R.notes.map((m, i) => ({ m, d: (i === R.notes.length - 1 ? 2 : 1) * R.step })); let tries = 0, early = 0;
    while (alive(id)) {
      if (!(await micOK(id))) return;
      sniff(); big(R.notes.map(VG.noteName).join("  "), true); show("call", "LISTEN", R.notes.length + " notes."); bar(-1);
      if (S.sayName && !(await wait(say("n" + R.notes[0], 0.3), id))) return;
      if (!(await wait(ref(seq), id))) return;
      const r = await listenRun(id, seq, busy + GUARD + lat()); if (!r || !alive(id)) return;
      const j = EAR.judgeRun(r.fr, R.notes);
      log("run", { notes: R.notes, level: S.run.level, v: j.v, miss: j.miss, way: j.way, hit: j.hit, sung: j.sung });
      if (j.v === "silent") { if (!(await unheard(id))) return; continue; }
      quiet = 0;
      if (r.early && j.v !== "clean" && early < 2) {             // he started before it could listen, so the first notes never reached it: not his miss
        early++; show("warn", "TOO EARLY", "Wait till the piano stops, then sing."); log("early"); if (!(await tell(id, "other", "early", 0.25))) return; await sleep(0.3); continue;
      }
      ses.runs++; S.tot.runs++; if (j.v === "clean") { ses.clean++; S.tot.clean++; S.run.clean++; S.run.miss = 0; } else { S.run.miss++; S.run.clean = 0; } bank();
      const k = Math.min(9, j.miss + 1);
      if (j.v === "clean") show("good", "CLEAN", "Every note, in order.");
      else if (j.v === "octave") show("bad", "AN OCTAVE OFF", "Right notes, wrong octave.");
      else show("bad", "NOTE " + k + (j.way ? " " + j.way.toUpperCase() : ""), "You landed " + j.hit + " of " + R.notes.length + ". Note " + k + " is " + VG.noteName(R.notes[j.miss]) + ".");
      tally();
      if (!(await tell(id, j.v === "miss" ? (j.way || "other") : j.v, j.v === "miss" ? "miss" + k + (j.way ? j.way[0] : "") : j.v, 0.25))) return;
      if (S.run.clean >= 3 && S.run.level < EAR.RUNS.length - 1) { S.run.level++; S.run.clean = 0; save(); settings(); show("good", "FASTER", "Three clean in a row. Speed " + (S.run.level + 1) + "."); await tell(id, "clean", "faster", 0.3); return; }
      if (S.run.miss >= 3 && S.run.level > 0) { S.run.level--; S.run.miss = 0; save(); settings(); show("warn", "SLOWER", "Back to speed " + (S.run.level + 1) + "."); await tell(id, "other", "slower", 0.3); return; }
      save();
      if (j.v === "clean" || ++tries >= 2) return;
      await sleep(0.4);
    }
  }
  async function clock(id) {                                   // no cap: just the time out loud, and one nudge about the voice
    const k = Math.floor((ses.base + (Date.now() - ses.t0) / 1000) / 600);
    if (k >= 1 && k > ses.marks) { ses.marks = k; bank(); if (alive(id) && S.voice && CLIPS && CLIPS["m" + k * 10]) await tell(id, "tick", "m" + k * 10, 0.3); }
  }
  async function session() {
    const id = ++RUN; quiet = 0; ses = sesFrom(recent(), Date.now()); tally(); log("start", { carried: !!ses.rec });
    const btn = $("#go"); btn.textContent = "STOP"; btn.classList.add("stop");
    const tk = setInterval(() => { if (alive(id)) tally(!!callDone); else clearInterval(tk); }, 1000);
    const long = S.seen < 3, first = { holds: true, leaps: true, runs: true }; S.seen++; save(); let last = null, lastLeap = null, nh = 0, nl = 0, nr = 0;
    while (alive(id)) {
      if (inMode("holds")) {
        $("#mode").textContent = "Holds";
        if (first.holds || S.mode === "both") { big(""); bar(-1); show("call", "HOLDS", "It plays a note. You sing it back and hold it till the click."); if (!(await tell(id, "tick", first.holds && long ? "holds_intro" : "holds", 0.3))) break; await sleep(0.3); }
        first.holds = false;
        for (let i = 0; i < NHOLDS() && alive(id) && inMode("holds"); i++) {
          let n = Q.note != null ? +Q.note : EAR.pickNote(S.lo, S.hi, S.notes, last, Math.random);
          for (let k = 0; k < 8 && Q.note == null && last != null && last >= TOP && n >= TOP; k++) n = EAR.pickNote(S.lo, S.hi, S.notes, last, Math.random);      // never two top notes back to back
          last = n; nh++; modeBase = S.mode === "both" ? "Note " + (i + 1) + " of " + NHOLDS() : "Note " + nh; $("#mode").textContent = modeBase;
          await holdRep(id, n); await sleep(0.4);
        }
        if (!alive(id)) break; await clock(id); if (!alive(id)) break;
      }
      if (inMode("leaps")) {
        $("#mode").textContent = "Leaps";
        if (first.leaps || S.mode === "both") { big(""); bar(-1); show("call", "LEAPS", "It plays two notes. You sing both and hold the second till the click."); if (!(await tell(id, "tick", first.leaps && S.seenLeaps !== 1 ? "leaps_intro" : "leaps", 0.3))) break; S.seenLeaps = 1; save(); await sleep(0.3); }
        first.leaps = false;
        for (let i = 0; i < NLEAPS && alive(id) && inMode("leaps"); i++) {
          let L = Q.leap ? { from: +Q.leap.split(",")[0], to: +Q.leap.split(",")[1] } : EAR.pickLeap(S.lo, S.hi, leapW(), lastLeap, Math.random);
          for (let k = 0; k < 8 && !Q.leap && L && lastLeap && lastLeap.to >= TOP && L.to >= TOP; k++) L = EAR.pickLeap(S.lo, S.hi, leapW(), lastLeap, Math.random);
          if (!L) break;
          if (!L.k) L.k = EAR.leapClass(L.to - L.from);
          lastLeap = L; nl++; modeBase = S.mode === "both" ? "Leap " + (i + 1) + " of " + NLEAPS : "Leap " + nl; $("#mode").textContent = modeBase;
          await holdRep(id, L.to, L.from, L.k); await sleep(0.4);
        }
        if (!alive(id)) break; await clock(id); if (!alive(id)) break;
      }
      if (inMode("runs")) {
        $("#mode").textContent = "Runs";
        if (first.runs || S.mode === "both") { big(""); bar(-1); show("call", "RUNS", "It plays a run. You sing it back."); if (!(await tell(id, "tick", first.runs && long ? "runs_intro" : "runs", 0.3))) break; await sleep(0.3); }
        first.runs = false;
        const span = Math.max.apply(null, [].concat.apply([], EAR.RUNS[S.run.level].shapes)), key = S.lo + Math.floor(Math.random() * Math.max(1, S.hi - span - S.lo + 1));   // a new key every round
        for (let i = 0; i < NRUNS && alive(id) && inMode("runs"); i++) {
          nr++; $("#mode").textContent = (S.mode === "both" ? "Run " + (i + 1) + " of " + NRUNS : "Run " + nr) + " · speed " + (S.run.level + 1);
          await runRep(id, key); await sleep(0.45);
        }
        if (!alive(id)) break; await clock(id);
      }
    }
  }
  function stop(word, sub) {
    RUN++; hush(); wake(false); hear(false); bar(-1); callsOff(); traceOn(false); log("stop");
    const btn = $("#go"); btn.textContent = "START"; btn.classList.remove("stop"); $("#mode").textContent = "Stopped"; big("");
    const sum = [ses.holds ? "Holds: " + ses.hits + " of " + ses.holds + " hit." : "", ses.leaps ? "Leaps: " + ses.lhits + " of " + ses.leaps + " landed." : "", ses.calls ? "Your calls: " + ses.right + " of " + ses.calls + " right." : "", ses.runs ? "Runs: " + ses.clean + " of " + ses.runs + " clean." : ""].filter(Boolean).join(" ");
    show(word ? "warn" : "", word || "STOPPED", sub ? sub + (sum ? " " + sum : "") : (sum ? sum + " " : "") + "Tap START to go again."); settings();
    if (ses.t0) { ses.base += (Date.now() - ses.t0) / 1000; ses.t0 = 0; } bank(); tally(); micChip();
  }
  const micError = e => (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) ? "The mic is blocked for this page. In Safari open the page menu in the address bar, then Website Settings, Microphone, Allow. Then reload." : (e && e.message) || "Couldn't open the mic.";

  /* ---------- wiring ---------- */
  $("#go").onclick = async () => {
    if (running) { running = false; stop(); return; }
    if (starting) return; starting = true; wake(true);
    try { big(""); show("call", "ONE SEC", "Turning the mic on. Say yes if the phone asks."); await audio(); }
    catch (e) { starting = false; wake(false); show("bad", "NO MIC", micError(e)); micChip(); return; }
    micChip();
    try { show("call", "ONE SEC", "Loading the piano and the voice."); await loadSounds(); }
    catch (e) { starting = false; wake(false); rawP = rawS = null; show("bad", "NO SOUND", "The sounds didn't load. Check your connection and tap START again."); log("error", { m: String(e && e.message || e) }); return; }
    starting = false; running = true;
    session().catch(e => { log("error", { m: String(e && e.message || e) }); if (running) { running = false; stop("STOPPED", "Something broke. Tap START to go again."); } });
  };
  /* leaving the page stops it and gives the mic back; the next START asks for it again */
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { micChip(); return; } if (running) { running = false; stop(); } dropMic(); micChip(); });
  const clamp = () => { fit(); save(); settings(); };
  $("#loDn").onclick = () => { S.lo--; clamp(); }; $("#loUp").onclick = () => { S.lo = Math.min(S.lo + 1, S.hi - 7); clamp(); };
  $("#hiDn").onclick = () => { S.hi = Math.max(S.hi - 1, S.lo + 7); clamp(); }; $("#hiUp").onclick = () => { S.hi++; clamp(); };
  $("#lvDn").onclick = () => { S.run.level = Math.max(0, S.run.level - 1); S.run.clean = S.run.miss = 0; save(); settings(); };
  $("#lvUp").onclick = () => { S.run.level = Math.min(EAR.RUNS.length - 1, S.run.level + 1); S.run.clean = S.run.miss = 0; save(); settings(); };
  [["#segHold", v => { S.hold = +v; }], ["#segStrict", v => { S.strict = +v; }], ["#segVoice", v => { S.voice = v === "1"; }], ["#segName", v => { S.sayName = v === "1"; }], ["#segCmp", v => { S.cmp = v; }], ["#segLine", v => { S.line = v; }], ["#segRef", v => { S.ref = v; }], ["#segMode", v => { S.mode = v; }], ["#segCall", v => { S.callFirst = v === "1"; }], ["#segStreak", v => { S.streak = +v; }], ["#segCents", v => { S.sayCents = v === "1"; }]].forEach(x => {
    document.querySelectorAll(x[0] + " button").forEach(b => { b.onclick = () => { x[1](b.dataset.v); fit(); save(); settings(); tally(running && !!callDone); if (!running && $("#word").textContent === "READY") $("#sub").textContent = idle(); }; });
  });
  $("#mapBox").addEventListener("toggle", () => { if ($("#mapBox").open) pitchMap(); });
  $("#reset").onclick = () => { const b = $("#reset"); if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to clear it"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "Clear my ear-trainer history"; }, 3000); return; } const keepS = { lo: S.lo, hi: S.hi, hold: S.hold, strict: S.strict, voice: S.voice, cmp: S.cmp, line: S.line, mode: S.mode, sayName: S.sayName, ref: S.ref, callFirst: S.callFirst, streak: S.streak, sayCents: S.sayCents, seen: S.seen, seenLeaps: S.seenLeaps, stage: S.stage }; S = Object.assign(fresh(), keepS); ses = sesFrom(null, running ? Date.now() : 0); save(); settings(); tally(); history(); b.dataset.sure = ""; b.textContent = "Cleared"; };
  const idle = () => (S.mode === "runs" ? "Tap START. It plays a short run on piano. You sing it back, and it tells you which notes you missed. " : S.mode === "leaps" ? "Tap START. It plays two notes on piano. You sing both and hold the second till the click. " : "Tap START. It says a note and plays it on piano. You sing it back and hold it till the click. ") + (S.mode === "runs" ? "" : (S.callFirst ? "You call it, flat, on it or sharp, then it tells you. " : "Then it tells you if you hit it. ") + (S.streak > 1 ? ["", "", "Two", "Three"][S.streak] + " hits in a row and it moves on." : ""));
  /* his own numbers from a stage set arrive in the link (ear.html#stage=...), are kept on this phone, and the link is wiped from the address bar.
     They are never part of this site: the page only knows how to read them. */
  let stageNew = false;
  (() => {
    if ((location.hash || "").indexOf("stage=") < 0) return;
    const m = /[#&]stage=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) try {
      const o = JSON.parse(atob(m[1].replace(/-/g, "+").replace(/_/g, "/"))), c = {};
      EAR.LEAPS.forEach(L => { const x = o && o.c && o.c[L.k]; if (Array.isArray(x) && x.length >= 3 && x.slice(0, 3).every(v => typeof v === "number" && isFinite(v))) c[L.k] = [Math.max(0, Math.round(x[0])), Math.max(0, Math.min(100, Math.round(x[1]))), Math.max(-200, Math.min(200, Math.round(x[2])))]; });
      if (Object.keys(c).length) { S.stage = { src: String(o.src || "stage set").replace(/[^A-Za-z0-9 .,'-]/g, "").slice(0, 40), base: Math.max(0, Math.min(100, Math.round(+o.base || 50))), c }; save(); stageNew = true; }
    } catch (e) {}
    try { window.history.replaceState(null, "", location.pathname + location.search); } catch (e) {}      // (window.history: "history" here is the session list)
  })();
  ses = sesFrom(recent(), 0); settings(); tally(); history(); micChip(); micLine(); prefetch(); $("#sub").textContent = idle();
  if (stageNew) show("good", "STAGE NOTES IN", "Leaps now follow your " + S.stage.src + ". Pick Leaps up top and tap START.");
  /* test hooks (?sim=0&loop=1): play one of the page's own notes into the listener and report the pitch and level it reads; list what is loaded */
  window.__ear.probe = async (midi, secs, kind) => {
    await audio(); await loadSounds(); const was = S.ref; S.ref = kind || "piano"; const e = ref([{ m: midi, d: secs || 1.2 }]), a = e - (secs || 1.2) - 0.18, v = [], lv = []; S.ref = was;
    while (AC.currentTime < e - 0.25) { await sleep(0.016); if (AC.currentTime < a + 0.2) continue; const p = frame(midi); if (p) { v.push(p.midi); lv.push(p.rms); } }
    return { midi: EAR.median(v), n: v.length, rms: EAR.median(lv) };
  };
  window.__ear.sounds = () => ({ piano: Object.keys(P).length, clips: CLIPS ? Object.keys(CLIPS).length : 0, sayGain: SAYGAIN });
  window.__ear.tap = () => { ctx(); return { AC, out, live }; };
  window.__ear.leapW = leapW; window.__ear.redraw = settings; window.__ear.mic = () => ({ floor, room, bar: bar0(), last: lastMic });
  window.__ear.clip = () => lastClip ? { sr: lastClip.buf.sampleRate, gain: lastClip.gain, x: Array.from(lastClip.buf.getChannelData(0)) } : null;      // the last stretch of tape that was played back
  window.__ear.sayAll = async names => { await audio(); await loadSounds(); const r = []; for (const n of names) { const e = say(n, 0.1); r.push(e); } return r; };
  if (Q.auto === "1") $("#go").click();
})();
