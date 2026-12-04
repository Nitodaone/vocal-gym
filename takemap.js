/* Vocal Gym: score a full take on the phone. Rough by design; loaded only when asked for.
   Pitch through a full band comes from SwiftF0 (Lars Nieradzik, MIT) run with ONNX Runtime Web (Microsoft, MIT).
   The notes to hit are read from the singer's own [voice] file, same as the drills. Nothing leaves the phone. */
(function () {
"use strict";
const VG = window.VG, pause = () => new Promise(r => setTimeout(r, 0));
let sess = null;
async function session() {
  if (sess) return sess;
  if (!window.ort) await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "ort/ort.wasm.min.js"; s.onload = res; s.onerror = () => rej(new Error("Couldn't load the scoring engine.")); document.head.appendChild(s); });
  window.ort.env.wasm.wasmPaths = new URL("ort/", location.href).href; window.ort.env.wasm.numThreads = 1;
  sess = await window.ort.InferenceSession.create("swiftf0/model.onnx", { executionProviders: ["wasm"] });
  return sess;
}
/* any sample rate -> 16 kHz mono: light smoothing, then linear interpolation */
function to16k(x, sr) {
  if (sr === 16000) return x;
  const w = Math.max(1, Math.round(sr / 16000)), sm = new Float32Array(x.length); let acc = 0;
  for (let i = 0; i < x.length; i++) { acc += x[i]; if (i >= w) acc -= x[i - w]; sm[i] = acc / w; }
  const n = Math.floor(x.length * 16000 / sr), o = new Float32Array(n), st = sr / 16000;
  for (let i = 0; i < n; i++) { const p = i * st + (w - 1) / 2, k = p | 0; o[i] = k + 1 < sm.length ? sm[k] + (sm[k + 1] - sm[k]) * (p - k) : sm[sm.length - 1]; }
  return o;
}
/* SwiftF0 over 16 kHz audio, in 20-second windows with half a second of context either side. One reading every 16 ms. */
async function swift(x16, onProg) {
  const s = await session(), T = window.ort.Tensor, HOP = 256, n = Math.floor(x16.length / HOP), WIN = 1250, PADF = 32, t = [], m = [];
  for (let a = 0; a < n; a += WIN) {
    const b = Math.min(a + WIN, n), left = Math.max(0, a - PADF), end = b < n ? Math.min(x16.length, (b + PADF) * HOP) : x16.length, win = x16.slice(left * HOP, end);
    const out = await s.run({ audio: new T("float32", win, [1, win.length]), fmin: new T("float32", Float32Array.of(46.875), []), fmax: new T("float32", Float32Array.of(2093.75), []) });
    const p = out.pitch.data, c = out.confidence.data;
    for (let i = a; i < b; i++) {
      const k = i - left, f = p[k]; if (!(c[k] >= 0.5) || !(f >= 90 && f <= 1000)) continue;
      let pk = 0; for (let j = i * HOP, e = j + HOP; j < e; j++) { const v = Math.abs(x16[j]); if (v > pk) pk = v; }
      if (pk >= 1e-3) { t.push(i * 0.016); m.push(VG.hzToMidi(f)); }
    }
    if (onProg) onProg(b / n); await pause();
  }
  return { t, m };
}
/* every note of the whole song, from the [voice] file: the same reader the drills use, plus the same rule
   (keep only what the app's own listener can hear the record do) */
async function songNotes(V, sr, onProg) {
  const det = new VG.Detector(sr, {}), step = Math.round(0.01 * sr), n = Math.max(0, Math.floor((V.length - det.need) / step) + 1);
  const t = new Float32Array(n), m = new Float32Array(n), cl = new Float32Array(n), lv = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    t[k] = (k * step + det.need / 2) / sr; const p = det.detect(V, k * step); lv[k] = det.lvl;
    if (p) { m[k] = p.midi; cl[k] = p.clarity; } else m[k] = NaN;
    if (k % 500 === 0) { if (onProg) onProg(0.65 * k / n); await pause(); }
  }
  let notes = VG.ghostNotes({ t, midi: m, clarity: cl, lvl: lv, hop: 0.01 }, {});
  const L = new VG.Listener(sr, notes), st = Math.round(sr / 60), need = L.det.need; let c = 0;
  for (let end = need; end <= V.length; end += st) { L.hear(V, end - need, (end - need / 2) / sr); if (++c % 700 === 0) { if (onProg) onProg(0.65 + 0.35 * end / V.length); await pause(); } }
  const own = VG.gradeRep(notes, VG.toGrid(L.frames, 0.02, 0, V.length / sr), VG.LEVELS[VG.LEVELS.length - 1]).notes;
  notes = notes.filter((o, i) => !(own[i] && own[i].graded && !own[i].ok));
  return notes.map(o => ({ t0: +o.t0.toFixed(3), t1: +o.t1.toFixed(3), dur: +o.dur.toFixed(3), voiced: +o.voiced.toFixed(3), midi: o.midi, target: +o.target.toFixed(3), graded: true, quick: o.quick, loose: o.loose, name: o.name }));
}
/* loudness every 50 ms of 16 kHz audio */
function envelope(x16) { const n = 800, k = Math.floor(x16.length / n), e = new Float32Array(k); for (let i = 0; i < k; i++) { let a = 0; for (let j = i * n, z = j + n; j < z; j++) a += x16[j] * x16[j]; e[i] = Math.sqrt(a / n + 1e-12); } return e; }
/* Is he singing, or is that just the band coming back through the mic? The backing track is known, so its level in the take can be
   predicted: measure how loud the band lands in the mic where the song has no vocal, then call a moment "sung" when the take is
   2.5 dB or more above that. Returns per-frame flags on the song's clock, or null when it can't tell (headphones: no band in the mic). */
function sungFlags(tenv, benv, notes, shift) {
  const hop = 0.05, k0 = Math.round(shift / hop), busy = new Uint8Array(benv.length), sorted = Array.prototype.slice.call(benv).sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.2)], rat = [];
  notes.forEach(o => { for (let i = Math.max(0, Math.floor((o.t0 - 0.7) / hop)); i <= Math.min(benv.length - 1, Math.ceil((o.t1 + 0.7) / hop)); i++) busy[i] = 1; });
  for (let i = 0; i < tenv.length; i++) { const j = i + k0; if (j < 0 || j >= benv.length || busy[j] || benv[j] <= floor) continue; rat.push(tenv[i] / benv[j]); }
  if (rat.length < 30) return null;
  rat.sort((a, b) => a - b); const g = rat[rat.length >> 1]; if (!(g > 0.02)) return null;       // almost no band in the mic: headphones
  const flags = new Uint8Array(benv.length), up = Math.pow(10, 2.5 / 20);
  for (let i = 0; i < tenv.length; i++) { const j = i + k0; if (j >= 0 && j < benv.length && tenv[i] > up * g * benv[j]) flags[j] = 1; }
  return flags;
}
/* phrases: runs of notes with no gap of 0.6 s or more, cut again if they run past nine seconds */
function phrases(notes) {
  const out = []; let cur = null;
  notes.forEach((o, i) => {
    const gap = cur ? o.t0 - cur.t1 : 9;
    if (!cur || gap >= 0.6 || (o.t1 - cur.t0 > 9 && gap >= 0.2)) { cur = { t0: o.t0, t1: o.t1, i0: i, i1: i }; out.push(cur); } else { cur.t1 = o.t1; cur.i1 = i; }
  });
  return out;
}
/* grade the take against the song's notes. fr: SwiftF0 readings on the take's clock; song time = take time + shift. */
function scoreTake(notes, fr, shift, takeSecs, flags) {
  const frames = []; for (let i = 0; i < fr.t.length; i++) frames.push({ t: fr.t[i] + shift, midi: fr.m[i] });
  const a = shift + 0.5, b = shift + takeSecs - 0.5, inSpan = notes.filter(o => o.t0 >= a && o.t1 <= b);
  if (!inSpan.length) return null;
  const g = VG.gradeRep(inSpan, VG.toGrid(frames, 0.02, Math.max(0, a - 1), b + 1), VG.LEVELS[0]).notes;
  // a phrase he didn't sing at all (an ad-lib, a backing line) is not a pitch problem: it is left out of the score and shown grey
  const sungIdx = {}, ph = phrases(inSpan).map(p => { let n = 0, h = 0, sg = 0; for (let i = p.i0; i <= p.i1; i++) { n++; if (g[i].ok) h++; if (g[i].ok || g[i].why !== "silent") sg++; } let tried = sg / n >= 0.34; if (tried && flags) { let on = 0, tot = 0; for (let j = Math.floor(p.t0 / 0.05), z = Math.ceil(p.t1 / 0.05); j <= z && j < flags.length; j++) { tot++; on += flags[j]; } tried = tot > 0 && on / tot >= 0.25; } if (tried) for (let i = p.i0; i <= p.i1; i++) sungIdx[i] = 1; return [+p.t0.toFixed(2), +p.t1.toFixed(2), h, n, tried ? 1 : 0]; });
  let n = 0, h = 0, n1 = 0, h1 = 0, n2 = 0, h2 = 0; const mid = (inSpan[0].t0 + inSpan[inSpan.length - 1].t1) / 2;
  g.forEach((r, i) => { if (!sungIdx[i]) return; n++; if (r.ok) h++; if (inSpan[i].t0 < mid) { n1++; if (r.ok) h1++; } else { n2++; if (r.ok) h2++; } });
  if (!n) return null;
  const pct = x => Math.round(100 * x);
  return { pct: pct(h / n), notes: n, hits: h, first: n1 ? pct(h1 / n1) : null, second: n2 ? pct(h2 / n2) : null, skipped: ph.filter(p => !p[4]).length, phrases: ph, from: +inSpan[0].t0.toFixed(1), to: +inSpan[inSpan.length - 1].t1.toFixed(1) };
}
/* the three weakest phrases worth drilling: enough notes, a sane length */
function weakest(res, k) {
  return res.phrases.filter(p => p[4] && p[2] >= 1 && p[3] >= 4 && p[1] - p[0] >= 1.5 && p[1] - p[0] <= 9.5)   // sung, at least one note landed (so it's his line), drillable length
   .sort((x, y) => x[2] / x[3] - y[2] / y[3] || y[3] - x[3]).slice(0, k || 3);
}
/* o: {ac, takeBlob, shift, voiceBuf (ArrayBuffer of the [voice] file), cached (notes or null), onProg(stage, 0..1)} */
async function run(o) {
  const dec = ab => new Promise((res, rej) => { try { const p = o.ac.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); } catch (e) { rej(e); } });
  let notes = o.cached && o.cached.notes, benv = o.cached && o.cached.benv;
  if (!notes) { let v = await dec(o.voiceBuf.slice(0)); const V = v.getChannelData(0).slice(0), sr = v.sampleRate; v = null; notes = await songNotes(V, sr, p => o.onProg("Reading the whole song. One time only.", p)); }
  if (!benv && o.bandBuf) { let bd = await dec(o.bandBuf.slice(0)); const L = bd.getChannelData(0), R = bd.numberOfChannels > 1 ? bd.getChannelData(1) : L, mono = new Float32Array(L.length); for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (L[i] + R[i]); benv = envelope(to16k(mono, bd.sampleRate)); bd = null; }
  let tk = await dec(await o.takeBlob.arrayBuffer()); const sr = tk.sampleRate, secs = tk.duration; let x = tk.getChannelData(0);
  if (tk.numberOfChannels > 1) { const y = tk.getChannelData(1), z = new Float32Array(x.length); for (let i = 0; i < z.length; i++) z[i] = 0.5 * (x[i] + y[i]); x = z; }
  const x16 = to16k(x, sr); tk = null; x = null;
  const fr = await swift(x16, p => o.onProg("Listening to your take.", p)), flags = benv ? sungFlags(envelope(x16), benv, notes, o.shift) : null;
  return { notes, benv, result: scoreTake(notes, fr, o.shift, secs, flags), frames: fr.t.length, bandInMic: !!flags };
}
window.VGTake = { run, scoreTake, weakest, phrases, swift, to16k, songNotes, envelope, sungFlags };
})();
