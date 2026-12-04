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
const label = id => (HW.drills[id] || {}).label || id;
function neededSongs() { const s = {}; (HW.gauntlet || []).forEach(id => { if (HW.drills[id]) s[HW.drills[id].song] = 1; }); if (HW.take) s[HW.take] = 1; return Object.keys(s); }
function buildPlan() {
  const d = day();
  if (d.plan && d.hw === HW.date) return d.plan;
  if (d.plan && (d.gi || 0) > 0) return d.plan;
  let g = (HW.gauntlet || []).filter(id => HW.drills[id]);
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
  AC.createMediaStreamSource(mic).connect(an);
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
async function loadDrill(id) {
  const d = HW.drills[id];
  if (!slices[id] || slices[id].key !== d.start + "-" + d.end) await loadSongSlices(d.song);
  const sl = slices[id];
  if (!sl || !sl.L.length) throw new Error("That phrase is outside the audio file. Reload the right files.");
  if (!sl.notes) { await tick(); const p = VG.prepareDrill(sl.V, sl.sr, d); sl.notes = p.notes; sl.focus = p.focus; sl.line = p.line || []; }
  if (!sl.notes.some(n => n.graded)) throw new Error("Couldn't read the notes in this phrase. Check that the [voice] file is the right one.");
  if (SIM && !sl.sim) { const r = await fetch(SIM.replace("{id}", id)); sl.sim = r.ok ? await decode(await r.arrayBuffer()) : null; }
  return sl;
}
/* call = band + the original singer (phrase only). response = drums only on the speaker (keeps the mic clean), full band in headphones. */
function buffers() {
  const sl = G.sl, d = G.d, rate = G.rate, key = rate + "|" + S.settings.output;
  if (G.bufKey === key) return G.buf;
  let L = sl.L, R = sl.R, V = sl.V, notes = sl.notes;
  if (rate !== 1) { if (!sl.slow) { sl.slow = VG.stretch([sl.L, sl.R, sl.V], sl.sr, rate); sl.slowNotes = VG.slowNotes(sl.notes, rate); } L = sl.slow[0]; R = sl.slow[1]; V = sl.slow[2]; notes = sl.slowNotes; }
  const n = L.length, sr = sl.sr, call = AC.createBuffer(1, n, sr), resp = AC.createBuffer(1, n, sr), c = call.getChannelData(0), r = resp.getChannelData(0);
  const f0 = ((d.from != null ? d.from - d.start : 0) - 0.12) / rate * sr, f1 = ((d.to != null ? d.to - d.start : d.end - d.start) + 0.10) / rate * sr, fin = 0.06 * sr, fout = 0.12 * sr;
  const hp = S.settings.output === "headphones", edge = Math.round(0.006 * sr);
  for (let i = 0; i < n; i++) {
    const g = i < f0 ? 0 : i < f0 + fin ? (i - f0) / fin : i < f1 ? 1 : i < f1 + fout ? 1 - (i - f1) / fout : 0;
    const e = i < edge ? i / edge : i > n - edge ? (n - i) / edge : 1, band = L[i] + R[i];
    c[i] = clip((0.5 * band + 0.8 * V[i] * g) * e);
    r[i] = clip((hp ? 0.6 * band : 0.65 * R[i]) * e);
  }
  G.bufKey = key; G.buf = { call, resp, notes, len: n / sr };
  return G.buf;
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
  const order = ["warmup", "checkin", "gauntlet", "take", "cooldown", "done"], at = order.indexOf(d.step);
  const song = plan.length ? HW.songs[HW.drills[plan[0]].song].title : "";
  const steps = [["Warm-up", (HW.warmupMinutes || 10) + " min"], ["Check-in", "10 sec"], ["Gauntlet", song + " · " + plan.length + (plan.length === 1 ? " phrase" : " phrases")], ["Today's take", "one full pass"], ["Cool-down", "2 min"]];
  const dt = new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  let h = '<h1>' + esc(dt) + '</h1><p class="coach">' + esc(coachLine()) + "</p>";
  if (missing.length) h += filesCard(need);
  h += '<h2>Today</h2><ul class="steps">' + steps.map((s, i) => '<li class="' + (i < at ? "done" : i === at ? "now" : "") + '"><span class="n">' + (i + 1) + '</span><span class="t">' + esc(s[0]) + '</span><span class="d">' + esc(s[1]) + "</span></li>").join("") + "</ul>";
  h += '<div class="spacer"></div>';
  if (d.step === "done") h += '<button class="btn" id="go">KEEP GOING</button>';
  else h += '<button class="btn" id="go"' + (missing.length ? " disabled" : "") + ">" + (at > 0 ? "RESUME" : "START") + "</button>";
  render(h);
  bindFiles();
  $("#go").onclick = () => { ensureCtx(); goStep(); };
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
    d.step = "gauntlet"; buildPlan(); save();
    b.disabled = false; b.textContent = "START THE GAUNTLET"; b.onclick = () => { ensureCtx(); runGauntlet(); };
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
  const d = HW.drills[id], st = dstat(id), dd = day();
  if (!dd.drills[id]) dd.drills[id] = { reps: 0, pass: 0, slow: 0, miss: {} };
  G = { id, d, mode, onEnd, level: st.level, lv: VG.LEVELS[st.level - 1], log: dd.drills[id], hist: [], rate: 1, state: "loading", paused: false, sinceBreak: 0, failRun: 0, slowPass: 0, needle: 0, needleNote: -1, heardAt: 0 };
  viewDrill(); wake(true);
  loadDrill(id).then(sl => {
    if (!G || G.id !== id) return;
    G.sl = sl; G.focus = sl.focus; G.state = "intro"; setPhase("call", "GET READY");
    const first = !S.seenHow; if (first) { S.seenHow = true; save(); $("#verdict").textContent = "He sings it, you listen. Then the band comes back and it's you. Every yellow bar is a note you owe, runs included. Keep the needle in the green."; }
    beginGap(FAST ? 0.1 : first ? 8 : 0.6); loop();
  }).catch(e => { if (!G || G.id !== id) return; setPhase("bad", "CAN'T LOAD"); $("#verdict").textContent = (e && e.message) || String(e); });
}
function viewDrill() {
  const d = G.d, dd = day(), plan = dd.plan || [], pos = plan.indexOf(G.id), c = caps();
  let h = '<div class="dsong">' + esc(HW.songs[d.song].title) + (G.mode === "gauntlet" && pos >= 0 ? " · " + (pos + 1) + " of " + plan.length : " · keep going") + "</div>";
  h += '<div class="dlabel">' + esc(d.label) + '</div><div class="dmeta"><span>' + esc(G.lv.name.toUpperCase() + " · " + G.lv.say) + '</span><span class="dots" id="dots"></span></div>';
  h += '<div class="phase call" id="phase">LOADING</div><canvas id="lane"></canvas>';
  h += '<div class="tuner"><div class="tzone" id="tzone"></div><div class="tneedle" id="needle"></div></div><div class="tlabels"><span>FLAT</span><b id="tnote"></b><span>SHARP</span></div>';
  h += '<div class="words" id="words"></div><div class="verdict" id="verdict">' + esc(d.why || "") + '</div><div class="gapbar"><i id="gapbar"></i></div>';
  h += '<div class="ctrls"><button id="bPause">Pause</button><button id="bSlow">Slow</button><button id="bWords">Words</button><button id="bPark">Park it</button></div>';
  h += '<div class="cap" id="cap"></div><button class="icon" id="bAuto" style="align-self:center;padding:10px"></button>';
  render(h);
  const z = $("#tzone"); z.style.left = (50 - G.lv.stayCents / 2) + "%"; z.style.width = G.lv.stayCents + "%";
  $("#words").textContent = wordsFor(G.id);
  $("#bPause").onclick = () => {
    if (G.wait && !G.paused) { ensureCtx(); G.wait = false; G.shown = null; G.gapLen = 2 * CNT; G.gapEnd = performance.now() + G.gapLen * 1000; const b = $("#bPause"); b.textContent = "Pause"; b.classList.remove("go"); return; }
    pauseDrill(!G.paused);
  };
  $("#bAuto").onclick = () => { S.settings.auto = !autoOn(); save(); autoLabel(); if (autoOn() && G.wait && !G.paused) $("#bPause").onclick(); };
  autoLabel();
  $("#bSlow").onclick = () => { G.manualSlow = true; setRate(G.rate === 1 ? SLOW : 1, true); };
  $("#bWords").onclick = () => { pauseDrill(true); sheetWords(G.id); };
  let armed = 0;
  $("#bPark").onclick = () => { if (Date.now() - armed < 3000) return endDrill("parked"); armed = Date.now(); $("#bPark").textContent = "Sure?"; setTimeout(() => { const b = $("#bPark"); if (b) b.textContent = "Park it"; }, 3000); };
  dots(); capLine();
}
function autoLabel() { const b = $("#bAuto"); if (b) b.textContent = autoOn() ? "Reps start on their own. Switch to tap" : "Reps start when you tap GO. Switch to auto"; }
function capLine() { const e = $("#cap"), d = day(), c = caps(); if (e) e.textContent = "Reps today " + d.reps + " of " + c.reps + (G && G.d.top ? " · top-note reps " + d.topReps + " of " + c.topReps : ""); }
function dots() { const e = $("#dots"); if (!e || !G) return; const h5 = G.hist.slice(-5); let s = ""; for (let i = 0; i < 5; i++) s += '<i class="' + (h5[i] == null ? "" : h5[i] ? "p" : "f") + '"></i>'; e.innerHTML = s; }
function setPhase(cls, txt) { const p = $("#phase"); if (p) { p.className = "phase " + cls; p.textContent = txt; } }
function wordsFor(id) {
  if (S.words[id]) return S.words[id];
  const d = HW.drills[id], l = S.lrc[d.song]; if (!l) return "";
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
function setRate(rate, manual) {
  if (!G || G.rate === rate) return;
  killSrc(); G.rep = null; G.rate = rate; G.state = "gap"; G.last = null; G.lastFrames = null;
  const b = $("#bSlow"); if (b) b.classList.toggle("on", rate !== 1);
  setPhase("call", rate === 1 ? "FULL SPEED" : "SLOWING IT DOWN");
  beginGap(1.2);
  if (rate !== 1 && !G.sl.slow) setTimeout(() => { if (G) try { G.bufKey = null; buffers(); } catch (e) {} }, 60);   // stretch while the banner shows
}
function nextRep() {
  if (!G || G.paused) return;
  ensureCtx();
  if (AC.state !== "running") { G.paused = true; setPhase("call", "TAP RESUME"); const b = $("#bPause"); if (b) { b.textContent = "Resume"; b.classList.add("on"); } return; }
  const b = buffers(), t0 = AC.currentTime + 0.2;
  G.srcs = [play(b.call, t0), play(b.resp, t0 + b.len)];
  if (SIM && G.sl.sim && an) G.srcs.push(play(G.sl.sim, t0 + b.len, LOOP || an));
  G.rep = { t0, len: b.len, notes: b.notes, L: new VG.Listener(AC.sampleRate, b.notes), phase: "" };
  G.state = "rep"; G.last = null; G.lastFrames = null; G.needleNote = -1; G.wait = false; G.shown = null;
  const pb = $("#bPause"); if (pb) { pb.textContent = "Pause"; pb.classList.remove("go"); }
  const v = $("#verdict"); if (v) v.textContent = ""; const gb = $("#gapbar"); if (gb) gb.style.width = "0";
}
function hear(rep, now) {
  if (!an) return;
  an.getFloatTimeDomainData(anBuf);
  const need = rep.L.det.need, tp = now - need / 2 / AC.sampleRate - (rep.t0 + rep.len) - lat();
  const r = rep.L.hear(anBuf, anBuf.length - need, tp), i = rep.L.noteAt(tp), nt = i >= 0 ? rep.notes[i] : null, nd = $("#needle"), tn = $("#tnote");
  if (!nd) return;
  if (r && nt) {
    const c = Math.max(-100, Math.min(100, VG.foldCents(r.midi, nt.target)));
    G.needle = (G.needleNote !== i || now - G.heardAt > 0.25) ? c : G.needle + (c - G.needle) * 0.14;     // a slow, broad needle
    G.needleNote = i; G.heardAt = now;
    nd.style.left = (50 + G.needle / 2) + "%"; nd.className = "tneedle live" + (Math.abs(G.needle) <= G.lv.stayCents ? " in" : "");
    const a = Math.round(Math.abs(G.needle)); tn.textContent = nt.name + (a <= 8 ? " · on it" : G.needle < 0 ? " · " + a + " flat" : " · " + a + " sharp");
  } else if (now - G.heardAt > 0.3) { nd.className = "tneedle"; tn.textContent = nt ? nt.name : ""; }
}
function finishRep() {
  const rep = G.rep; killSrc(); G.rep = null;
  const grid = VG.toGrid(rep.L.frames, 0.02, 0, rep.len + 0.3), g = VG.gradeRep(rep.notes, grid, Object.assign({ focus: G.focus }, G.lv));
  const d = day(), full = G.rate === 1;
  G.last = g; G.lastFrames = rep.L.frames; G.log.reps++; d.reps++; if (G.d.top) d.topReps++;
  if (full) { G.hist.push(g.pass); if (g.pass) G.log.pass++; G.failRun = g.pass ? 0 : G.failRun + 1; } else { G.log.slow++; G.slowPass = g.pass ? G.slowPass + 1 : 0; }
  g.notes.forEach(r => { if (r.graded && !r.ok) { const k = r.name + " " + r.why; G.log.miss[k] = (G.log.miss[k] || 0) + 1; } });
  save(); dots(); capLine();
  const nd = $("#needle"); if (nd) nd.className = "tneedle";
  setPhase(g.pass ? "good" : "bad", g.pass ? (full ? "YES" : "YES, SLOW") : "NO");
  let msg = VG.verdict(g, G.focus);
  const last5 = G.hist.slice(-5), wins = last5.filter(Boolean).length, c = caps();
  if (full && last5.length >= 4 && wins >= 4) return endDrill("cleared");
  if (G.log.reps >= PARK) return endDrill("parked");
  if (d.reps >= c.reps || (G.d.top && d.topReps >= c.topReps)) return endDrill("capped");
  let gap = g.pass ? 1.2 : 2.2;
  if (full && G.failRun >= 3 && !G.manualSlow) { G.failRun = 0; $("#verdict").textContent = msg; return setRateSoon(SLOW, msg); }
  if (!full && G.slowPass >= 2 && !G.manualSlow) { G.slowPass = 0; return setRateSoon(1, msg); }
  if (full) msg += "  " + wins + " of the last " + last5.length + ". Need 4 of 5.";
  G.sinceBreak++; if (G.sinceBreak >= 4) { G.sinceBreak = 0; gap = 13; msg += "  Breathe. Sip."; }
  const v = $("#verdict"); if (v) v.textContent = msg;
  beginGap(FAST ? 0.1 : gap);
}
function setRateSoon(rate, msg) { G.state = "gap"; G.wait = false; G.gapLen = 2.4; G.gapEnd = performance.now() + 1e9; const v = $("#verdict"); if (v) v.textContent = msg; setTimeout(() => { if (G && !G.paused) setRate(rate); }, FAST ? 200 : 2000); }
function endDrill(kind) {
  if (!G) return;
  killSrc(); cancelAnimationFrame(raf); G.state = "over";
  const st = dstat(G.id), k = dayKey(), fn = G.onEnd, lvl = G.level;
  if (kind === "cleared") { if (st.cleared.indexOf(k) < 0) st.cleared.push(k); G.log.cleared = lvl; if (st.level < 4 && st.level === lvl) st.level++; }
  if (kind === "parked") { if (st.parked.indexOf(k) < 0) st.parked.push(k); G.log.parked = true; }
  save(); drawLane(0);
  const o = document.createElement("div"); o.className = "overlay";
  const t1 = kind === "cleared" ? "CLEARED" : kind === "parked" ? "PARKED" : "CAPPED";
  const t2 = kind === "cleared" ? "4 of 5 at " + G.lv.name + ". Next time it's " + (lvl < 4 ? VG.LEVELS[lvl].name + ": " + VG.LEVELS[lvl].say.toLowerCase() + "." : "the same bar. Hold it.") : kind === "parked" ? "It didn't go today. It comes back first tomorrow." : "That's the rep cap for today.";
  o.innerHTML = '<div class="o1" style="color:' + (kind === "cleared" ? "var(--good)" : "var(--ink)") + '">' + t1 + '</div><div class="o2">' + esc(t2) + "</div>";
  document.body.appendChild(o);
  setTimeout(() => { o.remove(); wake(false); G = null; fn && fn(kind); }, FAST ? 300 : 2200);
}
function loop() {
  cancelAnimationFrame(raf);
  const step = () => {
    if (!G || G.state === "over") return;
    raf = requestAnimationFrame(step);
    const now = AC ? AC.currentTime : 0;
    if (G.state === "rep" && G.rep) {
      const rep = G.rep, tr = now - rep.t0;
      if (tr >= 2 * rep.len + 0.3) { finishRep(); if (!G || G.state === "over") return; }
      else if (tr >= rep.len) {
        if (rep.phase !== "resp") { rep.phase = "resp"; setPhase("resp", "YOUR TURN"); }
        if (!rep.sing && rep.notes.length && tr - rep.len >= rep.notes[0].t0 - 0.12) { rep.sing = true; setPhase("resp", "SING"); }
        hear(rep, now);
      }
      else if (tr >= 0 && rep.phase !== "call") { rep.phase = "call"; setPhase("call", "LISTEN"); }
    } else if ((G.state === "gap" || G.state === "intro") && !G.paused) {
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
  const b = G.buf, notes = b ? b.notes : G.sl.notes, len = b ? b.len : (G.d.end - G.d.start);
  let lo = 1e9, hi = -1e9; notes.forEach(n => { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }); lo -= 3.5; hi += 3.5;
  const semi = H / (hi - lo), Y = m => H - (m - lo) * semi;
  const rep = G.rep, live = G.state === "rep" && !!rep, tr = live ? now - rep.t0 : 0, inResp = live && tr >= rep.len, tp = live ? (inResp ? tr - rep.len : tr) : 0;
  const pps = live ? W / 4.2 : W / (len + 0.3), x0 = live ? W * 0.3 : 0.15 * pps, X = t => live ? x0 + (t - tp) * pps : x0 + t * pps;
  x.lineWidth = k; x.strokeStyle = "#242428"; x.fillStyle = "#77736a"; x.font = "600 " + (11 * k) + "px -apple-system, Helvetica, Arial"; x.textBaseline = "middle";
  const seen = {};
  notes.forEach(n => { if (seen[n.midi] || !n.graded) return; seen[n.midi] = 1; const y = Math.round(Y(n.midi)) + 0.5; x.beginPath(); x.moveTo(0, y); x.lineTo(W, y); x.stroke(); x.fillText(n.name, 6 * k, y - 9 * k); });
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
  const fr = live ? (inResp ? rep.L.frames : []) : (G.lastFrames || []);
  for (let j = 0; j < fr.length; j++) {
    const f = fr[j], nt = f.note >= 0 ? notes[f.note] : null, px = X(f.t); if (px < 0 || px > W) continue;
    let m = f.midi, on = false;
    if (nt) { const cc = VG.foldCents(f.midi, nt.target); m = nt.target + cc / 100; on = Math.abs(cc) <= G.lv.stayCents; } else { while (m > hi) m -= 12; while (m < lo) m += 12; }
    x.fillStyle = on ? "#f4f1ea" : "#ffa23a"; x.beginPath(); x.arc(px, Y(m), 2.3 * k, 0, 6.2832); x.fill();
  }
  if (live) { x.strokeStyle = inResp ? "#ffcf33" : "#77736a"; x.lineWidth = 2 * k; x.beginPath(); x.moveTo(x0, 0); x.lineTo(x0, H); x.stroke(); }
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
      mr.onstop = () => { const tk = TK; if (!tk || tk.discard) return; const type = mr.mimeType || mime || "audio/mp4", ext = /mp4/.test(type) ? "m4a" : "webm"; takeDone(new Blob(chunks, { type }), "take_" + stamp() + "_" + HW.take + "_band-at-" + lead.toFixed(2) + "s." + ext); };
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
function takeDone(blob, name) {
  TK = null; lastTake = { blob, name };
  blob.arrayBuffer().then(buf => idbPut("lastTake", { name, type: blob.type, buf })).catch(() => {});
  const d = day(); d.take = name; save();
  timers.forEach(clearInterval); timers = [];
  const empty = blob.size < 20000;
  let h = (empty ? '<h1>Nothing recorded.</h1><p class="coach">The recording came back empty. Redo it, or use Voice Memos for today.</p>' : '<h1>Got it.</h1><p class="coach">Send it to Claude in our chat. That\'s how tomorrow\'s gauntlet gets picked.</p>') + '<p class="sub">' + esc(name) + " · " + (blob.size / 1e6).toFixed(1) + " MB</p>";
  h += '<div class="spacer"></div><button class="btn" id="share">SEND TAKE</button><button class="btn ghost" id="dl">Save to Files</button><button class="btn ghost" id="redo">Redo the take</button><button class="btn ghost" id="next">Sent. Cool down</button>';
  render(h);
  $("#share").onclick = shareTake; $("#dl").onclick = downloadTake; $("#redo").onclick = viewTake;
  $("#next").onclick = () => { d.step = "cooldown"; save(); viewCooldown(); };
}
async function shareTake() {
  if (!lastTake) return;
  const f = new File([lastTake.blob], lastTake.name, { type: lastTake.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) { if (e && e.name !== "AbortError") downloadTake(); } }
  else downloadTake();
}
function downloadTake() { if (!lastTake) return; const a = document.createElement("a"); a.href = URL.createObjectURL(lastTake.blob); a.download = lastTake.name; document.body.appendChild(a); a.click(); a.remove(); }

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
  h += '<div class="spacer"></div><button class="btn ghost" id="rep">Copy today\'s report</button>' + (lastTake ? '<button class="btn ghost" id="share">Send the take again</button>' : "");
  render(h); bindFiles();
  const list = $(".list");
  if (list) list.onclick = e => { const id = e.target.dataset && e.target.dataset.id; if (!id) return; ensureCtx(); viewGate(() => startDrill(id, "free", kind => viewRest({ secs: HW.drills[id].top ? 150 : 90, min: HW.drills[id].top ? 150 : 30, title: kind === "cleared" ? "Cleared." : kind === "capped" ? "Capped." : "Parked.", sub: "Water.", ask: (d.free = (d.free || 0) + 1) % 3 === 0, next: viewDone }))); };
  $("#rep").onclick = () => { const t = report(); (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Copied. Paste it in our chat.")).catch(() => { const s = document.createElement("div"); s.className = "sheet"; s.innerHTML = "<h1>Report</h1><textarea>" + esc(t) + '</textarea><button class="btn" id="x">CLOSE</button>'; document.body.appendChild(s); $("#x").onclick = () => s.remove(); }); };
  const sh = $("#share"); if (sh) sh.onclick = shareTake;
}

function viewSettings() {
  const s = document.createElement("div"); s.className = "sheet";
  const songs = Object.keys(HW.songs);
  let h = '<header class="bar"><span class="brand">SETTINGS</span><button class="icon" id="close">Close</button></header>';
  h += '<h2>Sound comes out of</h2><div class="seg" id="outp">' + [["speaker", "Phone speaker"], ["headphones", "Wired headphones"]].map(t => '<button data-v="' + t[0] + '" class="' + (S.settings.output === t[0] ? "on" : "") + '">' + t[1] + "</button>").join("") + "</div>";
  h += '<h2>Each rep starts</h2><div class="seg" id="autop"><button data-v="1" class="' + (autoOn() ? "on" : "") + '">On its own, after 3-2-1</button><button data-v="0" class="' + (autoOn() ? "" : "on") + '">When I tap GO</button></div>';
  h += '<h2>Timing</h2><div class="kv"><span>Speaker delay (measured at check-in)</span><span>' + (S.settings.lat ? Math.round(S.settings.lat * 1000) + " ms" : "default 70 ms") + '</span></div><div class="kv"><span>If it calls you late when you weren\'t</span><span><button class="icon" id="om">-10</button> <b id="ov">' + (S.settings.offsetMs || 0) + ' ms</b> <button class="icon" id="op">+10</button></span></div>';
  h += '<h2>Warm-up link</h2><input type="url" id="wurl" value="' + esc(S.settings.warmupUrl) + '" placeholder="https://youtu.be/...">';
  h += filesCard(songs);
  h += '<h2>Synced words (optional)</h2><p class="sub">Load a .lrc file for a song and each phrase shows its own lines. Stays on this phone.</p>' + songs.map(id => '<label class="btn small ghost">' + esc(HW.songs[id].title) + (S.lrc[id] ? " · loaded" : "") + '<input type="file" accept=".lrc,.txt,text/plain" data-song="' + id + '" class="lrc vh"></label>').join("");
  h += '<h2>Trouble</h2><button class="btn small ghost" id="dbg">Copy debug info</button><button class="btn small ghost" id="rst">Restart today</button>';
  h += '<p class="sub" style="margin-top:18px">Plan dated ' + esc(HW.date || "?") + ". Audio, recordings, scores and words never leave this phone unless you send them.</p>";
  s.innerHTML = h; document.body.appendChild(s);
  $("#close", s).onclick = () => { const u = $("#wurl", s).value.trim(); S.settings.warmupUrl = /^https?:\/\//.test(u) ? u : ""; save(); s.remove(); viewHome(); };
  $("#outp", s).onclick = e => { const v = e.target.dataset.v; if (!v) return; S.settings.output = v; save(); Array.from($("#outp", s).children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
  $("#autop", s).onclick = e => { const v = e.target.dataset.v; if (v == null) return; S.settings.auto = v === "1"; save(); Array.from($("#autop", s).children).forEach(b => b.classList.toggle("on", b.dataset.v === v)); };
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
window.__vg = { calibrate, ensureAudio, get S() { return S; }, get G() { return G; }, get HW() { return HW; }, get AC() { return AC; }, slices, report, lat, errs };
app.innerHTML = '<header class="bar"><span class="brand">VOCAL GYM</span></header><h1>Loading</h1>';
fetchHW().then(scanFiles).then(async () => { try { const t = await idbGet("lastTake"); if (t && (t.name.indexOf(dayKey()) >= 0 || t.name.indexOf(stamp().slice(0, 10)) >= 0)) lastTake = { blob: new Blob([t.buf], { type: t.type }), name: t.name }; } catch (e) {} viewHome(); })
  .catch(e => { app.innerHTML = '<header class="bar"><span class="brand">VOCAL GYM</span></header><h1>No plan.</h1><p class="coach">' + esc(e.message) + "</p>"; });
})();
