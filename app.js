/* Vocal Gym: the daily session. Audio files, recordings, scores and words stay on this device. */
(function () {
"use strict";
const VG = window.VG, app = document.getElementById("app");
const KEY = "vg.state.v1", SLOW = 0.7, PARK = 15;
const Q = (() => { const o = {}; location.search.replace(/^\?/, "").split("&").forEach(p => { if (!p) return; const kv = p.split("="); o[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || ""); }); return o; })();
const SIM = Q.sim || null, FAST = Q.fast === "1", CNT = Q.fast === "1" ? 0.1 : 0.8;   // CNT: seconds per count of the 3-2-1      // test hooks: sim = audio url pattern used in place of the mic; fast = short rests

const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = n => (n < 10 ? "0" : "") + n;
const stamp = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "_" + pad(d.getHours()) + pad(d.getMinutes()); };
const mmss = s => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ":" + pad(s % 60); };
const clip = v => v > 1 ? 1 : v < -1 ? -1 : v;
const tick = () => new Promise(r => setTimeout(r, 30));
let toastT = 0;
function toast(msg, ms) { let t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); } t.textContent = msg; clearTimeout(toastT); toastT = setTimeout(() => t.remove(), ms || 3200); }
const errs = [];
window.addEventListener("error", e => { errs.push(String(e.message)); });
window.addEventListener("unhandledrejection", e => { errs.push(String(e.reason && e.reason.message || e.reason)); });

/* ---------- saved state (this phone only) ---------- */
function blank() { return { v: 1, settings: { output: "speaker", lat: null, offsetMs: 0, warmupUrl: "" }, words: {}, lrc: {}, drills: {}, days: {} }; }
let S = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return s; } catch (e) {} return blank(); })();
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
/* a practice day runs 4 AM to 4 AM, so a session after midnight still counts for that night */
function dayKey(off) { const d = new Date(Date.now() - 4 * 3600e3 + (off || 0) * 86400e3); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function day() { const k = dayKey(); if (!S.days[k]) S.days[k] = { step: "warmup", drills: {}, reps: 0, topReps: 0, worse: 0 }; return S.days[k]; }
function dstat(id) { if (!S.drills[id]) S.drills[id] = { level: 1, cleared: [], parked: [] }; return S.drills[id]; }
function streak() { let n = 0; for (let i = 0; i < 400; i++) { const d = S.days[dayKey(-i)]; if (d && d.done) n++; else if (i > 0) break; } return n; }
function caps() { const c = (HW && HW.caps) || { reps: 150, topReps: 30 }, d = day(); return d.throat === "scratchy" ? { reps: Math.round(c.reps / 2), topReps: 0 } : c; }

/* ---------- files on the phone (IndexedDB) ---------- */
let dbp = null;
function db() { if (!dbp) dbp = new Promise((res, rej) => { const r = indexedDB.open("vocal-gym", 1); r.onupgradeneeded = () => r.result.createObjectStore("files"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); return dbp; }
const idb = (mode, fn) => db().then(d => new Promise((res, rej) => { const tx = d.transaction("files", mode), rq = fn(tx.objectStore("files")); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }));
const idbPut = (k, v) => idb("readwrite", s => s.put(v, k));
const idbGet = k => idb("readonly", s => s.get(k));
const idbKeys = () => idb("readonly", s => s.getAllKeys());
const idbDel = k => idb("readwrite", s => s.delete(k));
const fkey = (song, role) => "file:" + song + ":" + role;

/* ---------- today's plan (homework.json, updated after each take) ---------- */
let HW = null, FILES = {};
function fetchHW() {
  return fetch("homework.json?t=" + Date.now(), { cache: "no-store" }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(j => { HW = j; try { localStorage.setItem("vg.hw", JSON.stringify(j)); } catch (e) {} return j; })
    .catch(() => { const c = localStorage.getItem("vg.hw"); if (c) { HW = JSON.parse(c); return HW; } throw new Error("Couldn't load today's plan. Check your connection and reload."); });
}
async function scanFiles() { FILES = {}; let keys = []; try { keys = await idbKeys(); } catch (e) {} keys.forEach(k => { const m = /^file:([^:]+):(band|voice)$/.exec(k); if (m) { (FILES[m[1]] = FILES[m[1]] || {})[m[2]] = true; } }); }
const hasSong = s => !!(FILES[s] && FILES[s].band && FILES[s].voice);
function matchFile(name) {
  const n = name.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const role = /\bvoice\b/.test(n) ? "voice" : /\bband\b/.test(n) ? "band" : null; if (!role) return null;
  for (const id in HW.songs) if (n.indexOf(HW.songs[id].match) >= 0) return { song: id, role };
  return null;
}
const label = id => (HW.drills[id] || (EX[id] && EX[id].d) || {}).label || id;
function neededSongs() { const s = {}; (HW.gauntlet || []).forEach(id => { if (HW.drills[id]) s[HW.drills[id].song] = 1; }); if (HW.take) s[HW.take] = 1; return Object.keys(s); }
function buildPlan() {
  const d = day();
  if (d.plan && d.hw === HW.date) return d.plan;
  if (d.plan && (d.gi || 0) > 0) return d.plan;
  let g = (HW.gauntlet || []).filter(id => HW.drills[id]);
  const today = {}; g.forEach(id => { today[HW.drills[id].song] = 1; });
  const auto = Object.keys(HW.drills).filter(id => HW.drills[id].auto && today[HW.drills[id].song]);
  g = auto.slice(0, 2).concat(g);                           // the two weakest phrases from the last scored take go first
  const t = dayKey(), prev = Object.keys(S.days).filter(k => k < t && S.days[k].done).sort().pop();
  if (prev) { const pd = S.days[prev].drills || {}; g = g.filter(id => pd[id] && pd[id].parked).concat(g.filter(id => !(pd[id] && pd[id].parked))); }
  if (d.throat === "scratchy") g = g.filter(id => !HW.drills[id].top);
  d.plan = g; d.gi = 0; d.hw = HW.date; save(); return g;
}
function coachLine() {
  const t = dayKey(), keys = Object.keys(S.days).filter(k => k < t && S.days[k].done).sort(), d = day();
  if (d.done) return "Today's done. Keep going below if the throat's good.";
  if (!keys.length) return HW.note || "Day one. Clear each phrase 4 times out of 5 or it comes back tomorrow.";
  const pk = keys[keys.length - 1], p = S.days[pk], gap = Math.round((Date.parse(t) - Date.parse(pk)) / 86400e3);
  const ids = Object.keys(p.drills || {}), cleared = ids.filter(i => p.drills[i].cleared).length, parked = ids.filter(i => p.drills[i].parked && HW.drills[i]);
  let s = gap > 1 ? "You skipped " + (gap - 1) + (gap === 2 ? " day. " : " days. ") : "";
  s += "Last time: " + cleared + " of " + ids.length + " cleared.";
  if (parked.length) s += " " + label(parked[0]) + " beat you. It's first today.";
  else if (HW.note) s += " " + HW.note;
  return s;
}

/* ---------- audio ---------- */
let AC = null, out = null, mic = null, an = null, anBuf = null, wakeL = null, LOOP = null;
function ensureCtx() {
  if (!AC) { const C = window.AudioContext || window.webkitAudioContext; AC = new C({ latencyHint: "interactive" }); out = AC.createGain(); out.gain.value = 1; out.connect(AC.destination); }
  if (AC.state !== "running") { try { AC.resume(); } catch (e) {} }
  return AC;
}
function makeAnalyser() {
  an = AC.createAnalyser(); const need = new VG.Detector(AC.sampleRate).need; an.fftSize = need > 4096 ? 8192 : 4096; an.smoothingTimeConstant = 0;
  const z = AC.createGain(); z.gain.value = 0; an.connect(z); z.connect(AC.destination);     // keeps the analyser running on Safari
  anBuf = new Float32Array(an.fftSize);
  if (Q.loop) { LOOP = AC.createDelay(1); LOOP.delayTime.value = +Q.loop / 1000; out.connect(LOOP); LOOP.connect(an); }
}
const micLive = () => mic && mic.active && mic.getAudioTracks()[0] && mic.getAudioTracks()[0].readyState === "live";
/* must be called from a tap */
async function ensureAudio() {
  ensureCtx();
  if (SIM) { if (!an) makeAnalyser(); return; }
  if (micLive() && an) return;
  try { if (navigator.audioSession) navigator.audioSession.type = "play-and-record"; } catch (e) {}
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("This browser won't give a web page the mic. Open the link in Safari.");
  mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  ensureCtx(); makeAnalyser();
  const src = AC.createMediaStreamSource(mic); src.connect(an); try { startCapture(src); } catch (e) {}
}
function wake(on) { try { if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then(l => { wakeL = l; }).catch(() => {}); else if (!on && wakeL) { wakeL.release(); wakeL = null; } } catch (e) {} }
const lat = () => (SIM && !Q.loop) ? 0 : ((S.settings.output === "speaker" && S.settings.lat) ? S.settings.lat : 0.07) + (S.settings.offsetMs || 0) / 1000;
const decode = ab => new Promise((res, rej) => { try { const p = AC.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); } catch (e) { rej(e); } });

/* measure the speaker-to-mic round trip with six short ticks; null if the mic can't hear them (headphones) */
function calibrate() {
  return new Promise(res => {
    const sr = AC.sampleRate, n = 6, gap = 0.3, t0 = AC.currentTime + 0.4, buf = AC.createBuffer(1, Math.round(sr * 0.004), sr), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.sin(2 * Math.PI * 2000 * i / sr) * 0.9;
    for (let k = 0; k < n; k++) { const s = AC.createBufferSource(); s.buffer = buf; s.connect(out); s.start(t0 + k * gap); }
    const peaks = []; for (let k = 0; k < n; k++) peaks.push({ a: 0, t: 0 });
    let floor = 0, floorN = 0, lastT = AC.currentTime;
    const step = () => {
      const now = AC.currentTime; an.getFloatTimeDomainData(anBuf);
      const N = anBuf.length, i0 = Math.max(0, N - Math.round((now - lastT) * sr) - 64);
      for (let i = i0; i < N; i++) {
        const a = Math.abs(anBuf[i]), t = now - (N - i) / sr;
        if (t < t0 - 0.02) { floor += a; floorN++; continue; }
        const k = Math.floor((t - t0) / gap); if (k < 0 || k >= n) continue;
        if (a > peaks[k].a) { peaks[k].a = a; peaks[k].t = t - (t0 + k * gap); }
      }
      lastT = now;
      if (now < t0 + n * gap + 0.1) return requestAnimationFrame(step);
      const bg = floorN ? floor / floorN : 0, lags = peaks.filter(p => p.a > Math.max(0.02, bg * 8)).map(p => p.t);
      if (lags.length < 4) return res(null);
      const m = VG.median(lags); res(m > 0.005 && m < 0.35 ? m : null);
    };
    requestAnimationFrame(step);
  });
}

/* ---------- drill audio: cut each phrase out of the two song files, read the ghost notes from the voice ---------- */
const slices = {};
async function loadSongSlices(songId) {
  const band = await idbGet(fkey(songId, "band")), voice = await idbGet(fkey(songId, "voice"));
  if (!band || !voice) throw new Error("The two files for " + HW.songs[songId].title + " aren't loaded yet.");
  const ids = Object.keys(HW.drills).filter(id => HW.drills[id].song === songId), part = {};
  let b = await decode(band.buf.slice(0));
  const sr = b.sampleRate, L = b.getChannelData(0), R = b.numberOfChannels > 1 ? b.getChannelData(1) : L;
  ids.forEach(id => { const d = HW.drills[id], i0 = Math.max(0, Math.round(d.start * sr)), i1 = Math.min(L.length, Math.round(d.end * sr)); part[id] = { sr, L: L.slice(i0, i1), R: R.slice(i0, i1), i0, i1, key: d.start + "-" + d.end }; });
  b = null;
  let v = await decode(voice.buf.slice(0));
  const V = v.getChannelData(0);
  ids.forEach(id => { const q = part[id], vv = new Float32Array(Math.max(0, q.i1 - q.i0)); vv.set(V.subarray(Math.min(q.i0, V.length), Math.min(q.i1, V.length))); q.V = vv; slices[id] = q; });
  v = null;
}
/* ---------- piano: FluidR3 GM acoustic grand samples (CC BY 3.0), C3 to C5, pitch-corrected to the app's own ear ---------- */
const PN = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"], pianoBuf = {};
const PIANO_OFF = { 48: 12, 49: 11, 50: 10, 51: 7, 52: 7, 53: 6, 54: 6, 55: 10, 56: 10, 57: 10, 58: 10, 59: 12, 60: 11, 61: 11, 62: 10, 63: 21, 64: 21, 65: 22, 66: 20, 67: 5, 68: 5, 69: 5, 70: 5, 71: 18, 72: 19 };   // cents sharp, measured per sample
const pianoClamp = m => { m = Math.round(m); while (m < 48) m += 12; while (m > 72) m -= 12; return m; };
async function pianoLoad(midis) {
  for (const m0 of midis) {
    const m = pianoClamp(m0); if (pianoBuf[m]) continue;
    const r = await fetch("piano/" + PN[m % 12] + (Math.floor(m / 12) - 1) + ".mp3"); if (!r.ok) throw new Error("Piano sound didn't load.");
    const x = (await decode(await r.arrayBuffer())).getChannelData(0); let pk = 1e-6; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; }
    const g = 0.6 / pk; for (let i = 0; i < x.length; i++) x[i] *= g;                // every sample at the same level
    pianoBuf[m] = x;
  }
}
/* mix one piano note into a mono array: starts at t seconds, held for dur, then released */
function pianoAdd(dst, sr, m0, t, dur, gain) {
  const m = pianoClamp(m0), src = pianoBuf[m]; if (!src) return;
  const step = Math.pow(2, -(PIANO_OFF[m] || 0) / 1200), i0 = Math.round(t * sr), hold = Math.round(dur * sr), rel = Math.round(0.22 * sr), n = hold + rel;
  for (let i = 0; i < n && i0 + i < dst.length; i++) {
    const p = i * step, k = p | 0; if (k + 1 >= src.length) break;
    const e = i < hold ? 1 : 1 - (i - hold) / rel;
    if (i0 + i >= 0) dst[i0 + i] += (src[k] + (src[k + 1] - src[k]) * (p - k)) * e * gain;
  }
}
const pianoMode = () => S.settings.piano || "off";

/* ---------- exercises built on the phone: the piano calls, he answers. No song audio involved. ---------- */
const EX = {};
const defOf = id => HW.drills[id] || (EX[id] && EX[id].d);
const mkNote = (t0, dur, midi) => ({ t0, t1: t0 + dur, dur, voiced: dur, midi, raw: midi, target: midi, graded: true, quick: dur < 0.25, name: VG.noteName(midi), steady: 1, loose: false, parts: null });
function exHold(midi) {                                     // one note: land on it, hold it level
  const id = "hold-" + midi, sr = AC.sampleRate, hold = 3, lead = 0.9, call = new Float32Array(Math.round(1.7 * sr)), resp = new Float32Array(Math.round((lead + hold + 0.5) * sr));
  pianoAdd(call, sr, midi, 0.1, 1.3, 0.9);
  EX[id] = { d: { ex: "hold", head: "Tune-up", label: "Match and hold " + VG.noteName(midi), why: "The piano gives it. Land on it and stay level.", clear: { wins: 1, of: 1 }, park: 3, top: midi >= 66 }, sl: { sr, callMono: call, respMono: resp, notes: [mkNote(lead, hold, midi)], focus: null, line: [] } };
  return id;
}
function exScale(top) {                                     // five notes up and back; the top one is the point
  const sr = AC.sampleRate, step = 0.36, pat = [0, 2, 4, 5, 7, 5, 4, 2, 0], base = top - 7, lead = 0.9, notes = [], times = []; let t = 0;
  pat.forEach((p, i) => { const dur = i === 4 ? step * 2 : step; times.push([t, dur, base + p]); t += dur; });
  const call = new Float32Array(Math.round((0.1 + t + 0.6) * sr)), resp = new Float32Array(Math.round((lead + t + 0.5) * sr));
  times.forEach(q => { pianoAdd(call, sr, q[2], 0.1 + q[0], q[1] * 0.95, 0.8); notes.push(mkNote(lead + q[0], q[1] * 0.92, q[2])); });
  EX.scale = { d: { ex: "scale", head: "Range", label: "Five up to " + VG.noteName(top), why: "Light, on mum or nay. The top note is the point.", ladder: true, top: true }, sl: { sr, callMono: call, respMono: resp, notes, focus: 4, line: [] } };
  return "scale";
}
/* test hook: a steady tone that "sings" an exercise, optionally out of tune (?simcents=) */
function simTone(s) {
  const sr = s.sr, n = s.respMono.length, x = new Float32Array(n), dc = (+Q.simcents || 0) / 100;
  s.notes.forEach(o => { const f = VG.midiToHz(o.target + dc); for (let i = Math.round(o.t0 * sr); i < Math.round(o.t1 * sr) && i < n; i++) { const t = i / sr; x[i] = 0.3 * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.25 * Math.sin(6 * Math.PI * f * t)); } });
  const b = AC.createBuffer(1, n, sr); b.getChannelData(0).set(x); return b;
}

async function loadDrill(id) {
  if (EX[id]) { const s = EX[id].sl; if (SIM && !s.sim) s.sim = simTone(s); return s; }
  const d = HW.drills[id];
  if (!slices[id] || slices[id].key !== d.start + "-" + d.end) await loadSongSlices(d.song);
  const sl = slices[id];
  if (!sl || !sl.L.length) throw new Error("That phrase is outside the audio file. Reload the right files.");
  if (!sl.notes) { await tick(); const p = VG.prepareDrill(sl.V, sl.sr, d); sl.notes = p.notes; sl.focus = p.focus; sl.line = p.line || []; }
  if (!sl.notes.some(n => n.graded)) throw new Error("Couldn't read the notes in this phrase. Check that the [voice] file is the right one.");
  if (pianoMode() !== "off") { try { await pianoLoad(sl.notes.map(n => n.midi)); } catch (e) {} }
  if (SIM && !sl.sim) { const r = await fetch(SIM.replace("{id}", id)); sl.sim = r.ok ? await decode(await r.arrayBuffer()) : null; }
  return sl;
}
/* call = band + the original singer (phrase only), with the piano doubling or replacing him if switched on.
   response = drums only on the speaker (keeps the mic clean), full band in headphones. Exercises bring their own. */
const RATES = [1, 0.8, 0.6];
function buffers() {
  const sl = G.sl, d = G.d, rate = G.rate, key = rate + "|" + S.settings.output + "|" + pianoMode();
  if (G.bufKey === key) return G.buf;
  const sr = sl.sr; let call, resp, notes = sl.notes;
  if (sl.callMono) {
    call = AC.createBuffer(1, sl.callMono.length, sr); call.getChannelData(0).set(sl.callMono);
    resp = AC.createBuffer(1, sl.respMono.length, sr); resp.getChannelData(0).set(sl.respMono);
  } else {
    let L = sl.L, R = sl.R, V = sl.V;
    if (rate !== 1) { sl.slowBy = sl.slowBy || {}; if (!sl.slowBy[rate]) sl.slowBy[rate] = { a: VG.stretch([sl.L, sl.R, sl.V], sr, rate), notes: VG.slowNotes(sl.notes, rate) }; L = sl.slowBy[rate].a[0]; R = sl.slowBy[rate].a[1]; V = sl.slowBy[rate].a[2]; notes = sl.slowBy[rate].notes; }
    const n = L.length, pm = pianoMode(); let P = null;
    if (pm !== "off") { P = new Float32Array(n); notes.forEach(o => pianoAdd(P, sr, o.midi, o.t0, o.dur, 0.7)); }
    call = AC.createBuffer(1, n, sr); resp = AC.createBuffer(1, n, sr);
    const c = call.getChannelData(0), r = resp.getChannelData(0);
    const f0 = ((d.from != null ? d.from - d.start : 0) - 0.12) / rate * sr, f1 = ((d.to != null ? d.to - d.start : d.end - d.start) + 0.10) / rate * sr, fin = 0.06 * sr, fout = 0.12 * sr;
    const hp = S.settings.output === "headphones", edge = Math.round(0.006 * sr), vg = pm === "only" ? 0 : 0.8;
    for (let i = 0; i < n; i++) {
      const g = i < f0 ? 0 : i < f0 + fin ? (i - f0) / fin : i < f1 ? 1 : i < f1 + fout ? 1 - (i - f1) / fout : 0;
      const e = i < edge ? i / edge : i > n - edge ? (n - i) / edge : 1, band = L[i] + R[i];
      c[i] = clip((0.5 * band + vg * V[i] * g + (P ? P[i] : 0)) * e);
      r[i] = clip((hp ? 0.6 * band : 0.65 * R[i]) * e);
    }
  }
  G.bufKey = key; G.buf = { call, resp, notes, len: resp.duration, callLen: call.duration };
  return G.buf;
}

/* ---------- hear it back: the mic is kept in a short loop so the last rep can be played next to the original ---------- */
let ring = null, ringW = 0;
function startCapture(node) {
  if (ring || !AC.createScriptProcessor) return;
  ring = new Float32Array(Math.round(AC.sampleRate * 24));
  const sp = AC.createScriptProcessor(4096, 1, 1), z = AC.createGain(); z.gain.value = 0;
  sp.onaudioprocess = e => { const x = e.inputBuffer.getChannelData(0); for (let i = 0; i < x.length; i++) { ring[ringW] = x[i]; if (++ringW >= ring.length) ringW = 0; } };
  node.connect(sp); sp.connect(z); z.connect(AC.destination);
}
function lastSeconds(secs) {
  const n = Math.min(ring.length, Math.round(secs * AC.sampleRate)), o = new Float32Array(n); let r = (ringW - n + ring.length) % ring.length;
  for (let i = 0; i < n; i++) { o[i] = ring[r]; if (++r >= ring.length) r = 0; }
  return o;
}

/* ---------- views ---------- */
let timers = [], raf = 0, G = null, TK = null;
function stopAll() {
  timers.forEach(clearInterval); timers = []; cancelAnimationFrame(raf);
  if (G) { killSrc(); G = null; }
  if (TK) { try { TK.audio.pause(); } catch (e) {} try { if (TK.mr && TK.mr.state !== "inactive") { TK.discard = true; TK.mr.stop(); } } catch (e) {} TK = null; }
  wake(false);
  const o = $(".overlay"); if (o) o.remove(); const s = $(".sheet"); if (s) s.remove();
}
function render(html) {
  app.innerHTML = '<header class="bar"><span class="brand">VOCAL GYM</span><span class="right">' + (streak() ? '<span class="streak">Day ' + streak() + "</span>" : "") + '<button class="icon" id="gear">Settings</button></span></header>' + html;
  $("#gear").onclick = () => { stopAll(); viewSettings(); };
  window.scrollTo(0, 0);
}
/* wall-clock countdown: keeps counting while he is in another app */
function countdown(secs, onTick, onDone) {
  const end = Date.now() + secs * 1000; let done = false;
  const f = () => { const left = (end - Date.now()) / 1000; onTick(Math.max(0, left)); if (left <= 0 && !done) { done = true; clearInterval(id); onDone && onDone(); } };
  const id = setInterval(f, 250); timers.push(id); f();
  return id;
}

function viewHome() {
  stopAll();
  const d = day(), need = neededSongs(), missing = need.filter(s => !hasSong(s)), plan = buildPlan();
  const order = ["warmup", "checkin", "tuneup", "gauntlet", "take", "cooldown", "done"], at = order.indexOf(d.step);
  const song = plan.length ? HW.songs[HW.drills[plan[0]].song].title : "";
  const steps = [["Warm-up", (HW.warmupMinutes || 10) + " min"], ["Check-in", "10 sec"], ["Tune-up", "piano · 3 min"], ["Gauntlet", song + " · " + plan.length + (plan.length === 1 ? " phrase" : " phrases")], ["Today's take", "one full pass"], ["Cool-down", "2 min"]];
  const dt = new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  let h = '<h1>' + esc(dt) + '</h1><p class="coach">' + esc(coachLine()) + "</p>";
  if (missing.length) h += filesCard(need);
  h += '<h2>Today</h2><ul class="steps">' + steps.map((s, i) => '<li class="' + (i < at ? "done" : i === at ? "now" : "") + '"><span class="n">' + (i + 1) + '</span><span class="t">' + esc(s[0]) + '</span><span class="d">' + esc(s[1]) + "</span></li>").join("") + "</ul>";
  h += '<div class="spacer"></div>';
  if (d.step === "done") h += '<button class="btn" id="go">KEEP GOING</button>';
  else h += '<button class="btn" id="go"' + (missing.length ? " disabled" : "") + ">" + (at > 0 ? "RESUME" : "START") + "</button>";
  h += '<button class="btn ghost small" id="ear">Ear trainer: pitch by ear, no timer</button>';
  render(h);
  bindFiles();
  $("#go").onclick = () => { ensureCtx(); goStep(); };
  $("#ear").onclick = () => { location.href = "ear.html"; };
}
function filesCard(songs) {
  return '<div class="card"><b>Load your practice files</b><p class="sub" style="margin:6px 0 0">One time. Pick them from Files; they stay on this phone.</p><ul class="files">' +
    songs.map(s => ["band", "voice"].map(r => "<li><span>" + esc(HW.songs[s][r]) + '</span><span class="' + (FILES[s] && FILES[s][r] ? 'ok">loaded' : 'no">missing') + "</span></li>").join("")).join("") +
    '</ul><label class="btn small ghost" style="margin-top:10px">Choose files<input class="pick vh" type="file" accept=".mp3,audio/mpeg,audio/*" multiple></label></div>';
}
function bindFiles() {
  document.querySelectorAll("input.pick").forEach(p => { p.onchange = async () => {
    let ok = 0, bad = [];
    for (const f of Array.from(p.files || [])) { const m = matchFile(f.name); if (!m) { bad.push(f.name); continue; } try { await idbPut(fkey(m.song, m.role), { name: f.name, size: f.size, buf: await f.arrayBuffer() }); ok++; dropSlices(m.song); } catch (e) { bad.push(f.name); } }
    await scanFiles(); toast(ok + (ok === 1 ? " file loaded." : " files loaded.") + (bad.length ? " Didn't recognise: " + bad.join(", ") : ""), 4500);
    const sh = $(".sheet"); if (sh) { sh.remove(); viewSettings(); } else if ($(".list")) viewDone(); else viewHome();
  }; });
}
function dropSlices(song) { for (const id in slices) if (HW.drills[id] && HW.drills[id].song === song) delete slices[id]; }

function goStep() {
  const d = day();
  if (d.step === "warmup") return viewWarmup();
  if (d.step === "checkin") return viewCheckin();
  if (d.step === "tuneup") return viewTuneup();
  if (d.step === "gauntlet") return viewGate(runGauntlet);
  if (d.step === "take") return viewTake();
  if (d.step === "cooldown") return viewCooldown();
  return viewDone();
}
/* after a reload the mic is off: one tap turns it back on */
function viewGate(next) {
  if (SIM || (micLive() && an)) { ensureAudio().then(next); return; }
  render('<h1>Mic on</h1><p class="coach">One tap and you\'re back in.</p><div class="spacer"></div><button class="btn" id="on">MIC ON</button>');
  $("#on").onclick = () => ensureAudio().then(next).catch(e => toast(micError(e), 6000));
}
const micError = e => (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) ? "Mic is blocked. In Safari tap aA in the address bar, Website Settings, Microphone, Allow. Then reload." : (e && e.message) || "Couldn't start the mic.";

function viewWarmup() {
  stopAll();
  const d = day(), mins = HW.warmupMinutes || 10, url = S.settings.warmupUrl;
  let h = '<h1>Warm-up</h1><p class="coach">' + mins + " minutes. Your video, your routine. The gauntlet opens when the clock runs out.</p>";
  h += '<div class="big" id="clock">' + mmss(mins * 60) + "</div>";
  h += url ? '<p class="sub">' + esc(url.replace(/^https?:\/\//, "").slice(0, 48)) + "</p>" : '<p class="sub">Paste your warm-up video link once and it lives here.</p><input type="url" id="url" placeholder="https://youtu.be/..." inputmode="url">';
  h += '<div class="spacer"></div><button class="btn" id="open">' + (url ? "OPEN WARM-UP AND START CLOCK" : "START THE CLOCK") + '</button><button class="btn ghost" id="done" disabled>DONE</button><button class="icon" id="skip" style="align-self:center;margin-top:10px">Already warm</button>';
  render(h);
  const start = () => { if (d.warmT0) return; d.warmT0 = Date.now(); save(); run(); };
  const run = () => { const left0 = mins * 60 - (Date.now() - d.warmT0) / 1000; countdown(FAST ? 1 : left0, s => { const c = $("#clock"); if (c) c.textContent = mmss(s); }, () => { const b = $("#done"); if (b) b.disabled = false; }); };
  if (d.warmT0) run();
  $("#open").onclick = () => {
    const i = $("#url"); if (i) { const v = i.value.trim(); if (v && !/^https?:\/\//.test(v)) return toast("Paste the full link, starting with https://"); S.settings.warmupUrl = v; save(); }
    start(); if (S.settings.warmupUrl) window.open(S.settings.warmupUrl, "_blank", "noopener");
    if (i) viewWarmup();
  };
  $("#done").onclick = () => { d.warm = "done"; d.step = "checkin"; save(); viewCheckin(); };
  $("#skip").onclick = () => { d.warm = "skipped"; d.step = "checkin"; save(); viewCheckin(); };
}

function viewCheckin() {
  stopAll();
  const d = day();
  let h = '<h1>Check-in</h1><p class="coach">Throat right now?</p><div class="seg" id="thr">' + [["good", "Good"], ["scratchy", "Scratchy"], ["hoarse", "Hoarse"]].map(t => '<button data-v="' + t[0] + '" class="' + (d.throat === t[0] ? "on" : "") + '">' + t[1] + "</button>").join("") + "</div>";
  h += '<p class="sub" id="thrSay" style="margin-top:10px;min-height:42px"></p>';
  h += '<h2>Sound comes out of</h2><div class="seg" id="outp">' + [["speaker", "Phone speaker"], ["headphones", "Wired headphones"]].map(t => '<button data-v="' + t[0] + '" class="' + (S.settings.output === t[0] ? "on" : "") + '">' + t[1] + "</button>").join("") + "</div>";
  h += '<p class="sub" style="margin-top:10px">Not AirPods. With the mic on, iOS drops Bluetooth to phone-call quality.</p>';
  h += '<div class="meter"><i id="lvl"></i></div><p class="sub" id="micSay" style="margin-top:10px;min-height:44px"></p><div class="spacer"></div><button class="btn" id="micon" disabled>MIC ON</button>';
  render(h);
  const say = () => { $("#thrSay").textContent = d.throat === "good" ? "Full session." : d.throat === "scratchy" ? "No top-note phrases today, and half the reps." : d.throat === "hoarse" ? "No singing today. Rest it. The streak survives a rest day you call honestly." : ""; $("#micon").disabled = !d.throat; $("#micon").textContent = d.throat === "hoarse" ? "CALL IT A REST DAY" : "MIC ON"; };
  say();
  $("#thr").onclick = e => { const v = e.target.dataset.v; if (!v) return; d.throat = v; d.plan = null; save(); Array.from($("#thr").children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); say(); };
  $("#outp").onclick = e => { const v = e.target.dataset.v; if (!v) return; S.settings.output = v; save(); Array.from($("#outp").children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
  $("#micon").onclick = async () => {
    if (d.throat === "hoarse") { d.step = "done"; d.done = true; d.rest = true; save(); return viewDone(); }
    const b = $("#micon"), ms = $("#micSay"); b.disabled = true;
    try { await ensureAudio(); } catch (e) { ms.textContent = micError(e); b.disabled = false; return; }
    if (AC.state !== "running") { ms.textContent = "Tap once more to start the sound."; b.disabled = false; b.textContent = "START SOUND"; return; }
    ms.textContent = "Hum one easy note and hold it.";
    const heard = SIM ? { midi: 57 } : await humTest();
    if (!$("#micSay")) return;
    if (!heard) { ms.textContent = "I can't hear you. Check the mic permission, get closer, then try again."; b.disabled = false; return; }
    ms.textContent = "Got you on " + VG.noteName(heard.midi) + ".";
    if (S.settings.output === "speaker" && !SIM) {
      ms.textContent += " Checking the speaker delay. Stay quiet for two seconds.";
      const l = await calibrate(); if (l) { S.settings.lat = l; save(); }
      if (!$("#micSay")) return;
      ms.textContent = "Got you on " + VG.noteName(heard.midi) + ". " + (l ? "Speaker delay " + Math.round(l * 1000) + " ms." : "Couldn't hear the ticks, using the default delay.");
    }
    d.step = "tuneup"; buildPlan(); save();
    b.disabled = false; b.textContent = "START THE TUNE-UP"; b.onclick = () => { ensureCtx(); viewTuneup(); };
  };
}
function humTest() {
  return new Promise(res => {
    const det = new VG.Detector(AC.sampleRate, { fmin: 80 }), t0 = performance.now(); let run = [];
    const step = () => {
      const bar = $("#lvl"); if (!bar) return res(null);
      an.getFloatTimeDomainData(anBuf);
      const p = det.detect(anBuf, anBuf.length - det.need);
      bar.style.width = Math.min(100, Math.max(0, (20 * Math.log10(det.rms + 1e-6) + 60) * 1.8)) + "%";
      if (p && p.clarity > 0.8) { run.push(p.midi); if (run.length > 40) run.shift(); if (run.length >= 30 && Math.max.apply(null, run) - Math.min.apply(null, run) < 1.5) return res({ midi: VG.median(run) }); }
      else if (run.length) run = [];
      if (performance.now() - t0 > 12000) return res(null);
      requestAnimationFrame(step);
    };
    step();
  });
}

/* ---------- the gauntlet ---------- */
function runGauntlet() {
  const d = day(), list = buildPlan(), c = caps();
  while (d.gi < list.length && HW.drills[list[d.gi]].top && d.topReps >= c.topReps) d.gi++;        // top notes capped: skip them
  if (d.gi >= list.length || d.reps >= c.reps) { d.step = "take"; save(); return viewRest({ secs: 180, min: 60, title: "Gauntlet done.", sub: "Three minutes, then one full take. Water.", next: viewTake }); }
  const id = list[d.gi];
  startDrill(id, "gauntlet", kind => {
    d.gi++; save();
    if (kind === "capped") return runGauntlet();
    const top = HW.drills[id].top, ask = d.gi % 2 === 0 && d.gi < list.length;
    viewRest({ secs: top ? 150 : 120, min: top ? 150 : 30, title: kind === "cleared" ? "Cleared." : "Parked. It's back tomorrow.", sub: "Water. No talking over it.", ask, next: runGauntlet });
  });
}
function viewRest(o) {
  stopAll();
  const d = day();
  let h = "<h1>" + esc(o.title) + '</h1><p class="coach">' + esc(o.sub) + '</p><div class="big" id="clock"></div>';
  if (o.ask) h += '<h2>Throat, compared with when you started</h2><div class="seg" id="thr2"><button data-v="same">Same</button><button data-v="worse">Worse</button></div><p class="sub" id="say2" style="margin-top:10px;min-height:42px"></p>';
  h += '<div class="spacer"></div><button class="btn" id="next" disabled>NEXT</button>';
  render(h);
  let timeOk = false, ansOk = !o.ask, ended = false;
  const upd = () => { const b = $("#next"); if (b) b.disabled = !(timeOk && ansOk); };
  const total = FAST ? 1 : o.secs, min = FAST ? 0 : (o.min == null ? o.secs : o.min);
  countdown(total, s => { const c = $("#clock"); if (c) c.textContent = mmss(s); if (total - s >= min && !timeOk) { timeOk = true; upd(); } }, () => { timeOk = true; upd(); });
  if (o.ask) $("#thr2").onclick = e => {
    const v = e.target.dataset.v; if (!v || ansOk) return; ansOk = true; e.target.classList.add("on");
    if (v === "worse") {
      d.worse++;
      if (d.worse >= 2) { ended = true; $("#say2").textContent = "That's twice. Session's over. Cool down and rest it."; }
      else { d.plan = d.plan.slice(0, d.gi).concat(d.plan.slice(d.gi).filter(id => !HW.drills[id].top)); d.noTop = true; $("#say2").textContent = "Top notes are done for today. The rest stays."; }
      save();
    } else $("#say2").textContent = "Good. Keep it easy.";
    upd();
  };
  $("#next").onclick = () => { ensureCtx(); if (ended) { d.step = "cooldown"; save(); return viewCooldown(); } o.next(); };
}

function startDrill(id, mode, onEnd) {
  stopAll();
  const d = defOf(id), st = dstat(id), dd = day(), bag = d.ex ? (dd.ex = dd.ex || {}) : dd.drills;
  if (!bag[id]) bag[id] = { reps: 0, pass: 0, slow: 0, miss: {} };
  G = { id, d, mode, onEnd, level: st.level, lv: VG.LEVELS[st.level - 1], log: bag[id], hist: [], rate: 1, state: "loading", paused: false, sinceBreak: 0, failRun: 0, slowPass: 0, needle: 0, needleNote: -1, heardAt: 0, tries: 0 };
  G.blind = G.level >= 3;                                   // from Level 3 the needle and trace are hidden while he sings: ears first, result after
  viewDrill(); wake(true);
  loadDrill(id).then(sl => {
    if (!G || G.id !== id) return;
    G.sl = sl; G.focus = sl.focus; setPhase("call", "GET READY");
    const first = !S.seenHow && !d.ex; if (first) { S.seenHow = true; save(); $("#verdict").textContent = "He sings it, you listen. Then the band comes back and it's you. Every yellow bar is a note you owe, runs included. Keep the needle in the green."; }
    beginGap(FAST ? 0.1 : first ? 8 : 0.6); loop();
  }).catch(e => { if (!G || G.id !== id) return; setPhase("bad", "CAN'T LOAD"); $("#verdict").textContent = (e && e.message) || String(e); });
}
function viewDrill() {
  const d = G.d, dd = day(), plan = dd.plan || [], pos = plan.indexOf(G.id);
  const head = d.ex ? d.head : HW.songs[d.song].title + (G.mode === "gauntlet" && pos >= 0 ? " · " + (pos + 1) + " of " + plan.length : " · keep going");
  let h = '<div class="dsong">' + esc(head) + '</div><div class="dlabel">' + esc(d.label) + '</div><div class="dmeta"><span>' + esc(G.lv.name.toUpperCase() + " · " + G.lv.say + (G.blind ? " · ears only" : "")) + '</span><span class="dots" id="dots"></span></div>';
  h += '<div class="phase call" id="phase">LOADING</div><canvas id="lane"></canvas>';
  h += '<div class="tuner"><div class="tzone" id="tzone"></div><div class="tneedle" id="needle"></div></div><div class="tlabels"><span>FLAT</span><b id="tnote"></b><span>SHARP</span></div>';
  h += '<div class="words" id="words"></div><div class="verdict" id="verdict">' + esc(d.why || "") + '</div><button class="icon" id="bHear" style="display:none;align-self:flex-start;padding:4px 0 8px">Hear yours, then the original</button><div class="gapbar"><i id="gapbar"></i></div>';
  h += '<div class="ctrls"><button id="bPause">Pause</button><button id="bSlow">Slow</button><button id="bWords">' + (d.ex ? "Piano" : "Words") + '</button><button id="bPark">' + (d.ex ? "Skip" : d.auto ? "Not mine" : "Park it") + "</button></div>";
  h += '<div class="cap" id="cap"></div><button class="icon" id="bAuto" style="align-self:center;padding:8px"></button>' + (d.ex ? "" : '<button class="icon" id="bPiano" style="align-self:center;padding:4px 8px"></button>');
  render(h);
  const z = $("#tzone"); z.style.left = (50 - G.lv.stayCents / 2) + "%"; z.style.width = G.lv.stayCents + "%";
  $("#words").textContent = d.ex ? "" : wordsFor(G.id);
  $("#bPause").onclick = () => {
    if (G.wait && !G.paused) { ensureCtx(); G.wait = false; G.shown = null; G.gapLen = 2 * CNT; G.gapEnd = performance.now() + G.gapLen * 1000; const b = $("#bPause"); b.textContent = "Pause"; b.classList.remove("go"); return; }
    pauseDrill(!G.paused);
  };
  $("#bAuto").onclick = () => { S.settings.auto = !autoOn(); save(); autoLabel(); if (autoOn() && G.wait && !G.paused) $("#bPause").onclick(); };
  autoLabel();
  if (d.ex) { $("#bSlow").disabled = true; $("#bWords").onclick = () => { if (G.buf && G.state === "gap") { ensureCtx(); killSrc(); G.srcs = [play(G.buf.call, AC.currentTime + 0.05)]; } }; }
  else {
    $("#bSlow").onclick = () => { G.manualSlow = true; setRate(RATES[(RATES.indexOf(G.rate) + 1) % RATES.length]); };
    $("#bWords").onclick = () => { pauseDrill(true); sheetWords(G.id); };
    const pl = () => { $("#bPiano").textContent = "Piano in the call: " + ({ off: "off", with: "with him", only: "instead of him" })[pianoMode()] + ". Change"; };
    $("#bPiano").onclick = async () => { S.settings.piano = ({ off: "with", with: "only", only: "off" })[pianoMode()]; save(); pl(); if (pianoMode() !== "off" && G.sl) { try { await pianoLoad(G.sl.notes.map(n => n.midi)); } catch (e) { toast("Piano sound didn't load."); } } };
    pl();
  }
  $("#bHear").onclick = playAB;
  let armed = 0;
  $("#bPark").onclick = () => { if (d.ex || Date.now() - armed < 3000) { G.byHand = true; return endDrill("parked"); } armed = Date.now(); $("#bPark").textContent = "Sure?"; setTimeout(() => { const b = $("#bPark"); if (b) b.textContent = d.auto ? "Not mine" : "Park it"; }, 3000); };
  dots(); capLine();
}
function autoLabel() { const b = $("#bAuto"); if (b) b.textContent = autoOn() ? "Reps start on their own. Switch to tap" : "Reps start when you tap GO. Switch to auto"; }
function capLine() { const e = $("#cap"), d = day(), c = caps(); if (e) e.textContent = G && G.d.ex ? "" : "Reps today " + d.reps + " of " + c.reps + (G && G.d.top ? " · top-note reps " + d.topReps + " of " + c.topReps : ""); }
function dots() { const e = $("#dots"); if (!e || !G) return; if (G.d.ex) { e.innerHTML = ""; return; } const h5 = G.hist.slice(-5); let s = ""; for (let i = 0; i < 5; i++) s += '<i class="' + (h5[i] == null ? "" : h5[i] ? "p" : "f") + '"></i>'; e.innerHTML = s; }
function setPhase(cls, txt) { const p = $("#phase"); if (p) { p.className = "phase " + cls; p.textContent = txt; } }
function wordsFor(id) {
  if (S.words[id]) return S.words[id];
  const d = HW.drills[id]; if (!d) return ""; const l = S.lrc[d.song]; if (!l) return "";
  return l.filter(x => x[0] >= (d.from || d.start) - 1 && x[0] <= (d.to || d.end)).map(x => x[1]).join(" / ");
}
function sheetWords(id) {
  const s = document.createElement("div"); s.className = "sheet";
  s.innerHTML = '<h1>Words</h1><p class="sub">Type or paste the words for this phrase. They stay on this phone.</p><textarea id="wtxt">' + esc(S.words[id] || wordsFor(id)) + '</textarea><button class="btn" id="wsave">SAVE</button><button class="btn ghost" id="wcancel">CANCEL</button>';
  document.body.appendChild(s);
  $("#wsave").onclick = () => { const v = $("#wtxt").value.trim(); if (v) S.words[id] = v; else delete S.words[id]; save(); s.remove(); const w = $("#words"); if (w) w.textContent = wordsFor(id); };
  $("#wcancel").onclick = () => s.remove();
}
const autoOn = () => S.settings.auto !== false;
/* between reps: hold what's on screen for a moment, then count 3-2-1 into the next rep. In tap mode, wait for GO instead. */
function beginGap(hold) {
  if (!G) return;
  G.state = "gap"; G.shown = null;
  const b = $("#bPause");
  if (!autoOn()) { G.wait = true; G.gapEnd = 1e15; if (b) { b.textContent = "GO"; b.classList.add("go"); } return; }
  G.wait = false; G.gapLen = hold + 3 * CNT; G.gapEnd = performance.now() + G.gapLen * 1000;
}
function killSrc() { if (G && G.srcs) { G.srcs.forEach(x => { try { x.stop(); } catch (e) {} }); G.srcs = null; } }
function play(buf, when, dest) { const s = AC.createBufferSource(); s.buffer = buf; s.connect(dest || out); s.start(when); return s; }
function pauseDrill(p) {
  if (!G || G.state === "loading" || G.state === "over") return;
  G.paused = p; const b = $("#bPause"); if (b) { b.textContent = p ? "Resume" : "Pause"; b.classList.toggle("on", p); b.classList.remove("go"); }
  if (p) { killSrc(); G.rep = null; G.state = "gap"; G.wait = false; setPhase("call", "PAUSED"); }
  else { ensureCtx(); setPhase("call", "GET READY"); beginGap(0.2); }
}
function setRate(rate) {
  if (!G || G.rate === rate) return;
  killSrc(); G.rep = null; G.rate = rate; G.last = null; G.lastFrames = null; G.failRun = 0; G.slowPass = 0;
  const b = $("#bSlow"); if (b) { b.classList.toggle("on", rate !== 1); b.textContent = rate === 1 ? "Slow" : Math.round(rate * 100) + "%"; }
  setPhase("call", rate === 1 ? "FULL SPEED" : Math.round(rate * 100) + "% SPEED");
  beginGap(1.2);
  if (rate !== 1) setTimeout(() => { if (G) try { buffers(); } catch (e) {} }, 60);            // stretch while the banner shows
}
function nextRep() {
  if (!G || G.paused) return;
  ensureCtx();
  if (AC.state !== "running") { G.paused = true; setPhase("call", "TAP RESUME"); const b = $("#bPause"); if (b) { b.textContent = "Resume"; b.classList.add("on"); } return; }
  const b = buffers(), t0 = AC.currentTime + 0.2;
  G.srcs = [play(b.call, t0), play(b.resp, t0 + b.callLen)];
  if (SIM && G.sl.sim && an) G.srcs.push(play(G.sl.sim, t0 + b.callLen, LOOP || an));
  G.rep = { t0, callLen: b.callLen, len: b.len, notes: b.notes, L: new VG.Listener(AC.sampleRate, b.notes), phase: "" };
  G.state = "rep"; G.last = null; G.lastFrames = null; G.needleNote = -1; G.wait = false; G.shown = null;
  const pb = $("#bPause"); if (pb) { pb.textContent = "Pause"; pb.classList.remove("go"); }
  const v = $("#verdict"); if (v) v.textContent = ""; const gb = $("#gapbar"); if (gb) gb.style.width = "0"; const hb = $("#bHear"); if (hb) hb.style.display = "none";
}
function hear(rep, now) {
  if (!an) return;
  an.getFloatTimeDomainData(anBuf);
  const need = rep.L.det.need, tp = now - need / 2 / AC.sampleRate - (rep.t0 + rep.callLen) - lat();
  const r = rep.L.hear(anBuf, anBuf.length - need, tp), i = rep.L.noteAt(tp), nt = i >= 0 ? rep.notes[i] : null, nd = $("#needle"), tn = $("#tnote");
  if (!nd) return;
  if (G.blind) { tn.textContent = nt ? nt.name : ""; return; }
  if (r && nt) {
    const c = Math.max(-100, Math.min(100, VG.foldCents(r.midi, nt.target)));
    G.needle = (G.needleNote !== i || now - G.heardAt > 0.25) ? c : G.needle + (c - G.needle) * 0.14;     // a slow, broad needle
    G.needleNote = i; G.heardAt = now;
    nd.style.left = (50 + G.needle / 2) + "%"; nd.className = "tneedle live" + (Math.abs(G.needle) <= G.lv.stayCents ? " in" : "");
    const a = Math.round(Math.abs(G.needle)); tn.textContent = nt.name + (a <= 8 ? " · on it" : G.needle < 0 ? " · " + a + " flat" : " · " + a + " sharp");
  } else if (now - G.heardAt > 0.3) { nd.className = "tneedle"; tn.textContent = nt ? nt.name : ""; }
}
/* keep his last rep so he can hear it next to the original */
function grabMine(rep) {
  G.mine = null;
  if (!ring || SIM) return;
  const x = lastSeconds(rep.len + 0.3); let pk = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; }
  if (pk < 0.01) return;
  const g = Math.min(8, 0.8 / pk), buf = AC.createBuffer(1, x.length, AC.sampleRate), o = buf.getChannelData(0); for (let i = 0; i < x.length; i++) o[i] = x[i] * g;
  G.mine = buf; const b = $("#bHear"); if (b) b.style.display = "";
}
function playAB() {
  if (!G || !G.mine || !G.buf || G.state !== "gap" || G.paused) return;
  ensureCtx(); killSrc(); const t0 = AC.currentTime + 0.15, a = G.mine.duration;
  G.srcs = [play(G.mine, t0), play(G.buf.call, t0 + a + 0.25)];
  G.state = "ab"; G.wait = false; G.ab = { t0, mid: t0 + a + 0.1, end: t0 + a + 0.25 + G.buf.callLen + 0.2, was: [$("#phase").className, $("#phase").textContent] };
}
function finishRep() {
  const rep = G.rep; killSrc(); G.rep = null;
  const grid = VG.toGrid(rep.L.frames, 0.02, 0, rep.len + 0.3), g = VG.gradeRep(rep.notes, grid, Object.assign({ focus: G.focus }, G.lv));
  const d = day(), full = G.rate === 1, ex = !!G.d.ex;
  G.last = g; G.lastFrames = rep.L.frames; G.log.reps++; G.tries++;
  if (!ex) { d.reps++; if (G.d.top) d.topReps++; }
  if (full) { G.hist.push(g.pass); if (g.pass) G.log.pass++; } else G.log.slow++;
  G.failRun = g.pass ? 0 : G.failRun + 1; G.slowPass = (!full && g.pass) ? G.slowPass + 1 : 0;
  g.notes.forEach((r, i) => {
    if (!r.graded) return;
    if (!r.ok) { const k = r.name + " " + r.why; G.log.miss[k] = (G.log.miss[k] || 0) + 1; }
    if (!rep.notes[i].quick && r.cents != null) { G.log.cs = (G.log.cs || 0) + Math.abs(r.cents); G.log.cn = (G.log.cn || 0) + 1; }   // average miss on held notes, for the progress chart
  });
  grabMine(rep); save(); dots(); capLine();
  const nd = $("#needle"); if (nd) nd.className = "tneedle";
  setPhase(g.pass ? "good" : "bad", g.pass ? (full ? "YES" : "YES, SLOW") : "NO");
  let msg = VG.verdict(g, G.focus);
  if (G.d.ladder) return ladderStep(g, msg);
  const need = G.d.clear || { wins: 4, of: 5 }, last = G.hist.slice(-need.of), wins = last.filter(Boolean).length, c = caps(), ri = RATES.indexOf(G.rate);
  if (full && wins >= need.wins) return endDrill("cleared");
  if ((ex ? G.tries : G.log.reps) >= (G.d.park || PARK)) return endDrill("parked");
  if (!ex && (d.reps >= c.reps || (G.d.top && d.topReps >= c.topReps))) return endDrill("capped");
  let gap = g.pass ? 1.2 : 2.2;
  if (!ex && !G.manualSlow) {                               // three misses in a row: slow it down a notch. Two clean ones slow: back up a notch.
    if (G.failRun >= 3 && ri < RATES.length - 1) return setRateSoon(RATES[ri + 1], msg);
    if (G.slowPass >= 2 && ri > 0) return setRateSoon(RATES[ri - 1], msg);
  }
  if (full && !ex) msg += "  " + wins + " of the last " + last.length + ". Need " + need.wins + " of " + need.of + ".";
  G.sinceBreak++; if (!ex && G.sinceBreak >= 4) { G.sinceBreak = 0; gap = 13; msg += "  Breathe. Sip."; }
  const v = $("#verdict"); if (v) v.textContent = msg;
  beginGap(FAST ? 0.1 : gap);
}
function setRateSoon(rate, msg) { G.state = "gap"; G.wait = false; G.gapLen = 2.4; G.gapEnd = performance.now() + 1e9; const v = $("#verdict"); if (v) v.textContent = msg; setTimeout(() => { if (G && !G.paused) setRate(rate); }, FAST ? 200 : 2000); }
/* range step-ups: a clean pattern moves it up a half step; two misses at one height ends it */
function ladderStep(g, msg) {
  const L = G.lad, v = $("#verdict");
  if (g.pass) { L.best = L.top; L.fails = 0; L.top++; } else L.fails++;
  if (L.fails >= 2 || L.top > L.max) {
    if (L.best != null) { S.range = S.range || { hist: [] }; S.range.best = Math.max(S.range.best || 0, L.best); S.range.hist.push([dayKey(), L.best]); S.range.hist = S.range.hist.slice(-90); }
    day().rangeTop = L.best; save(); return endDrill("ladder");
  }
  if (g.pass) { exScale(L.top); G.sl = EX.scale.sl; if (SIM) G.sl.sim = simTone(G.sl); G.d = EX.scale.d; G.focus = G.sl.focus; G.bufKey = null; const dl = $(".dlabel"); if (dl) dl.textContent = G.d.label; msg = "Clean. Up a half step."; }
  if (v) v.textContent = msg;
  beginGap(FAST ? 0.1 : g.pass ? 0.4 : 1.6);
}
function endDrill(kind) {
  if (!G) return;
  killSrc(); cancelAnimationFrame(raf); G.state = "over";
  const st = dstat(G.id), k = dayKey(), fn = G.onEnd, lvl = G.level, ex = G.d.ex;
  if (kind === "cleared") { if (st.cleared.indexOf(k) < 0) st.cleared.push(k); G.log.cleared = lvl; if (st.level < 4 && st.level === lvl) st.level++; }
  if (kind === "parked") { if (st.parked.indexOf(k) < 0) st.parked.push(k); G.log.parked = true; }
  const dropped = kind === "parked" && G.d.auto && G.byHand; if (dropped) { Object.keys(S.auto || {}).forEach(sg => { S.auto[sg] = (S.auto[sg] || []).filter(a => a.id !== G.id); }); G.log.parked = false; G.log.dropped = true; }
  save(); drawLane(0);
  const o = document.createElement("div"); o.className = "overlay";
  let t1 = kind === "cleared" ? "CLEARED" : kind === "parked" ? "PARKED" : "CAPPED";
  let t2 = kind === "cleared" ? need45() + " at " + G.lv.name + ". Next time it's " + (lvl < 4 ? VG.LEVELS[lvl].name + ": " + VG.LEVELS[lvl].say.toLowerCase() + "." : "the same bar. Hold it.") : kind === "parked" ? (dropped ? "Dropped. If that wasn't your line, it won't come back." : "It didn't go today. It comes back first tomorrow.") : "That's the rep cap for today.";
  if (ex === "hold") { t1 = kind === "cleared" ? "HELD" : "NEXT"; t2 = kind === "cleared" ? "" : "That one didn't settle. Moving on."; }
  if (kind === "ladder") { const b = G.lad.best; t1 = b != null ? VG.noteName(b) : "NOT TODAY"; t2 = b != null ? "Top of the clean ones today." + (S.range && S.range.best === b ? " That's your best on record." : "") : "No clean pattern. Leave the top alone today."; }
  o.innerHTML = '<div class="o1" style="color:' + (kind === "cleared" || (kind === "ladder" && G.lad.best != null) ? "var(--good)" : "var(--ink)") + '">' + t1 + '</div><div class="o2">' + esc(t2) + "</div>";
  document.body.appendChild(o);
  setTimeout(() => { o.remove(); wake(false); G = null; fn && fn(kind); }, FAST ? 300 : ex === "hold" ? 1100 : 2200);
}
function need45() { const n = (G && G.d.clear) || { wins: 4, of: 5 }; return n.wins + " of " + n.of; }
function loop() {
  cancelAnimationFrame(raf);
  const step = () => {
    if (!G || G.state === "over") return;
    raf = requestAnimationFrame(step);
    const now = AC ? AC.currentTime : 0;
    if (G.state === "rep" && G.rep) {
      const rep = G.rep, tr = now - rep.t0;
      if (tr >= rep.callLen + rep.len + 0.3) { finishRep(); if (!G || G.state === "over") return; }
      else if (tr >= rep.callLen) {
        if (rep.phase !== "resp") { rep.phase = "resp"; setPhase("resp", "YOUR TURN"); }
        if (!rep.sing && rep.notes.length && tr - rep.callLen >= rep.notes[0].t0 - 0.12) { rep.sing = true; setPhase("resp", "SING"); }
        hear(rep, now);
      }
      else if (tr >= 0 && rep.phase !== "call") { rep.phase = "call"; setPhase("call", "LISTEN"); }
    } else if (G.state === "ab") {
      const p = $("#phase"), w = now < G.ab.mid ? "YOU" : "THE ORIGINAL"; if (p && p.textContent !== w) setPhase("call", w);
      if (now >= G.ab.end) { killSrc(); setPhase(G.ab.was[0].replace("phase ", ""), G.ab.was[1]); beginGap(0.2); }
    } else if (G.state === "gap" && !G.paused) {
      const left = G.gapEnd - performance.now(), bar = $("#gapbar");
      if (bar && left < 1e8) bar.style.width = Math.max(0, Math.min(100, 100 * (1 - left / (G.gapLen * 1000)))) + "%";
      if (left < 1e8 && left <= 3 * CNT * 1000 && left > 0) { const nn = Math.max(1, Math.ceil(left / 1000 / CNT)); if (G.shown !== nn) { G.shown = nn; setPhase("count", String(nn)); } }
      if (left <= 0) nextRep();
    }
    drawLane(now);
  };
  raf = requestAnimationFrame(step);
}
function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r); c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h); c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r); c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath(); }
/* ghost notes slide right to left past a fixed line while he sings; between reps the whole phrase shows with what he hit */
function drawLane(now) {
  const c = $("#lane"); if (!c || !G || !G.sl || !G.sl.notes) return;
  const k = window.devicePixelRatio || 1, W = Math.round(c.clientWidth * k), H = Math.round(c.clientHeight * k);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const x = c.getContext("2d"); x.clearRect(0, 0, W, H);
  const b = G.buf, notes = b ? b.notes : G.sl.notes, len = b ? b.len : (G.d.end - G.d.start) || 4;
  let lo = 1e9, hi = -1e9; notes.forEach(n => { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }); lo -= 3.5; hi += 3.5;
  const semi = H / (hi - lo), Y = m => H - (m - lo) * semi;
  const rep = G.rep, inRep = G.state === "rep" && !!rep, tr = inRep ? now - rep.t0 : 0, inResp = inRep && tr >= rep.callLen;
  const live = inRep && (inResp || !G.sl.callMono), tp = live ? (inResp ? tr - rep.callLen : tr) : 0;       // an exercise's call is the piano alone: show the whole thing while it plays
  const pps = live ? W / 4.2 : W / (len + 0.3), x0 = live ? W * 0.3 : 0.15 * pps, X = t => live ? x0 + (t - tp) * pps : x0 + t * pps;
  x.lineWidth = k; x.strokeStyle = "#242428"; x.fillStyle = "#77736a"; x.font = "600 " + (11 * k) + "px -apple-system, Helvetica, Arial"; x.textBaseline = "middle";
  const seen = {};
  notes.forEach(n => { if (seen[n.midi] || !n.graded || n.quick) return; seen[n.midi] = 1; const y = Math.round(Y(n.midi)) + 0.5; x.beginPath(); x.moveTo(0, y); x.lineTo(W, y); x.stroke(); x.fillText(n.name, 6 * k, y - 9 * k); });
  const res = (!live && G.last) ? G.last.notes : null, sc = G.lv.stayCents / 100 * semi, line = G.sl.line || [], rate = G.rate || 1;
  if (line.length) {                                           // the original singer's pitch, every slide and quick note
    x.strokeStyle = "rgba(255,207,51,0.42)"; x.lineWidth = 1.6 * k; x.lineJoin = "round"; x.beginPath(); let pen = false, pt = -9;
    for (let j = 0; j < line.length; j++) { const t = line[j][0] / rate, px = X(t); if (px < -10 || px > W + 10) { pen = false; continue; } const py = Y(line[j][1]); if (pen && t - pt < 0.07 / rate) x.lineTo(px, py); else x.moveTo(px, py); pen = true; pt = t; }
    x.stroke();
  }
  notes.forEach((n, i) => {
    const xa = X(n.t0), xb = X(n.t1); if (xb < -20 || xa > W + 20) return;
    const y = Y(n.target), hgt = (n.graded && !n.quick) ? Math.max(7 * k, semi * 0.5) : Math.max(5 * k, semi * 0.36), r = res && res[i] && res[i].graded ? res[i] : null, w = Math.max(3 * k, xb - xa - 2 * k);
    if (n.graded) { x.fillStyle = "rgba(255,207,51,0.09)"; x.fillRect(xa, y - sc, w, 2 * sc); }
    x.fillStyle = r ? (r.ok ? "#49d680" : "#ff5d4d") : n.graded ? (inResp || !live ? "#ffcf33" : "rgba(255,207,51,0.6)") : "rgba(255,207,51,0.28)";
    (n.parts || [[n.t0, n.t1]]).forEach(pp => { const pa = X(pp[0]), pw = Math.max(3 * k, X(pp[1]) - pa - 2 * k); rr(x, pa, y - hgt / 2, pw, hgt, Math.min(hgt / 2, 5 * k)); x.fill(); });
    if (G.focus === i && !r) { x.strokeStyle = "#f4f1ea"; x.lineWidth = 1.5 * k; rr(x, xa - 2 * k, y - hgt / 2 - 2 * k, w + 4 * k, hgt + 4 * k, Math.min(hgt / 2 + 2 * k, 7 * k)); x.stroke(); }
    if (r && !r.ok) { x.fillStyle = "#ff5d4d"; x.fillText(r.why, Math.min(xa, W - 60 * k), y - hgt / 2 - 10 * k); }
  });
  const fr = inRep ? ((inResp && !G.blind) ? rep.L.frames : []) : (G.lastFrames || []);
  for (let j = 0; j < fr.length; j++) {
    const f = fr[j], nt = f.note >= 0 ? notes[f.note] : null, px = X(f.t); if (px < 0 || px > W) continue;
    let m = f.midi, on = false;
    if (nt) { const cc = VG.foldCents(f.midi, nt.target); m = nt.target + cc / 100; on = Math.abs(cc) <= G.lv.stayCents; } else { while (m > hi) m -= 12; while (m < lo) m += 12; }
    x.fillStyle = on ? "#f4f1ea" : "#ffa23a"; x.beginPath(); x.arc(px, Y(m), 2.3 * k, 0, 6.2832); x.fill();
  }
  if (live) { x.strokeStyle = inResp ? "#ffcf33" : "#77736a"; x.lineWidth = 2 * k; x.beginPath(); x.moveTo(x0, 0); x.lineTo(x0, H); x.stroke(); }
}

/* ---------- tune-up: the bridge between warming up and singing the song ---------- */
async function tuneNotes() {                                // the held notes of today's phrases, low to high, six at most
  const seen = {}, d = day();
  for (const id of buildPlan()) { try { const sl = await loadDrill(id); sl.notes.forEach(n => { if (n.graded && !n.quick) seen[n.midi] = (seen[n.midi] || 0) + n.dur; }); } catch (e) {} }
  let ms = Object.keys(seen).map(Number).sort((a, b) => a - b);
  if (d.throat === "scratchy" || d.noTop) ms = ms.filter(m => m < 66);
  while (ms.length > 6) { let k = 1, best = 1e9; for (let i = 1; i < ms.length - 1; i++) if (seen[ms[i]] < best) { best = seen[ms[i]]; k = i; } ms.splice(k, 1); }
  if (!ms.length) ms = [55, 57, 59, 62];
  return ms;
}
function viewTuneup() {
  stopAll();
  const d = day();
  render('<h1>Tune-up</h1><p class="coach">The notes from today\'s phrases, low to high. The piano gives one. You match it and hold it level for three seconds.</p><p class="sub" id="tsay">Three tries a note, then it moves on.</p><div class="spacer"></div><button class="btn" id="go">' + (d.tune && d.tune.i ? "RESUME" : "START") + '</button><button class="btn ghost" id="skip">Skip to the phrases</button>');
  $("#skip").onclick = () => { d.step = "gauntlet"; save(); ensureCtx(); viewGate(runGauntlet); };
  $("#go").onclick = async () => {
    const b = $("#go"); b.disabled = true; $("#tsay").textContent = "Reading today's notes.";
    try { await ensureAudio(); if (!d.tune || d.tune.i >= d.tune.notes.length) d.tune = { notes: await tuneNotes(), i: 0, held: 0 }; await pianoLoad(d.tune.notes); save(); runTune(); }
    catch (e) { b.disabled = false; const t = $("#tsay"); if (t) t.textContent = micError(e); }
  };
}
function runTune() {
  const t = day().tune;
  if (!t || t.i >= t.notes.length) return viewTuneDone();
  startDrill(exHold(t.notes[t.i]), "tune", kind => { if (kind === "cleared") t.held++; t.i++; save(); runTune(); });
}
function viewTuneDone() {
  stopAll();
  const d = day(), t = d.tune || { notes: [], held: 0 }, can = d.throat === "good" && !d.noTop && d.rangeTop === undefined;
  let h = "<h1>Tuned.</h1><p class=\"coach\">" + t.held + " of " + t.notes.length + " held." + (d.rangeTop != null ? " Range today topped at " + VG.noteName(d.rangeTop) + "." : "") + "</p>";
  h += '<div class="spacer"></div><button class="btn" id="go">START THE GAUNTLET</button>' + (can ? '<button class="btn ghost" id="range">Range step-ups first (optional, 2 min)</button>' : "");
  render(h);
  $("#go").onclick = () => { d.step = "gauntlet"; save(); ensureCtx(); viewGate(runGauntlet); };
  if (can) $("#range").onclick = viewRange;
}
function viewRange() {
  stopAll();
  const best = (S.range && S.range.best) || null, cap = Math.min(71, (best || 67) + 1);
  let h = '<h1>Range</h1><p class="coach">Five notes up and back down, on "mum" or "nay". Each clean one moves it up a half step. Two misses at one height and it stops.</p>';
  h += '<ul class="steps"><li><span class="t">Go lighter as you go up. Louder is not higher.</span></li><li><span class="t">Past F4, shade the vowel: "ah" toward "uh", "ee" toward "ih".</span></li><li><span class="t">If the top feels stuck, run the same pattern on a lip trill first.</span></li></ul>';
  h += '<p class="sub" style="margin-top:12px">' + (best ? "Best on record: " + VG.noteName(best) + ". " : "") + "Today it stops at " + VG.noteName(cap) + ", one half step past your best. No hero notes.</p>";
  h += '<div class="spacer"></div><button class="btn" id="go">START</button><button class="btn ghost" id="back">Back</button>';
  render(h);
  $("#back").onclick = viewTuneDone;
  $("#go").onclick = async () => {
    const b = $("#go"); b.disabled = true;
    try {
      await ensureAudio(); const top = Math.max(60, (best || 67) - 5), ms = []; for (let m = top - 7; m <= cap; m++) ms.push(m); await pianoLoad(ms);
      startDrill(exScale(top), "range", () => viewTuneDone()); G.lad = { top, max: cap, best: null, fails: 0 };
    } catch (e) { b.disabled = false; toast(micError(e), 5000); }
  };
}

/* ---------- today's take: the full song with the band, recorded for scoring ---------- */
function viewTake() {
  stopAll();
  const d = day(), song = HW.songs[HW.take];
  let h = "<h1>Today's take</h1><p class=\"coach\">" + esc(song.title) + ". One pass, start to finish. This is the one that gets scored.</p><p class=\"sub\">Hold the phone like a mic, about a hand away. The band plays out loud; sing over it.</p>";
  h += '<div class="big" id="clock">0:00</div><div class="meter"><i id="lvl"></i></div><p class="sub" id="tsay" style="margin-top:10px;min-height:22px"></p><div class="spacer"></div>';
  h += '<button class="btn" id="rec">START RECORDING</button><button class="btn ghost" id="skip">No take today</button>';
  render(h);
  $("#skip").onclick = () => { d.step = "cooldown"; save(); viewCooldown(); };
  if (Q.take) { const tb = document.createElement("button"); tb.className = "btn ghost"; tb.id = "testtake"; tb.textContent = "Use test take"; app.appendChild(tb); tb.onclick = async () => { ensureCtx(); const r = await fetch(Q.take); takeDone(await r.blob(), "take_test.wav", +Q.takeoff || 0); }; }
  $("#rec").onclick = async () => {
    const b = $("#rec");
    if (TK && TK.on) return stopTake();
    b.disabled = true;
    try {
      await ensureAudio();
      const f = await idbGet(fkey(HW.take, "band")); if (!f) throw new Error("The [band] file for " + song.title + " isn't loaded.");
      $("#tsay").textContent = "Loading the band.";
      let dec = await decode(f.buf.slice(0));
      const n = dec.length, mono = AC.createBuffer(1, n, dec.sampleRate), m = mono.getChannelData(0), L = dec.getChannelData(0), R = dec.numberOfChannels > 1 ? dec.getChannelData(1) : L;
      for (let i = 0; i < n; i++) m[i] = clip(0.6 * (L[i] + R[i]));
      dec = null;
      const stream = SIM ? AC.createMediaStreamDestination().stream : mic;
      if (!window.MediaRecorder) throw new Error("This browser can't record. Use Voice Memos for the take and send it like before.");
      const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find(t => MediaRecorder.isTypeSupported(t)) || "";
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks = [], lead = 0.4;
      const src = AC.createBufferSource(); src.buffer = mono; src.connect(out);
      TK = { audio: { pause: () => { try { src.stop(); } catch (e) {} } }, mr, on: true };
      mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onstop = () => { const tk = TK; if (!tk || tk.discard) return; const type = mr.mimeType || mime || "audio/mp4", ext = /mp4/.test(type) ? "m4a" : "webm"; takeDone(new Blob(chunks, { type }), "take_" + stamp() + "_" + HW.take + "_band-at-" + lead.toFixed(2) + "s." + ext, -(lead + lat())); };
      mr.start(1000);
      const t0 = AC.currentTime + lead; src.start(t0); src.onended = () => stopTake(); wake(true);
      b.disabled = false; b.textContent = "STOP"; $("#skip").style.display = "none"; $("#tsay").textContent = "Recording.";
      const det = new VG.Detector(AC.sampleRate), id = setInterval(() => {
        const c = $("#clock"), l = $("#lvl"); if (!c || !TK) return clearInterval(id);
        c.textContent = mmss(Math.floor(Math.max(0, AC.currentTime - t0))) + " / " + mmss(Math.floor(mono.duration));
        if (an) { an.getFloatTimeDomainData(anBuf); det.load(anBuf, anBuf.length - det.need); l.style.width = Math.min(100, Math.max(0, (20 * Math.log10(det.rms + 1e-6) + 60) * 1.8)) + "%"; }
      }, 200); timers.push(id);
    } catch (e) { b.disabled = false; toast(micError(e), 6000); TK = null; }
  };
}
function stopTake() { if (!TK || !TK.on) return; TK.on = false; try { TK.audio.pause(); } catch (e) {} try { TK.mr.stop(); } catch (e) {} wake(false); }
let lastTake = null;
function takeDone(blob, name, shift) {
  TK = null; lastTake = { blob, name, shift: shift || 0, song: HW.take };
  blob.arrayBuffer().then(buf => idbPut("lastTake", { name, type: blob.type, buf, shift: shift || 0, song: HW.take })).catch(() => {});
  const d = day(); d.take = name; save();
  timers.forEach(clearInterval); timers = [];
  const empty = blob.size < 20000;
  let h = (empty ? '<h1>Nothing recorded.</h1><p class="coach">The recording came back empty. Redo it, or use Voice Memos for today.</p>' : '<h1>Got it.</h1><p class="coach">Score it here for a rough map and tomorrow\'s phrases. Send it to Claude when you want the real numbers.</p>') + '<p class="sub">' + esc(name) + " · " + (blob.size / 1e6).toFixed(1) + " MB</p>";
  h += '<div class="spacer"></div><button class="btn" id="score"' + (empty ? " disabled" : "") + '>SCORE IT HERE</button><button class="btn ghost" id="share">Send take to Claude</button><button class="btn ghost" id="dl">Save to Files</button><button class="btn ghost" id="redo">Redo the take</button><button class="btn ghost" id="next">Cool down</button>';
  render(h);
  $("#score").onclick = viewTakeMap; $("#share").onclick = shareTake; $("#dl").onclick = downloadTake; $("#redo").onclick = viewTake;
  $("#next").onclick = () => { d.step = "cooldown"; save(); viewCooldown(); };
}
async function shareTake() {
  if (!lastTake) return;
  const f = new File([lastTake.blob], lastTake.name, { type: lastTake.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) { if (e && e.name !== "AbortError") downloadTake(); } }
  else downloadTake();
}
function downloadTake() { if (!lastTake) return; const a = document.createElement("a"); a.href = URL.createObjectURL(lastTake.blob); a.download = lastTake.name; document.body.appendChild(a); a.click(); a.remove(); }

/* ---------- the take, scored on the phone (rough): which parts of the song landed, and tomorrow's phrases picked from it ---------- */
const loadScript = src => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Couldn't load " + src)); document.head.appendChild(s); });
function autoDef(song, p) { return { id: "auto-" + song + "-" + Math.round(p[0]), def: { song, label: "From your take, " + mmss(Math.floor(p[0])), why: "You landed " + p[2] + " of " + p[3] + " notes here.", start: Math.max(0, +(p[0] - 1.5).toFixed(2)), end: +(p[1] + 0.5).toFixed(2), from: +(p[0] - 0.08).toFixed(2), to: +(p[1] + 0.08).toFixed(2), auto: true } }; }
function mergeAuto() { if (!HW) return; Object.keys(HW.drills).forEach(id => { if (HW.drills[id].auto) delete HW.drills[id]; }); Object.keys(S.auto || {}).forEach(song => { if (HW.songs[song]) (S.auto[song] || []).forEach(a => { HW.drills[a.id] = a.def; }); }); }
async function viewTakeMap() {
  stopAll();
  const tk = lastTake, d = day(); if (!tk) return viewTake();
  render('<h1>Scoring</h1><p class="coach" id="mst">Loading the listener.</p><div class="meter"><i id="mbar"></i></div><p class="sub" style="margin-top:12px">This runs on the phone. First time on a song takes longest.</p><div class="spacer"></div>');
  try {
    ensureCtx(); wake(true);
    if (!window.VGTake) await loadScript("takemap.js?v=5");
    const vf = await idbGet(fkey(tk.song, "voice")); if (!vf) throw new Error("The [voice] file for this song isn't loaded.");
    const bf = await idbGet(fkey(tk.song, "band")), ck = "notes:" + tk.song, c = await idbGet(ck), cached = c && c.size === vf.size && c.v === 2 ? c : null;
    const out = await window.VGTake.run({ ac: AC, takeBlob: tk.blob, shift: tk.shift || 0, voiceBuf: vf.buf, bandBuf: bf && bf.buf, cached, onProg: (s, p) => { const a = $("#mst"), b = $("#mbar"); if (a) a.textContent = s; if (b) b.style.width = Math.round(p * 100) + "%"; } });
    if (!cached) idbPut(ck, { size: vf.size, v: 2, notes: out.notes, benv: out.benv }).catch(() => {});
    const r = out.result; if (!r || r.notes < 8) throw new Error("Couldn't line the take up with the song. Send it to Claude instead.");
    const weak = window.VGTake.weakest(r, 2), k = dayKey();
    S.takes = (S.takes || []).filter(x => !(x.day === k && x.song === tk.song)).concat([{ day: k, song: tk.song, pct: r.pct, first: r.first, second: r.second, notes: r.notes }]).slice(-90);
    S.auto = S.auto || {}; S.auto[tk.song] = weak.map(p => autoDef(tk.song, p)); mergeAuto();
    d.map = { song: tk.song, pct: r.pct, first: r.first, second: r.second, notes: r.notes, skipped: r.skipped, phrases: r.phrases, from: r.from, to: r.to, weak }; save(); wake(false);
    showMap();
  } catch (e) {
    wake(false);
    render('<h1>No score.</h1><p class="coach">' + esc((e && e.message) || String(e)) + '</p><div class="spacer"></div><button class="btn" id="share">SEND TAKE</button><button class="btn ghost" id="next">Cool down</button>');
    $("#share").onclick = shareTake; $("#next").onclick = () => { d.step = "cooldown"; save(); viewCooldown(); };
  }
}
function showMap() {
  stopAll();
  const d = day(), m = d.map; if (!m) return viewDone();
  const prev = (S.takes || []).filter(x => x.song === m.song && x.day < dayKey()).pop();
  let h = "<h1>" + m.pct + '% of the notes</h1><p class="coach">' + (m.first != null && m.second != null ? "First half " + m.first + "%, second half " + m.second + "%. " : "") + (prev ? "Last time " + prev.pct + "%." : "") + '</p><p class="sub">A note counts when you got within 60 cents of it, on time. Scored on the phone through the band, so it is rough: right about five notes in six. The take you send is still the real score.</p>';
  h += '<canvas id="map" style="width:100%;height:56px;display:block;margin-top:14px"></canvas><div class="tlabels"><span>' + mmss(Math.floor(m.from)) + "</span><span>" + esc(HW.songs[m.song] ? HW.songs[m.song].title : "") + "</span><span>" + mmss(Math.floor(m.to)) + '</span></div><p class="sub" style="margin-top:8px">Left to right is the song. Green: most of the phrase landed. Amber: about half. Red: mostly missed. Grey: you didn\'t sing it, so it isn\'t counted' + (m.skipped ? " (" + m.skipped + " phrases)" : "") + '.</p>';
  if (m.weak && m.weak.length) h += "<h2>Weakest two you sang. First in tomorrow's gauntlet</h2><ul class=\"steps\">" + m.weak.map(p => '<li><span class="n"></span><span class="t">' + mmss(Math.floor(p[0])) + '</span><span class="d">' + p[2] + " of " + p[3] + " notes</span></li>").join("") + "</ul>";
  h += '<div class="spacer"></div><button class="btn" id="share">SEND TAKE TO CLAUDE</button><button class="btn ghost" id="next">Cool down</button>';
  render(h);
  const c = $("#map"), k = window.devicePixelRatio || 1, W = Math.round(c.clientWidth * k), H = Math.round(c.clientHeight * k); c.width = W; c.height = H;
  const x = c.getContext("2d"), span = Math.max(1, m.to - m.from); x.fillStyle = "#17171a"; x.fillRect(0, 0, W, H);
  m.phrases.forEach(p => { const s = p[3] ? p[2] / p[3] : 0, xa = (p[0] - m.from) / span * W, w = Math.max(2 * k, (p[1] - p[0]) / span * W - 2 * k); x.fillStyle = p[4] === 0 ? "#3a3a40" : s >= 0.75 ? "#49d680" : s >= 0.5 ? "#ffa23a" : "#ff5d4d"; rr(x, xa, 4 * k, w, H - 8 * k, Math.min(4 * k, w / 2)); x.fill(); });
  $("#share").onclick = shareTake; $("#next").onclick = () => { d.step = "cooldown"; save(); viewCooldown(); };
}

function viewCooldown() {
  stopAll();
  const d = day();
  render('<h1>Cool-down</h1><p class="coach">Two minutes. Easy hums, sliding from the top down. Nothing pushed.</p><div class="big" id="clock"></div><div class="spacer"></div><button class="btn" id="done">DONE</button>');
  countdown(FAST ? 1 : 120, s => { const c = $("#clock"); if (c) c.textContent = mmss(s); });
  $("#done").onclick = () => { d.step = "done"; d.done = true; save(); viewDone(); };
}

function report() {
  const d = day(), ids = Object.keys(d.drills || {});
  let s = "Vocal Gym " + dayKey() + ". Throat: " + (d.throat || "?") + (d.worse ? " (worse x" + d.worse + ")" : "") + ". Warm-up: " + (d.warm || "?") + ".\n";
  ids.forEach(id => { const x = d.drills[id], m = Object.keys(x.miss || {}).sort((a, b) => x.miss[b] - x.miss[a]).slice(0, 3).map(k => k + " x" + x.miss[k]).join(", "); s += id + " L" + (x.cleared || dstat(id).level) + ": " + x.reps + " reps, " + x.pass + " passed" + (x.slow ? ", " + x.slow + " slow" : "") + (x.cleared ? ", cleared" : x.parked ? ", parked" : "") + (m ? ". Misses: " + m : "") + "\n"; });
  if (d.map) s += "Take scored on the phone: " + d.map.pct + "% of " + d.map.notes + " notes (first half " + d.map.first + "%, second half " + d.map.second + "%).\n";
  if (d.tune) s += "Tune-up: " + d.tune.held + " of " + d.tune.notes.length + " held." + (d.rangeTop != null ? " Range top " + VG.noteName(d.rangeTop) + "." : "") + "\n";
  s += "Reps " + d.reps + ", top-note reps " + d.topReps + ". Output " + S.settings.output + ", delay " + Math.round(lat() * 1000) + " ms.";
  return s;
}
function viewDone() {
  stopAll();
  const d = day(), ids = Object.keys(d.drills || {}), cleared = ids.filter(i => d.drills[i].cleared).length, parked = ids.filter(i => d.drills[i].parked), c = caps();
  let h = "<h1>" + (d.rest ? "Rest day." : "Done.") + '</h1><p class="coach">' + (d.rest ? "No singing. Water, sleep, come back tomorrow." : esc(!ids.length ? "No phrases run today." : cleared + " of " + ids.length + " cleared" + (parked.length ? ". " + label(parked[0]) + " comes back first tomorrow." : cleared === ids.length ? ". Clean day." : "."))) + "</p>";
  if (!d.rest) {
    h += '<p class="sub">' + d.reps + " reps today" + (d.take ? " · take recorded" : " · no take") + "</p>";
    const all = (HW.gauntlet || []).concat(HW.more || []).filter((id, i, a) => HW.drills[id] && a.indexOf(id) === i);
    const full = d.reps >= c.reps || d.worse >= 2;
    h += "<h2>Keep going</h2>" + (full ? '<p class="sub">' + (d.worse >= 2 ? "Not today. The throat said stop." : "That's the rep cap for today. Done means done.") + "</p>" : "") + '<ul class="list">' + all.map(id => {
      const x = HW.drills[id], st = dstat(id), ok = hasSong(x.song), lock = full || !ok || (x.top && (d.noTop || d.throat === "scratchy" || d.topReps >= c.topReps));
      return '<li><span class="t"><b>' + esc(x.label) + "</b><span>" + esc(HW.songs[x.song].title) + " · " + VG.LEVELS[st.level - 1].name + (st.cleared.length ? " · cleared " + st.cleared.length + "x" : "") + (!ok ? " · files not loaded" : x.top && lock && !full ? " · top notes closed today" : "") + '</span></span><button data-id="' + id + '"' + (lock ? " disabled" : "") + ">Go</button></li>";
    }).join("") + "</ul>";
    if (all.some(id => !hasSong(HW.drills[id].song))) h += filesCard(Object.keys(HW.songs).filter(s => !hasSong(s)));
  }
  h += progressHtml();
  h += '<div class="spacer"></div><button class="btn ghost" id="rep">Copy today\'s report</button>' + (lastTake ? '<button class="btn ghost" id="share">Send the take again</button>' : "");
  render(h); bindFiles(); drawProgress();
  const list = $(".list");
  if (list) list.onclick = e => { const id = e.target.dataset && e.target.dataset.id; if (!id) return; ensureCtx(); viewGate(() => startDrill(id, "free", kind => viewRest({ secs: HW.drills[id].top ? 150 : 90, min: HW.drills[id].top ? 150 : 30, title: kind === "cleared" ? "Cleared." : kind === "capped" ? "Capped." : "Parked.", sub: "Water.", ask: (d.free = (d.free || 0) + 1) % 3 === 0, next: viewDone }))); };
  $("#rep").onclick = () => { const t = report(); (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Copied. Paste it in our chat.")).catch(() => { const s = document.createElement("div"); s.className = "sheet"; s.innerHTML = "<h1>Report</h1><textarea>" + esc(t) + '</textarea><button class="btn" id="x">CLOSE</button>'; document.body.appendChild(s); $("#x").onclick = () => s.remove(); }); };
  const sh = $("#share"); if (sh) sh.onclick = shareTake;
}

/* progress: two small charts, one measure each. Take score (notes landed, phone-scored) and the average miss on held notes in the drills. */
function progressData() {
  const takes = (S.takes || []).slice(-10).map(t => [t.day.slice(5), t.pct]), miss = [];
  Object.keys(S.days).sort().slice(-10).forEach(k => { let cs = 0, cn = 0; const dr = S.days[k].drills || {}; Object.keys(dr).forEach(id => { cs += dr[id].cs || 0; cn += dr[id].cn || 0; }); if (cn >= 5) miss.push([k.slice(5), Math.round(cs / cn)]); });
  return { takes, miss };
}
function progressHtml() {
  const p = progressData(); if (!p.takes.length && !p.miss.length) return "";
  let h = "<h2>Progress</h2>";
  if (p.takes.length) h += '<p class="sub" style="margin:0">Take score: notes landed, %' + '</p><canvas class="pchart" data-k="takes" style="width:100%;height:92px;display:block"></canvas>';
  if (p.miss.length) h += '<p class="sub" style="margin:10px 0 0">Average miss on held notes in the drills, cents. Lower is better' + '</p><canvas class="pchart" data-k="miss" style="width:100%;height:92px;display:block"></canvas>';
  if (S.range && S.range.best) h += '<p class="sub" style="margin-top:10px">Range step-ups, best clean top note: <b style="color:var(--ink)">' + VG.noteName(S.range.best) + "</b></p>";
  return h;
}
function drawProgress() {
  const p = progressData();
  document.querySelectorAll("canvas.pchart").forEach(c => {
    const rows = p[c.dataset.k], k = window.devicePixelRatio || 1, W = Math.round(c.clientWidth * k), H = Math.round(c.clientHeight * k); c.width = W; c.height = H;
    const x = c.getContext("2d"), max = Math.max.apply(null, rows.map(r => r[1]).concat([c.dataset.k === "takes" ? 100 : 60])), bw = Math.min(46 * k, (W - 8 * k) / rows.length - 6 * k), base = H - 18 * k, top = 16 * k;
    x.font = "600 " + (11 * k) + "px -apple-system, Helvetica, Arial"; x.textAlign = "center"; x.strokeStyle = "#2b2b30"; x.beginPath(); x.moveTo(0, base + 0.5); x.lineTo(W, base + 0.5); x.stroke();
    rows.forEach((r, i) => { const cx = 4 * k + (i + 0.5) * ((W - 8 * k) / rows.length), hgt = Math.max(2 * k, (base - top) * r[1] / max); x.fillStyle = i === rows.length - 1 ? "#ffcf33" : "#77736a"; rr(x, cx - bw / 2, base - hgt, bw, hgt, Math.min(4 * k, bw / 2)); x.fill(); x.fillStyle = "#f4f1ea"; x.fillText(String(r[1]), cx, base - hgt - 7 * k); x.fillStyle = "#9d998f"; x.fillText(r[0], cx, base + 10 * k); });
  });
}
function viewSettings() {
  const s = document.createElement("div"); s.className = "sheet";
  const songs = Object.keys(HW.songs);
  let h = '<header class="bar"><span class="brand">SETTINGS</span><button class="icon" id="close">Close</button></header>';
  h += '<h2>Sound comes out of</h2><div class="seg" id="outp">' + [["speaker", "Phone speaker"], ["headphones", "Wired headphones"]].map(t => '<button data-v="' + t[0] + '" class="' + (S.settings.output === t[0] ? "on" : "") + '">' + t[1] + "</button>").join("") + "</div>";
  h += '<h2>Each rep starts</h2><div class="seg" id="autop"><button data-v="1" class="' + (autoOn() ? "on" : "") + '">On its own, after 3-2-1</button><button data-v="0" class="' + (autoOn() ? "" : "on") + '">When I tap GO</button></div>';
  h += '<h2>Piano in the call</h2><div class="seg" id="pianop">' + [["off", "Off"], ["with", "With him"], ["only", "Instead of him"]].map(t => '<button data-v="' + t[0] + '" class="' + (pianoMode() === t[0] ? "on" : "") + '">' + t[1] + "</button>").join("") + "</div>";
  h += '<h2>Timing</h2><div class="kv"><span>Speaker delay (measured at check-in)</span><span>' + (S.settings.lat ? Math.round(S.settings.lat * 1000) + " ms" : "default 70 ms") + '</span></div><div class="kv"><span>If it calls you late when you weren\'t</span><span><button class="icon" id="om">-10</button> <b id="ov">' + (S.settings.offsetMs || 0) + ' ms</b> <button class="icon" id="op">+10</button></span></div>';
  h += '<h2>Warm-up link</h2><input type="url" id="wurl" value="' + esc(S.settings.warmupUrl) + '" placeholder="https://youtu.be/...">';
  h += filesCard(songs);
  h += '<h2>Synced words (optional)</h2><p class="sub">Load a .lrc file for a song and each phrase shows its own lines. Stays on this phone.</p>' + songs.map(id => '<label class="btn small ghost">' + esc(HW.songs[id].title) + (S.lrc[id] ? " · loaded" : "") + '<input type="file" accept=".lrc,.txt,text/plain" data-song="' + id + '" class="lrc vh"></label>').join("");
  h += '<h2>Trouble</h2><button class="btn small ghost" id="dbg">Copy debug info</button><button class="btn small ghost" id="rst">Restart today</button>';
  h += '<p class="sub" style="margin-top:18px">Plan dated ' + esc(HW.date || "?") + ". Audio, recordings, scores and words never leave this phone unless you send them. Piano: FluidR3 GM soundfont, CC BY 3.0.</p>";
  s.innerHTML = h; document.body.appendChild(s);
  $("#close", s).onclick = () => { const u = $("#wurl", s).value.trim(); S.settings.warmupUrl = /^https?:\/\//.test(u) ? u : ""; save(); s.remove(); viewHome(); };
  $("#outp", s).onclick = e => { const v = e.target.dataset.v; if (!v) return; S.settings.output = v; save(); Array.from($("#outp", s).children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
  $("#autop", s).onclick = e => { const v = e.target.dataset.v; if (v == null) return; S.settings.auto = v === "1"; save(); Array.from($("#autop", s).children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
  $("#pianop", s).onclick = e => { const v = e.target.dataset.v; if (!v) return; S.settings.piano = v; save(); Array.from($("#pianop", s).children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
  const off = dv => { S.settings.offsetMs = Math.max(-200, Math.min(200, (S.settings.offsetMs || 0) + dv)); save(); $("#ov", s).textContent = S.settings.offsetMs + " ms"; };
  $("#om", s).onclick = () => off(-10); $("#op", s).onclick = () => off(10);
  bindFiles();
  s.querySelectorAll(".lrc").forEach(inp => inp.onchange = async () => { const f = inp.files[0]; if (!f) return; const lines = []; (await f.text()).split(/\r?\n/).forEach(l => { const m = /^((?:\[\d+:\d+(?:[.:]\d+)?\])+)(.*)$/.exec(l); if (!m || !m[2].trim()) return; m[1].replace(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g, (_, a, b, c) => { lines.push([+a * 60 + +b + (c ? +("0." + c) : 0), m[2].trim()]); }); }); lines.sort((a, b) => a[0] - b[0]); if (!lines.length) return toast("No timed lines in that file."); S.lrc[inp.dataset.song] = lines; save(); toast(lines.length + " lines loaded."); });
  $("#dbg", s).onclick = () => { const t = JSON.stringify({ ua: navigator.userAgent, sr: AC && AC.sampleRate, ac: AC && AC.state, base: AC && AC.baseLatency, outLat: AC && AC.outputLatency, lat: S.settings.lat, off: S.settings.offsetMs, out: S.settings.output, mic: micLive(), mr: !!window.MediaRecorder, share: !!navigator.canShare, session: navigator.audioSession ? navigator.audioSession.type : null, files: FILES, hw: HW.date, day: day(), errs: errs.slice(-6) }); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Copied. Paste it in our chat.")).catch(() => toast(t, 9000)); };
  let armed = 0;
  $("#rst", s).onclick = () => { if (Date.now() - armed > 3000) { armed = Date.now(); return toast("Tap again to wipe today's progress."); } delete S.days[dayKey()]; save(); s.remove(); viewHome(); };
}

/* ---------- start ---------- */
document.addEventListener("visibilitychange", () => { if (document.hidden && G && G.state !== "over" && G.state !== "loading" && !G.paused) pauseDrill(true); });
window.__vg = { calibrate, ensureAudio, viewTakeMap, showMap, EX, viewRange, viewTuneup, get ring() { return ring; }, get S() { return S; }, get G() { return G; }, get HW() { return HW; }, get AC() { return AC; }, slices, report, lat, errs };
app.innerHTML = '<header class="bar"><span class="brand">VOCAL GYM</span></header><h1>Loading</h1>';
fetchHW().then(() => { mergeAuto(); return scanFiles(); }).then(async () => { try { const t = await idbGet("lastTake"); if (t && (t.name.indexOf(dayKey()) >= 0 || t.name.indexOf(stamp().slice(0, 10)) >= 0)) lastTake = { blob: new Blob([t.buf], { type: t.type }), name: t.name, shift: t.shift || 0, song: t.song || HW.take }; } catch (e) {} viewHome(); })
  .catch(e => { app.innerHTML = '<header class="bar"><span class="brand">VOCAL GYM</span></header><h1>No plan.</h1><p class="coach">' + esc(e.message) + "</p>"; });
})();
