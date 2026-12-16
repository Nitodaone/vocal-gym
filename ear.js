/* vocal-gym ear trainer: the session. One tap, no timer. It sings a note on "ah", he sings it back and holds it, it says the verdict out loud.
   A few holds, then a few runs in a new key, and round again until he stops. Nothing to watch: the screen only repeats what was said.
   Judging lives in ear-core.js; pitch detection is the app's own engine.js. Nothing here leaves the phone. */
(function () {
  "use strict";
  const VG = window.VG, EAR = window.EAR, $ = s => document.querySelector(s);
  const Q = (() => { const o = {}; location.search.replace(/^\?/, "").split("&").forEach(p => { if (!p) return; const kv = p.split("="); o[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || ""); }); return o; })();
  /* test hooks: sim = a built-in singer (cents off, or "rand"), fast = short holds, note/level/holds/runs = force a value, auto = start without the tap */
  const SIM = Q.sim != null ? Q.sim : null, FAST = Q.fast === "1";
  const KEY = "vg.ear.v1", NHOLDS = +Q.holds || 5, NRUNS = +Q.runs || 3, REFLEN = FAST ? 0.5 : 1.3, GAP = 0.25;
  const fresh = () => ({ v: 1, lo: 50, hi: 67, hold: 4, strict: 15, voice: true, compare: true, notes: {}, run: { level: 0, clean: 0, miss: 0 }, tot: { holds: 0, hits: 0, runs: 0, clean: 0 } });
  let S = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return Object.assign(fresh(), s); } catch (e) {} return fresh(); })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
  if (Q.level != null) S.run.level = +Q.level;
  const LOG = []; window.__ear = { log: LOG, state: () => S };
  const log = (k, d) => { LOG.push(Object.assign({ k, at: Date.now() }, d || {})); };

  /* ---------- audio ---------- */
  let AC = null, out = null, mic = null, an = null, buf = null, det = null, simBus = null, wakeL = null, wave = null, noise = null;
  function ctx() {
    if (!AC) { const C = window.AudioContext || window.webkitAudioContext; AC = new C({ latencyHint: "interactive" }); out = AC.createGain(); out.gain.value = 1; out.connect(AC.destination); }
    if (AC.state !== "running") { try { AC.resume(); } catch (e) {} }
    return AC;
  }
  function analyser() {
    det = new VG.Detector(AC.sampleRate, { fmin: 75, fmax: 900 }); an = AC.createAnalyser(); an.fftSize = det.need > 4096 ? 8192 : 4096; an.smoothingTimeConstant = 0;
    const z = AC.createGain(); z.gain.value = 0; an.connect(z); z.connect(AC.destination);     // keeps the analyser running on Safari
    buf = new Float32Array(an.fftSize);
  }
  const micLive = () => mic && mic.active && mic.getAudioTracks()[0] && mic.getAudioTracks()[0].readyState === "live";
  /* must be called from a tap */
  async function audio() {
    ctx();
    if (an && (SIM != null || micLive())) return;
    if (SIM != null) { analyser(); simBus = AC.createGain(); simBus.connect(an); if (Q.loop === "1") out.connect(an); return; }
    try { if (navigator.audioSession) navigator.audioSession.type = "play-and-record"; } catch (e) {}
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("This browser won't give a web page the mic. Open the link in Safari.");
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    ctx(); analyser(); AC.createMediaStreamSource(mic).connect(an);
  }
  function wake(on) { try { if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then(l => { wakeL = l; }).catch(() => {}); else if (!on && wakeL) { wakeL.release(); wakeL = null; } } catch (e) {} }

  /* a sung "ah": a voice-like source (harmonics falling off like a voice, not a buzzy saw) through the three formants of a man's "ah".
     seq: [{m: midi, d: seconds}], sung legato. Returns the time it has died away. */
  function ah(when, seq, level) {
    if (!wave) { const n = 48, re = new Float32Array(n), im = new Float32Array(n); for (let k = 1; k < n; k++) im[k] = 1 / Math.pow(k, 1.55); wave = AC.createPeriodicWave(re, im); }
    const o = AC.createOscillator(), g = AC.createGain(), mix = AC.createGain(); o.setPeriodicWave(wave);
    [[730, 100, 1.0], [1090, 120, 0.6], [2440, 180, 0.25]].forEach(f => { const b = AC.createBiquadFilter(), a = AC.createGain(); b.type = "bandpass"; b.frequency.value = f[0]; b.Q.value = f[0] / f[1]; a.gain.value = f[2]; o.connect(b); b.connect(a); a.connect(mix); });
    const direct = AC.createGain(); direct.gain.value = 0.22; o.connect(direct); direct.connect(mix);
    mix.gain.value = 1.5; mix.connect(g); g.connect(out);
    let t = when; o.frequency.setValueAtTime(VG.midiToHz(seq[0].m), when);
    seq.forEach((n, i) => { if (i) { o.frequency.setValueAtTime(VG.midiToHz(seq[i - 1].m), t); o.frequency.exponentialRampToValueAtTime(VG.midiToHz(n.m), t + 0.03); } t += n.d; });
    const lv = 0.5 * (level || 1); g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(lv, when + 0.05); g.gain.setValueAtTime(lv, t - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.start(when); o.stop(t + 0.16); return t + 0.14;
  }
  /* test singer: a plain tone straight into the listener, never to the speaker */
  function simSing(when, seq, cents) {
    const o = AC.createOscillator(), g = AC.createGain(); o.type = "triangle"; o.connect(g); g.connect(simBus); let t = when;
    o.frequency.setValueAtTime(VG.midiToHz(seq[0].m + cents / 100), when);
    seq.forEach((n, i) => { if (i) { o.frequency.setValueAtTime(VG.midiToHz(seq[i - 1].m + cents / 100), t); o.frequency.exponentialRampToValueAtTime(VG.midiToHz(n.m + cents / 100), t + 0.02); } t += n.d; });
    g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(0.3, when + 0.03); g.gain.setValueAtTime(0.3, t - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t); o.start(when); o.stop(t + 0.05);
  }
  const simCents = () => SIM === "rand" ? [0, 0, 5, -8, -22, 26, -40, 45][Math.floor(Math.random() * 8)] : +SIM || 0;

  /* verdict sounds for when the phone will not speak: noise, not notes, so they do not plant a pitch in his ear */
  function burst(when, dur, type, freq, gain) {
    if (!noise) { noise = AC.createBuffer(1, AC.sampleRate, AC.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); s.buffer = noise; f.type = type; f.frequency.value = freq; f.Q.value = 0.9;
    g.gain.setValueAtTime(gain, when); g.gain.exponentialRampToValueAtTime(0.0001, when + dur); s.connect(f); f.connect(g); g.connect(out); s.start(when, Math.random() * 0.4, dur + 0.02);
  }
  function earcon(kind) {
    const t = AC.currentTime + 0.03;
    if (kind === "hit" || kind === "clean") { burst(t, 0.05, "highpass", 3200, 0.5); burst(t + 0.11, 0.07, "highpass", 3200, 0.6); return 0.3; }
    if (/flat/.test(kind)) { burst(t, 0.22, "lowpass", 190, 1.6); return 0.35; }
    if (/sharp/.test(kind)) { burst(t, 0.07, "bandpass", 5200, 0.9); return 0.25; }
    if (kind === "tick") { burst(t, 0.03, "highpass", 2500, 0.18); return 0.05; }
    burst(t, 0.16, "lowpass", 260, 1.2); burst(t + 0.2, 0.16, "lowpass", 260, 1.2); return 0.45;
  }

  /* ---------- talking ---------- */
  const canSpeak = "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined"; let mute = 0, keep = null, spoke = 0;
  function speak(text) {                                       // resolves true when the words were spoken, false when the phone stayed silent
    return new Promise(res => {
      let done = false, started = false; const fin = () => { if (!done) { done = true; res(started); } };
      try {
        const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = 1.08; u.onstart = () => { started = true; spoke++; }; u.onend = fin; u.onerror = fin; keep = u;
        speechSynthesis.cancel(); speechSynthesis.speak(u);
        setTimeout(() => { if (!started) { mute++; try { speechSynthesis.cancel(); } catch (e) {} fin(); } }, spoke ? 1300 : 2600);      // the first words can take a moment while the voice loads
        setTimeout(fin, 1500 + text.length * 80);
      } catch (e) { mute++; fin(); }
    });
  }
  const sleep = s => new Promise(r => setTimeout(r, Math.max(0, s) * 1000));
  const until = t => sleep(t - AC.currentTime);
  async function tell(kind, text) {                            // say it; if the phone will not speak, make the sound for it
    log("tell", { kind, text });
    if (S.voice && canSpeak && mute < 2 && SIM == null) { if (await speak(text)) return; }
    await sleep(earcon(kind));
  }

  /* ---------- screen (words only) ---------- */
  function show(cls, word, sub) { const w = $("#word"); w.className = cls || ""; w.textContent = word; if (sub != null) $("#sub").textContent = sub; }
  const mmss = s => Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + Math.floor(s % 60);
  function tally() {
    $("#tHolds").textContent = ses.hits + "/" + ses.holds; $("#tRuns").textContent = ses.clean + "/" + ses.runs; $("#tTime").textContent = mmss(ses.t0 ? (Date.now() - ses.t0) / 1000 : 0);
  }
  function settings() {
    $("#loV").textContent = VG.noteName(S.lo); $("#hiV").textContent = VG.noteName(S.hi); $("#lvV").textContent = (S.run.level + 1) + " of " + EAR.RUNS.length;
    [["#segHold", S.hold], ["#segStrict", S.strict], ["#segVoice", S.voice ? 1 : 0], ["#segCmp", S.compare ? 1 : 0]].forEach(x => { document.querySelectorAll(x[0] + " button").forEach(b => b.classList.toggle("on", +b.dataset.v === +x[1])); });
    const rows = Object.keys(S.notes).map(m => { const r = S.notes[m].r || []; return { m: +m, n: r.length, hit: r.reduce((a, b) => a + b, 0) }; }).filter(x => x.n >= 4).sort((a, b) => a.hit / a.n - b.hit / b.n).slice(0, 4);
    $("#weak").textContent = rows.length ? "Your weakest notes lately: " + rows.map(x => VG.noteName(x.m) + " " + x.hit + " of " + x.n).join(", ") + ". They come up more often." : "After a few rounds your weakest notes show here, and they come up more often.";
  }

  let running = false;

  /* ---------- listening ---------- */
  let RUN = 0, quiet = 0, ses = { holds: 0, hits: 0, runs: 0, clean: 0, t0: 0, marks: 0 };
  /* he put it down without tapping stop: three turns of silence in a row and it pauses itself */
  async function wentQuiet(id, v) { if (v !== "silent") { quiet = 0; return false; } if (++quiet < 3 || !alive(id)) return false; await tell("other", "Pausing."); if (alive(id)) { running = false; stop("Paused."); } return true; }
  const alive = id => RUN === id;
  function frame(range, target) {                              // one pitch reading from the last 64 ms of the mic
    an.getFloatTimeDomainData(buf);
    const p = target != null ? det.detectNear(buf, buf.length - det.need, target, 3.5) : det.detect(buf, buf.length - det.need, range);
    return p && p.clarity >= 0.75 ? p : null;
  }
  /* wait for him to start, then follow the note until he has held it long enough or stopped */
  function listenHold(id, note) {
    return new Promise(res => {
      const need = FAST ? 1.2 : S.hold, t0 = AC.currentTime, fr = []; let on = null, last = 0, ticked = false;
      if (SIM != null) simSing(t0 + 0.35, [{ m: note, d: need + 0.5 }], simCents());
      const iv = setInterval(() => {
        const now = AC.currentTime, end = r => { clearInterval(iv); res(r); };
        if (!alive(id)) return end(null);
        const p = frame(null, note);
        if (p && Math.abs(p.midi - note) < 15) { if (on === null) on = now; last = now; fr.push({ t: now - on, c: 100 * (p.midi - note) }); }
        if (on === null) { if (now - t0 > 5) end(EAR.judgeHold([], need, S.strict)); return; }
        if (!ticked && now - on >= need) { ticked = true; earcon("tick"); }                      // quiet tick: long enough, let go
        if (now - on >= need + 0.12 || now - last > 0.45) end(EAR.judgeHold(fr, need, S.strict));
      }, 16);
    });
  }
  function listenRun(id, seq) {
    return new Promise(res => {
      const total = seq.reduce((a, n) => a + n.d, 0), t0 = AC.currentTime, fr = [], lo = Math.min.apply(null, seq.map(n => n.m)) - 7, hi = Math.max.apply(null, seq.map(n => n.m)) + 7; let on = null, last = 0;
      if (SIM != null) { const c = simCents(), wrong = SIM === "rand" && Math.random() < 0.3; simSing(t0 + 0.35, seq.map((n, i) => ({ m: n.m + (wrong && i === 2 ? 2 : 0), d: n.d })), c); }
      const iv = setInterval(() => {
        const now = AC.currentTime, end = () => { clearInterval(iv); res(EAR.judgeRun(fr, seq.map(n => n.m))); };
        if (!alive(id)) { clearInterval(iv); return res(null); }
        const p = frame({ min: lo, max: hi });
        if (p) { if (on === null) on = now; last = now; fr.push({ t: now - on, m: p.midi }); }
        if (on === null) { if (now - t0 > 5) end(); return; }
        if (now - last > 0.6 || now - on > total * 1.7 + 2) end();
      }, 16);
    });
  }

  /* ---------- the reps ---------- */
  const WORDS = { hit: "Hit.", hairflat: "A hair flat.", flat: "Flat.", hairsharp: "A hair sharp.", sharp: "Sharp.", driftflat: "Drifted flat.", driftsharp: "Drifted sharp.", shaky: "Shaky.", wrong: "Wrong note.", octave: "Wrong octave.", short: "Hold it longer.", silent: "Didn't hear you." };
  const CLS = { hit: "good", clean: "good", hairflat: "warn", hairsharp: "warn", shaky: "warn", short: "warn", silent: "warn" };
  const NTH = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  function mark(note, hit) { const s = S.notes[note] || (S.notes[note] = { r: [] }); s.r.push(hit ? 1 : 0); if (s.r.length > 12) s.r.shift(); }

  async function holdRep(id, note) {
    let tries = 0, heard = true;
    while (alive(id)) {
      if (heard) { show("call", "Listen."); const e = ah(AC.currentTime + 0.06, [{ m: note, d: REFLEN }]); await until(e); if (!alive(id)) return; }
      await sleep(GAP); if (!alive(id)) return;
      show("sing", "Sing it.", "Hold it till the tick."); const r = await listenHold(id, note); if (!r || !alive(id)) return;
      if (await wentQuiet(id, r.v)) return;
      const counts = r.v !== "silent" && r.v !== "short";
      if (counts) { ses.holds++; S.tot.holds++; if (r.v === "hit") { ses.hits++; S.tot.hits++; } mark(note, r.v === "hit"); save(); }
      log("hold", { note, v: r.v, cents: r.cents == null ? null : Math.round(r.cents), drift: r.drift == null ? null : Math.round(r.drift), land: r.land == null ? null : Math.round(r.land), dur: r.dur });
      const words = WORDS[r.v] + (r.v === "hit" && r.scoop ? " You slid up to it." : "");
      show(CLS[r.v] || "bad", words, counts && r.cents != null && r.v !== "hit" ? Math.round(Math.abs(r.cents)) + " cents " + (r.cents < 0 ? "under" : "over") + "." : ""); tally(); settings();
      await tell(r.v, words); if (!alive(id)) return;
      if (r.v === "hit" || ++tries >= 3) return;
      heard = true;
      if (S.compare && counts && r.cents != null && Math.abs(r.cents) <= 400) {                  // his note, then the right one, in the same voice: the gap is all he hears
        show("call", "You, then the note.");
        const a = ah(AC.currentTime + 0.1, [{ m: note + r.cents / 100, d: 0.8 }], 0.85); await until(a + 0.12); if (!alive(id)) return;
        const b = ah(AC.currentTime + 0.02, [{ m: note, d: 1.1 }]); await until(b); if (!alive(id)) return;
        heard = false;                                         // he just heard the note: straight to singing
      }
    }
  }
  async function runRep(id, key) {
    const R = EAR.makeRun(S.run.level, S.lo, S.hi, key, Math.random), seq = R.notes.map((m, i) => ({ m, d: (i === R.notes.length - 1 ? 2 : 1) * R.step })); let tries = 0;
    while (alive(id)) {
      show("call", "Listen.", "A run."); const e = ah(AC.currentTime + 0.06, seq); await until(e); if (!alive(id)) return;
      await sleep(GAP); if (!alive(id)) return;
      show("sing", "Sing it.", "Same speed."); const r = await listenRun(id, seq); if (!r || !alive(id)) return;
      if (await wentQuiet(id, r.v)) return;
      const counts = r.v !== "silent";
      if (counts) { ses.runs++; S.tot.runs++; if (r.v === "clean") { ses.clean++; S.tot.clean++; S.run.clean++; S.run.miss = 0; } else { S.run.miss++; S.run.clean = 0; } }
      log("run", { notes: R.notes, level: S.run.level, v: r.v, miss: r.miss, way: r.way, hit: r.hit, sung: r.sung });
      const words = r.v === "clean" ? "Clean." : r.v === "octave" ? "Wrong octave." : r.v === "silent" ? "Didn't hear you." : "Note " + NTH[Math.min(9, r.miss)] + (r.way ? ", " + r.way : "") + ".";
      show(CLS[r.v] || "bad", words, r.v === "miss" ? "You landed " + r.hit + " of " + R.notes.length + "." : ""); tally();
      await tell(r.v === "miss" && r.way ? r.way : r.v, words); if (!alive(id)) return;
      if (counts && S.run.clean >= 3 && S.run.level < EAR.RUNS.length - 1) { S.run.level++; S.run.clean = 0; save(); settings(); await tell("clean", "Faster."); return; }
      if (counts && S.run.miss >= 3 && S.run.level > 0) { S.run.level--; S.run.miss = 0; save(); settings(); await tell("other", "Slower."); return; }
      save();
      if (r.v === "clean" || ++tries >= 2) return;
    }
  }
  async function clock(id) {                                   // no cap: just the time out loud, and one nudge about the voice
    const min = Math.floor((Date.now() - ses.t0) / 60000);
    if (min >= 10 && Math.floor(min / 10) > ses.marks) { ses.marks = Math.floor(min / 10); if (alive(id)) await tell("tick", min >= 40 && ses.marks === 4 ? "Forty minutes. Good spot to rest your voice." : ses.marks * 10 + " minutes."); }
  }
  async function session() {
    const id = ++RUN; quiet = 0; ses = { holds: 0, hits: 0, runs: 0, clean: 0, t0: Date.now(), marks: 0 }; wake(true); tally(); log("start");
    const btn = $("#go"); btn.textContent = "STOP"; btn.classList.add("stop"); let last = null;
    const tk = setInterval(() => { if (alive(id)) tally(); else clearInterval(tk); }, 1000);
    while (alive(id)) {
      $("#mode").textContent = "Holds"; await tell("tick", "Holds."); if (!alive(id)) break;
      for (let i = 0; i < NHOLDS && alive(id); i++) { const n = Q.note != null ? +Q.note : EAR.pickNote(S.lo, S.hi, S.notes, last, Math.random); last = n; $("#mode").textContent = "Holds · " + (i + 1) + " of " + NHOLDS; await holdRep(id, n); await sleep(0.35); }
      if (!alive(id)) break; await clock(id); if (!alive(id)) break;
      $("#mode").textContent = "Runs"; await tell("tick", "Runs."); if (!alive(id)) break;
      const span = Math.max.apply(null, [].concat.apply([], EAR.RUNS[S.run.level].shapes)), key = S.lo + Math.floor(Math.random() * Math.max(1, S.hi - span - S.lo + 1));   // a new key every round
      for (let i = 0; i < NRUNS && alive(id); i++) { $("#mode").textContent = "Runs · " + (i + 1) + " of " + NRUNS + " · speed " + (S.run.level + 1); await runRep(id, key); await sleep(0.35); }
      if (!alive(id)) break; await clock(id);
    }
  }
  function stop(msg) {
    if (!RUN && !ses.t0) return; RUN++; wake(false); try { speechSynthesis.cancel(); } catch (e) {} log("stop");
    const btn = $("#go"); btn.textContent = "START"; btn.classList.remove("stop"); $("#mode").textContent = "Stopped";
    show("", msg || "Done.", ses.holds + ses.runs ? "Holds: " + ses.hits + " of " + ses.holds + " hit. Runs: " + ses.clean + " of " + ses.runs + " clean. Start again whenever." : "Start again whenever."); settings(); ses.t0 = 0;
  }
  const micError = e => (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) ? "Mic is blocked. In Safari tap aA in the address bar, Website Settings, Microphone, Allow. Then reload." : (e && e.message) || "Couldn't open the mic.";

  /* ---------- wiring ---------- */
  $("#go").onclick = async () => {
    if (running) { running = false; stop(); return; }
    if (canSpeak && S.voice && SIM == null) { try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch (e) {} }      // a phone only lets a page talk after it has spoken once inside a tap
    try { await audio(); } catch (e) { show("bad", "No mic.", micError(e)); return; }
    running = true; if (canSpeak) { try { speechSynthesis.getVoices(); } catch (e) {} }
    session().catch(e => { log("error", { m: String(e && e.message || e) }); running = false; stop("Stopped."); });
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden && running) { running = false; stop("Stopped."); } });
  const clamp = () => { S.lo = Math.max(40, Math.min(S.lo, 72)); S.hi = Math.max(S.lo + 7, Math.min(S.hi, 79)); save(); settings(); };
  $("#loDn").onclick = () => { S.lo--; clamp(); }; $("#loUp").onclick = () => { S.lo = Math.min(S.lo + 1, S.hi - 7); clamp(); };
  $("#hiDn").onclick = () => { S.hi = Math.max(S.hi - 1, S.lo + 7); clamp(); }; $("#hiUp").onclick = () => { S.hi++; clamp(); };
  $("#lvDn").onclick = () => { S.run.level = Math.max(0, S.run.level - 1); S.run.clean = S.run.miss = 0; save(); settings(); };
  $("#lvUp").onclick = () => { S.run.level = Math.min(EAR.RUNS.length - 1, S.run.level + 1); S.run.clean = S.run.miss = 0; save(); settings(); };
  [["#segHold", v => { S.hold = v; }], ["#segStrict", v => { S.strict = v; }], ["#segVoice", v => { S.voice = !!v; mute = 0; }], ["#segCmp", v => { S.compare = !!v; }]].forEach(x => {
    document.querySelectorAll(x[0] + " button").forEach(b => { b.onclick = () => { x[1](+b.dataset.v); save(); settings(); }; });
  });
  $("#reset").onclick = () => { const b = $("#reset"); if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to clear it"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "Clear my ear-trainer history"; }, 3000); return; } const keepS = { lo: S.lo, hi: S.hi, hold: S.hold, strict: S.strict, voice: S.voice, compare: S.compare }; S = Object.assign(fresh(), keepS); save(); settings(); b.dataset.sure = ""; b.textContent = "Cleared"; };
  settings(); tally();
  /* test hook (?loop=1&sim=0): play the app's own "ah" into the listener and report what pitch and level it reads */
  window.__ear.probe = async (midi, secs) => { await audio(); const e = ah(AC.currentTime + 0.05, [{ m: midi, d: secs || 1 }]), v = [], lv = []; while (AC.currentTime < e - 0.2) { await sleep(0.016); const p = frame(null, midi); if (p) { v.push(p.midi); lv.push(p.rms); } } return { midi: EAR.median(v), n: v.length, rms: EAR.median(lv) }; };
  if (Q.auto === "1") $("#go").click();
})();
