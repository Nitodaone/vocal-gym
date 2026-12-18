/* vocal-gym ear trainer: the judging. No dependencies, no audio. Runs in the browser (window.EAR) and in Node for testing.
   Two judges:
   - a HELD note is judged strictly: where the body of the note sits against the target, in cents, and whether it stays there;
   - a RUN is judged on right note or wrong note, in order. Measured on real stage vocals, nobody parks within 25 cents on run notes
     (pros 49-58 %, a coin flip is 50 %), so a cents verdict on a run note would be made up. */
(function (root) {
  "use strict";
  function median(a) { var b = Array.prototype.slice.call(a).sort(function (p, q) { return p - q; }), n = b.length; return n ? (n % 2 ? b[(n - 1) >> 1] : 0.5 * (b[n / 2 - 1] + b[n / 2])) : NaN; }

  /* time he was actually making a pitch, from frames [{t}] taken about every 16 ms: gaps over 80 ms do not count */
  function voicedSeconds(fr) { var s = 0, i; for (i = 1; i < fr.length; i++) { var d = fr[i].t - fr[i - 1].t; if (d <= 0.08) s += d; } return s; }

  /* fr: [{t: seconds since he started, c: cents from the target (not folded)}], need: seconds he is asked to hold, strict: the hit window in cents,
     min: the shortest sound that counts as a note at all (default one second; anything shorter is treated as not heard, never scolded).
     -> {v, cents, drift, land, in25, dur, oct, partial}
     v: hit | hairflat | flat | hairsharp | sharp | driftflat | driftsharp | shaky | wrong | octave | short | silent
     A note he cut off before three quarters of the hold is still judged on its pitch. Only when that pitch was a hit does the verdict
     become "short": he was on it and let go, so the one thing left to say is hold it. */
  /* the answer to "flat, on it, or sharp?" for a judged hold: by where the body of the note sat, against the hit window */
  function callTruth(cents, strict) { strict = strict || 15; return cents < -strict ? "flat" : cents > strict ? "sharp" : "on"; }
  function judgeHold(fr, need, strict, min) {
    strict = strict || 15; if (min == null) min = 1.0;
    if (!fr || !fr.length) return { v: "silent" };
    var dur = voicedSeconds(fr);
    if (dur < min) return { v: "silent", dur: dur };
    var all = fr.map(function (x) { return x.c; }), oct = Math.round(median(all) / 1200);
    var f = fr.map(function (x) { return { t: x.t, c: x.c - 1200 * oct }; });
    var body = f.filter(function (x) { return x.t >= 0.35; }).map(function (x) { return x.c; });
    if (body.length < 8) body = f.map(function (x) { return x.c; });
    var m = median(body), n3 = Math.max(1, Math.floor(body.length / 3)), first = median(body.slice(0, n3)), last = median(body.slice(body.length - n3)), drift = last - first;
    var mid = median(body.slice(n3, Math.max(n3 + 1, body.length - n3))), oneWay = mid >= Math.min(first, last) - 6 && mid <= Math.max(first, last) + 6;   // a drift goes one way; a wobble that happens to end off centre is shaky, not a drift
    var landing = f.filter(function (x) { return x.t < 0.25; }).map(function (x) { return x.c; }), land = landing.length ? median(landing) : m;
    var in25 = body.filter(function (c) { return Math.abs(c) <= 25; }).length / body.length;
    var out = { cents: m, drift: drift, land: land, in25: in25, dur: dur, oct: oct, scoop: land <= -35 && m - land >= 30, partial: dur < 0.75 * need };
    if (oct !== 0) { out.v = "octave"; return out; }
    if (Math.abs(m) > 70) { out.v = "wrong"; return out; }
    if (oneWay && Math.abs(first) <= strict && Math.abs(last) > strict && Math.abs(drift) >= 18) out.v = drift < 0 ? "driftflat" : "driftsharp";      // he had it, then left it
    else if (Math.abs(m) <= strict) out.v = in25 >= 0.6 ? "hit" : "shaky";
    else out.v = m < 0 ? (m >= -30 ? "hairflat" : "flat") : (m <= 30 ? "hairsharp" : "sharp");
    if (out.partial && out.v === "hit") out.v = "short";
    return out;
  }

  /* the notes he actually landed inside a run: stretches of at least minDur where the pitch stays within a 60-cent window.
     fr: [{t, m}] with m in MIDI (fractional). -> [{t0, t1, m}] */
  function plateaus(fr, minDur) {
    minDur = minDur || 0.045;
    var out = [], i = 0, n = fr.length;
    while (i < n) {
      var lo = fr[i].m, hi = fr[i].m, j = i;
      while (j + 1 < n && fr[j + 1].t - fr[j].t <= 0.08 && Math.max(hi, fr[j + 1].m) - Math.min(lo, fr[j + 1].m) <= 0.6) { j++; lo = Math.min(lo, fr[j].m); hi = Math.max(hi, fr[j].m); }
      if (fr[j].t - fr[i].t >= minDur && j > i) { out.push({ t0: fr[i].t, t1: fr[j].t, m: median(fr.slice(i, j + 1).map(function (x) { return x.m; })) }); i = j + 1; }
      else i++;
    }
    var merged = [];
    out.forEach(function (p) { var q = merged[merged.length - 1]; if (q && p.t0 - q.t1 <= 0.06 && Math.abs(p.m - q.m) <= 0.5) { q.m = (q.m * (q.t1 - q.t0) + p.m * (p.t1 - p.t0)) / ((q.t1 - q.t0) + (p.t1 - p.t0)); q.t1 = p.t1; } else merged.push({ t0: p.t0, t1: p.t1, m: p.m }); });
    return merged;
  }

  /* targets: [midi, ...] in order. A target is landed when a note he sang is within tol semitones of it; the notes he sang are lined up
     against the run in order (longest common run of matches), so an extra passing note costs nothing and a wrong one only costs itself.
     -> {v: clean | miss | octave | silent, miss: index of the first target he did not land (0-based), way: "flat" | "sharp" | null, hit: how many he landed, sung: [...]} */
  function lineUp(sung, targets, shift, tol) {
    var n = targets.length, m = sung.length, L = [], i, j, ok = function (a, b) { return Math.abs(sung[b].m + shift - targets[a]) <= tol; };
    for (i = 0; i <= n; i++) { L.push(new Array(m + 1)); for (j = 0; j <= m; j++) L[i][j] = 0; }
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) L[i][j] = ok(i, j) ? 1 + L[i + 1][j + 1] : Math.max(L[i + 1][j], L[i][j + 1]);
    var map = [], hit = 0; for (i = 0; i < n; i++) map.push(-1);
    i = 0; j = 0;
    while (i < n && j < m) { if (ok(i, j) && L[i][j] === 1 + L[i + 1][j + 1]) { map[i] = j; hit++; i++; j++; } else if (L[i][j + 1] >= L[i + 1][j]) j++; else i++; }
    return { map: map, hit: hit };
  }
  function judgeRun(fr, targets, tol) {
    tol = tol || 0.6;
    if (!fr || fr.length < 4) return { v: "silent", hit: 0, sung: [] };
    var sung = plateaus(fr), best = null;
    if (!sung.length) return { v: "silent", hit: 0, sung: [] };
    [0, -12, 12].forEach(function (shift) { var a = lineUp(sung, targets, shift, tol); if (!best || a.hit > best.hit) best = { shift: shift, hit: a.hit, map: a.map }; });
    var r = { hit: best.hit, miss: -1, way: null, sung: sung.map(function (x) { return Math.round(x.m * 100) / 100; }) }, k, q;
    for (k = 0; k < targets.length; k++) if (best.map[k] < 0) { r.miss = k; break; }
    if (r.miss >= 0) {                                        // which way was he off? whatever he sang between the notes he did land on either side
      var from = -1, to = sung.length, near = null;
      for (k = r.miss - 1; k >= 0; k--) if (best.map[k] >= 0) { from = best.map[k]; break; }
      for (k = r.miss + 1; k < targets.length; k++) if (best.map[k] >= 0) { to = best.map[k]; break; }
      for (q = from + 1; q < to; q++) { var d = sung[q].m + best.shift - targets[r.miss]; if (Math.abs(d) <= 2.5 && (near === null || Math.abs(d) < Math.abs(near))) near = d; }
      if (near === null && from >= 0) { var stay = sung[from].m + best.shift - targets[r.miss]; if (Math.abs(stay) <= 2.5 && Math.abs(stay) > tol) near = stay; }     // he never left the note before it
      r.way = near === null ? null : near < 0 ? "flat" : "sharp";
    }
    if (best.hit === targets.length) r.v = best.shift === 0 ? "clean" : "octave";
    else r.v = (best.shift !== 0 && best.hit >= Math.ceil(targets.length / 2)) ? "octave" : "miss";
    return r;
  }

  /* which note next: every note in range can come up, a note he has been missing comes up more, the last one never repeats.
     stats: {midi: {r: [1, 0, 1, ...]}} newest last. rnd: a 0-1 random function. */
  function pickNote(lo, hi, stats, last, rnd) {
    var pool = [], total = 0, m;
    for (m = lo; m <= hi; m++) {
      if (m === last && hi > lo) continue;
      var s = stats[m], r = s && s.r ? s.r.slice(-8) : [], w = r.length ? 1 + 3 * (1 - r.reduce(function (a, b) { return a + b; }, 0) / r.length) : 2;
      pool.push([m, w]); total += w;
    }
    var x = rnd() * total;
    for (var i = 0; i < pool.length; i++) { x -= pool[i][1]; if (x <= 0) return pool[i][0]; }
    return pool[pool.length - 1][0];
  }

  /* run shapes by level: scale fragments (semitones from the lowest note), and seconds per note. Level 0 is slow three-note steps;
     each level adds notes or speed. Major scale and major pentatonic first, minor pentatonic from level 4. */
  var RUNS = [
    { step: 0.50, shapes: [[0, 2, 4], [4, 2, 0], [0, 2, 0], [2, 0, 2]] },
    { step: 0.40, shapes: [[0, 2, 4, 2, 0], [4, 2, 0, 2, 4], [0, 2, 4, 7], [7, 4, 2, 0]] },
    { step: 0.32, shapes: [[7, 4, 2, 0, 2], [0, 2, 4, 7, 9], [9, 7, 4, 2, 0], [4, 7, 9, 7, 4]] },
    { step: 0.26, shapes: [[12, 9, 7, 4, 2, 0], [0, 2, 4, 7, 9, 12], [7, 9, 7, 4, 2, 0], [4, 2, 0, 2, 4, 7]] },
    { step: 0.22, shapes: [[12, 10, 7, 5, 3, 0], [7, 5, 3, 0, 3, 5], [10, 7, 5, 3, 5, 7], [0, 3, 5, 7, 10, 12]] },
    { step: 0.19, shapes: [[12, 9, 7, 4, 2, 0, 2, 4], [0, 2, 4, 7, 9, 7, 4, 2], [12, 10, 7, 5, 3, 0, 3, 5], [7, 9, 12, 9, 7, 4, 2, 0]] },
    { step: 0.16, shapes: [[12, 9, 7, 4, 2, 0, 2, 4, 7], [4, 7, 9, 12, 9, 7, 4, 2, 0], [12, 10, 7, 5, 3, 0, 3, 5, 7], [0, 2, 4, 7, 9, 12, 9, 7, 4]] }
  ];
  /* a run that fits his range: shape from the level, lowest note placed so the whole run stays inside lo..hi. key: the lowest note asked for (or null). */
  function makeRun(level, lo, hi, key, rnd) {
    var L = RUNS[Math.max(0, Math.min(RUNS.length - 1, level))], shape = L.shapes[Math.floor(rnd() * L.shapes.length) % L.shapes.length];
    var span = Math.max.apply(null, shape), top = hi - span, base = key != null ? Math.max(lo, Math.min(top, key)) : lo + Math.floor(rnd() * (Math.max(lo, top) - lo + 1));
    if (top < lo) base = lo;
    return { step: L.step, notes: shape.map(function (s) { return base + s; }), base: base };
  }

  /* ---------- leaps: it plays two notes, he sings both and holds the second ----------
     Where he lands is what is judged. Kinds of leap, by size and direction, and how often each comes up when nothing is known about him. */
  var LEAPS = [{ k: "d57", iv: [-5, -7], w: 3 }, { k: "d34", iv: [-3, -4], w: 2 }, { k: "d12", iv: [-2, -1], w: 1 }, { k: "u12", iv: [1, 2], w: 1 }, { k: "u34", iv: [3, 4], w: 2 }, { k: "u57", iv: [5, 7], w: 2 }];
  function leapClass(iv) { var a = Math.abs(iv); return (iv < 0 ? "d" : "u") + (a <= 2 ? "12" : a <= 4 ? "34" : "57"); }
  /* With his own numbers from a stage set ({base: % of cold starts in tune, c: {kind: [how many, % in tune, median cents]}}): the further a
     kind of leap sits below his cold-start rate, the more often it comes up. A kind seen fewer than 8 times keeps its usual weight. */
  function leapWeights(stage) {
    var w = {}; LEAPS.forEach(function (L) { w[L.k] = L.w; });
    if (stage && stage.c) LEAPS.forEach(function (L) { var x = stage.c[L.k]; if (x && x[0] >= 8) w[L.k] = Math.max(0.4, Math.min(5, 1 + ((stage.base || 50) - x[1]) / 10)); });
    return w;
  }
  /* one leap inside [lo, hi]: the kind by weight, then its size, then where it lands; never the same leap twice running. -> {from, to, k} */
  function pickLeap(lo, hi, w, last, rnd) {
    var kinds = [], total = 0;
    LEAPS.forEach(function (L) {
      var opts = [];
      L.iv.forEach(function (iv) { var tos = []; for (var to = lo; to <= hi; to++) { var from = to - iv; if (from >= lo && from <= hi && !(last && last.from === from && last.to === to)) tos.push(to); } if (tos.length) opts.push([iv, tos]); });
      if (opts.length) { var x = w && w[L.k] != null ? w[L.k] : L.w; kinds.push([L.k, opts, x]); total += x; }
    });
    if (!kinds.length) return null;
    var r = rnd() * total, K = kinds[kinds.length - 1];
    for (var i = 0; i < kinds.length; i++) { r -= kinds[i][2]; if (r <= 0) { K = kinds[i]; break; } }
    var o = K[1][Math.min(K[1].length - 1, Math.floor(rnd() * K[1].length))], to = o[1][Math.min(o[1].length - 1, Math.floor(rnd() * o[1].length))];
    return { from: to - o[0], to: to, k: K[0] };
  }
  /* Follows one sung leap, reading by reading. A reading is "on the second note" when it is nearer to it than to the first and within 3.5
     semitones of it; he has landed at the first of four such readings in a row. fr: the landing, timed from its start, in cents from the second
     note. all: everything he sang, in cents from the second note (what gets judged if he never lands). fromT: seconds spent on the first note. */
  function LeapTracker(from, to) { this.from = from; this.to = to; this.lim = Math.min(3.5, Math.abs(to - from) / 2); this.fr = []; this.all = []; this.run = []; this.t0 = null; this.fromT = 0; this.last = null; }
  LeapTracker.prototype.push = function (t, midi) {
    var dTo = Math.abs(midi - this.to), dFrom = Math.abs(midi - this.from), onTo = dTo <= this.lim && dTo < dFrom, c = 100 * (midi - this.to), i;
    this.all.push({ t: t, c: c });
    if (this.t0 == null) {
      if (onTo) {
        this.run.push({ t: t, c: c });
        if (this.run.length >= 4) { this.t0 = this.run[0].t; for (i = 0; i < this.run.length; i++) this.fr.push({ t: this.run[i].t - this.t0, c: this.run[i].c }); }
      } else { this.run = []; if (dFrom <= Math.max(1, this.lim)) this.fromT += this.last == null ? 0.016 : Math.min(0.05, t - this.last); }
    } else if (onTo) this.fr.push({ t: t - this.t0, c: c });
    this.last = t; return this.t0 != null;
  };

  var api = { LEAPS: LEAPS, leapClass: leapClass, leapWeights: leapWeights, pickLeap: pickLeap, LeapTracker: LeapTracker, median: median, voicedSeconds: voicedSeconds, judgeHold: judgeHold, callTruth: callTruth, plateaus: plateaus, lineUp: lineUp, judgeRun: judgeRun, pickNote: pickNote, makeRun: makeRun, RUNS: RUNS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.EAR = api;
})(typeof window !== "undefined" ? window : this);
