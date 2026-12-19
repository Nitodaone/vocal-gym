/* vocal-gym listening engine: pitch detection, ghost notes, slow mode, grading.
   No dependencies. Runs in the browser (window.VG) and in Node (module.exports) so it can be tested on real takes. */
(function (root) {
  "use strict";
  var NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  function hzToMidi(f) { return 69 + 12 * Math.log(f / 440) / Math.LN2; }
  function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function noteName(m) { var r = Math.round(m); return NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1); }
  /* distance in cents from a sung pitch to a target, ignoring which octave he is in */
  function foldCents(sungMidi, targetMidi) { var d = sungMidi - targetMidi; d = d - 12 * Math.round(d / 12); return d * 100; }
  function median(arr) { var a = Array.prototype.slice.call(arr).sort(function (p, q) { return p - q; }); var n = a.length; return n ? (n % 2 ? a[(n - 1) >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2])) : NaN; }

  /* ---------- pitch detection (YIN difference function on a decimated frame) ----------
     Belted notes often carry more energy in a harmonic than in the fundamental, and rasp adds sub-harmonics, so a plain
     "first dip" detector can read a fifth or an octave off. pick() takes the shortest period whose dip is nearly as deep
     as the deepest one; detectNear() looks around the note he is aiming at first. */
  function Detector(sr, opts) {
    opts = opts || {};
    this.sr = sr;
    this.D = Math.max(1, Math.round(sr / 16000));
    this.dsr = sr / this.D;
    this.N = opts.frame || 1024;
    this.need = this.N * this.D;                              // native samples per frame (about 64 ms)
    this.fmin = opts.fmin || 80; this.fmax = opts.fmax || 1000;
    this.minLag = Math.max(2, Math.floor(this.dsr / this.fmax));
    this.maxLag = Math.min(Math.floor(this.dsr / this.fmin), (this.N >> 1) - 1);
    this.x = new Float32Array(this.N);
    this.d = new Float32Array(this.maxLag + 2);
    this.minRms = opts.minRms || 0.003;
    this.margin = opts.margin || 0.06;
    this.dip = opts.dip || 0;                                // semitones: after the period is chosen, settle on the deepest point of that same dip (see pick). 0 = off
    this.rms = 0; this.lvl = -120;
    if (opts.lp) {                                            // optional low-pass before the pitch search: keeps drum bleed (hats, snare) out of it
      var w = Math.tan(Math.PI * opts.lp / this.dsr), q = Math.SQRT1_2, nn = 1 / (1 + w / q + w * w);
      this.lp = { b0: w * w * nn, b1: 2 * w * w * nn, b2: w * w * nn, a1: 2 * (w * w - 1) * nn, a2: (1 - w / q + w * w) * nn };
    }
  }
  /* fill the difference function for one frame; false when too quiet */
  Detector.prototype.load = function (frame, off) {
    var D = this.D, N = this.N, x = this.x, i, j, s, start = (off || 0), rms = 0, c = 0, c0 = (N >> 1) - 160, c1 = (N >> 1) + 160;
    for (i = 0; i < N; i++) { s = 0; for (j = 0; j < D; j++) s += frame[start + i * D + j]; s /= D; x[i] = s; rms += s * s; if (i >= c0 && i < c1) c += s * s; }
    this.rms = rms = Math.sqrt(rms / N);
    this.lvl = 10 * Math.log(c / 320 + 1e-12) / Math.LN10;    // level of the middle 20 ms, in dB
    if (this.lp) {
      var f = this.lp, pass, x1, x2, y1, y2, xi, yi;
      for (pass = 0; pass < 2; pass++) { x1 = x2 = y1 = y2 = 0; for (i = 0; i < N; i++) { xi = x[i]; yi = f.b0 * xi + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2; x2 = x1; x1 = xi; y2 = y1; y1 = yi; x[i] = yi; } }
    }
    if (rms < this.minRms) return false;
    var W = N - this.maxLag - 1, d = this.d, tau, sum = 0;
    d[0] = 1;
    for (tau = 1; tau <= this.maxLag + 1; tau++) {
      var acc = 0, diff;
      for (i = 0; i < W; i++) { diff = x[i] - x[i + tau]; acc += diff * diff; }
      sum += acc; d[tau] = sum > 0 ? acc * tau / sum : 1;
    }
    return true;
  };
  Detector.prototype._at = function (tau) {
    var d = this.d, a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c, sh = den ? 0.5 * (a - c) / den : 0;
    if (sh > 1 || sh < -1) sh = 0;
    var f = this.dsr / (tau + sh);
    return { f: f, midi: hzToMidi(f), clarity: 1 - b, rms: this.rms, lvl: this.lvl };
  };
  /* best period between two lags: the shortest dip that is within `margin` of the deepest */
  Detector.prototype.pick = function (lo, hi, worst) {
    var d = this.d, tau, dmin = 1, mins = [];
    lo = Math.max(this.minLag, lo || this.minLag); hi = Math.min(this.maxLag, hi || this.maxLag); worst = worst || 0.35;
    for (tau = lo; tau <= hi; tau++) if (d[tau] < d[tau - 1] && d[tau] <= d[tau + 1]) { mins.push(tau); if (d[tau] < dmin) dmin = d[tau]; }
    if (!mins.length || dmin > worst) return null;
    var lim = Math.min(worst, dmin + this.margin);
    for (var k = 0; k < mins.length; k++) if (d[mins[k]] <= lim) {
      /* "The shortest dip" is how an octave or a fifth below is told from the note itself. But in noise one dip breaks up into several little
         ones, and taking the first of those reads sharp (up to 15 cents when the voice is barely over the room). With dip set, the choice
         of period stands and the reading moves to the deepest of the little dips within that many semitones above it in lag. */
      var best = mins[k];
      if (this.dip) { var top = mins[k] * Math.pow(2, this.dip / 12); for (var q = k + 1; q < mins.length && mins[q] <= top; q++) if (d[mins[q]] < d[best]) best = mins[q]; }
      return this._at(best);
    }
    return null;
  };
  Detector.prototype.detect = function (frame, off, range) {
    if (!this.load(frame, off)) return null;
    if (range) return this.pick(Math.floor(this.dsr / midiToHz(range.max)), Math.ceil(this.dsr / midiToHz(range.min)), 0.5);
    return this.pick();
  };
  /* look within `span` semitones of a target note: the target's own octave first, then the ones next to it.
     Falls back to free detection when nothing convincing is near the target. */
  Detector.prototype.detectNear = function (frame, off, targetMidi, span) {
    if (!this.load(frame, off)) return null;
    span = span || 2.5;
    var free = this.pick(), best = null, order = [0, -1, 1], k, o, lo, hi, p;
    for (k = 0; k < 3; k++) {
      o = order[k];
      lo = Math.floor(this.dsr / midiToHz(targetMidi + 12 * o + span)); hi = Math.ceil(this.dsr / midiToHz(targetMidi + 12 * o - span));
      if (hi < this.minLag || lo > this.maxLag) continue;
      p = this.pick(lo, hi);
      if (p && (!best || p.clarity > best.clarity + 0.1)) best = p;
    }
    if (best && best.clarity >= 0.7 && (!free || best.clarity >= free.clarity - 0.12)) { best.near = true; return best; }
    return free;
  };

  /* offline pitch track of a mono buffer: one value every hop seconds.
     opts.rangeAt(t) may return {min, max} in MIDI to confine the search at that moment (layered or raspy spots). */
  function trackPitch(samples, sr, hop, opts) {
    hop = hop || 0.01; opts = opts || {};
    var det = new Detector(sr, opts), step = Math.round(hop * sr), n = Math.max(0, Math.floor((samples.length - det.need) / step) + 1);
    var t = new Float32Array(n), m = new Float32Array(n), cl = new Float32Array(n), lv = new Float32Array(n);
    for (var k = 0; k < n; k++) {
      t[k] = (k * step + det.need / 2) / sr;
      var p = det.detect(samples, k * step, opts.rangeAt ? opts.rangeAt(t[k]) : null);
      lv[k] = det.lvl;
      if (p) { m[k] = p.midi; cl[k] = p.clarity; } else { m[k] = NaN; cl[k] = 0; }
    }
    return { t: t, midi: m, clarity: cl, lvl: lv, hop: hop };
  }
  /* homework hints [{from, to, min, max}] -> rangeAt function */
  function hintRange(hints) {
    if (!hints || !hints.length) return null;
    return function (t) { for (var i = 0; i < hints.length; i++) if (t >= hints[i].from && t <= hints[i].to) return { min: hints[i].min != null ? hints[i].min : 40, max: hints[i].max != null ? hints[i].max : 84 }; return null; };
  }

  /* ---------- ghost notes: the notes to hit, read from the lead-vocal audio itself ---------- */
  function ghostNotes(track, opts) {
    opts = opts || {};
    var minDur = opts.minDur || 0.09, mainDur = opts.mainDur || 0.16, tol = opts.tol || 0.8, gapMax = opts.gapMax || 0.07, hop = track.hop, n = track.midi.length, i, j, k;
    var lv = [], gate = -200;
    if (track.lvl) { for (i = 0; i < n; i++) if (!isNaN(track.midi[i])) lv.push(track.lvl[i]); if (lv.length) { lv.sort(function (a, b) { return a - b; }); gate = lv[Math.floor(lv.length * 0.95)] - 30; } }
    var sm = new Float32Array(n);                             // 5-frame median: drops single-frame glitches
    for (i = 0; i < n; i++) {
      var w = [];
      for (j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) if (!isNaN(track.midi[j]) && track.clarity[j] >= (opts.minClarity || 0.6) && (!track.lvl || track.lvl[j] >= gate)) w.push(track.midi[j]);
      sm[i] = (w.length >= 2 && !isNaN(track.midi[i]) && (!track.lvl || track.lvl[i] >= gate)) ? median(w) : NaN;
    }
    var notes = [], cur = null;
    function close() { if (cur && cur.vals.length * hop >= minDur) notes.push({ t0: cur.t0, t1: cur.t1 + hop, midi: median(cur.vals), cl: median(cur.cl) }); cur = null; }
    for (i = 0; i < n; i++) {
      var v = sm[i], tt = track.t[i];
      if (isNaN(v)) { if (cur && (tt - cur.t1) > gapMax) close(); continue; }
      if (cur && Math.abs(v - median(cur.vals.slice(-12))) <= tol) { cur.vals.push(v); cur.cl.push(track.clarity[i]); cur.t1 = tt; }
      else { close(); cur = { t0: tt, t1: tt, vals: [v], cl: [track.clarity[i]] }; }
    }
    close();
    if (opts.from != null || opts.to != null) {               // keep the phrase only; the rest of the window is lead-in and tail
      var f0 = opts.from != null ? opts.from : -1e9, f1 = opts.to != null ? opts.to : 1e9, kept = [];
      for (i = 0; i < notes.length; i++) {
        if (notes[i].t0 < f0 - 0.03 || notes[i].t0 >= f1 - 0.1) continue;
        if (notes[i].t1 > f1) notes[i].t1 = f1;
        kept.push(notes[i]);
      }
      notes = kept;
    }
    var mains = notes.filter(function (o) { return o.t1 - o.t0 >= mainDur; });
    notes = notes.filter(function (o) {                       // a quick note is part of the line only if it is clean and sits next to a held note, in time and in pitch
      if (o.t1 - o.t0 >= mainDur) return true;
      if (o.cl < 0.8) return false;
      var best = 1e9;
      for (var q = 0; q < mains.length; q++) { var gp = Math.max(0, mains[q].t0 - o.t1, o.t0 - mains[q].t1); if (gp <= 0.5) best = Math.min(best, Math.abs(o.midi - mains[q].midi)); }
      return best <= 5;
    });
    for (i = 0; i < notes.length; i++) {                      // octave slips: far from the neighbours, and an octave shift fixes it
      var nb = [];
      for (k = Math.max(0, i - 2); k <= Math.min(notes.length - 1, i + 2); k++) if (k !== i) nb.push(notes[k].midi);
      if (nb.length) {
        var md = median(nb), dd = notes[i].midi - md;
        if (Math.abs(dd) > 7 && Math.abs(dd - 12 * Math.round(dd / 12)) < Math.abs(dd)) notes[i].midi -= 12 * Math.round(dd / 12);
      }
    }
    var out = [];
    for (i = 0; i < notes.length; i++) {                      // name by the nearest semitone; merge repeats split by a consonant
      var q = { t0: notes[i].t0, t1: notes[i].t1, midi: Math.round(notes[i].midi), raw: notes[i].midi };
      var last = out[out.length - 1];
      if (last && last.midi === q.midi && q.t0 - last.t1 < 0.06) { var wa = last.t1 - last.t0, wb = q.t1 - q.t0; last.raw = (last.raw * wa + q.raw * wb) / (wa + wb); last.t1 = q.t1; } else out.push(q);
    }
    for (i = 0; i < out.length; i++) {
      var o = out[i], vc = 0;
      for (j = 0; j < n; j++) if (track.t[j] >= o.t0 && track.t[j] < o.t1 && !isNaN(sm[j])) vc++;
      o.dur = o.t1 - o.t0; o.voiced = Math.min(o.dur, vc * hop);
      o.target = o.midi + Math.max(-0.2, Math.min(0.2, o.raw - o.midi));      // aim at what the record does, within 20 cents of the semitone
      o.graded = o.dur >= (opts.gradeMin || 0.09); o.quick = o.dur < 0.25; o.name = noteName(o.midi);
      var idx = [], a, b, on = 0;                             // how steadily the record itself holds this note (vibrato averaged out)
      for (j = 0; j < n; j++) if (track.t[j] >= o.t0 && track.t[j] < o.t1 && !isNaN(sm[j])) idx.push(j);
      for (a = 0; a < idx.length; a++) {
        var acc = 0, cnt = 0;
        for (b = 0; b < idx.length; b++) if (Math.abs(track.t[idx[b]] - track.t[idx[a]]) <= 0.1) { acc += sm[idx[b]]; cnt++; }
        if (Math.abs(acc / cnt - o.target) <= 0.25) on++;
      }
      o.steady = idx.length ? on / idx.length : 0;
      o.loose = o.steady < 0.7;                               // a bend or a scoop on the record: ask for the arrival, not the hold
      o.parts = null;                                         // several syllables on one pitch: draw them as separate bars
      if (o.dur >= 0.4 && track.lvl) {
        var lvv = [], fr = [], md, parts = [], ps = o.t0, d0 = -1;
        for (j = 0; j < n; j++) if (track.t[j] >= o.t0 && track.t[j] < o.t1) { fr.push(j); if (!isNaN(sm[j])) lvv.push(track.lvl[j]); }
        md = median(lvv);
        for (a = 0; a <= fr.length; a++) {
          var low = a < fr.length && track.lvl[fr[a]] < md - 9;
          if (low && d0 < 0) d0 = a;
          if (!low && d0 >= 0) {
            var ta = track.t[fr[d0]], tb = a < fr.length ? track.t[fr[a]] : o.t1;
            if (tb - ta >= 0.02 && ta - o.t0 >= 0.07 && o.t1 - tb >= 0.07) { if (ta - ps >= 0.05) parts.push([ps, ta]); ps = tb; }
            d0 = -1;
          }
        }
        if (parts.length) { if (o.t1 - ps >= 0.05) parts.push([ps, o.t1]); if (parts.length > 1) o.parts = parts; }
      }
    }
    return out;
  }

  /* the record's own pitch line through the phrase, for drawing behind the bars: [[t, midi], ...] */
  function pitchLine(track, notes) {
    var out = [], i, k;
    for (i = 0; i < track.t.length; i += 2) {
      if (isNaN(track.midi[i]) || track.clarity[i] < 0.75) continue;
      var t = track.t[i], m = track.midi[i], best = null, bd = 1e9;
      for (k = 0; k < notes.length; k++) { var d = Math.max(0, notes[k].t0 - t, t - notes[k].t1); if (d < bd) { bd = d; best = notes[k]; } }
      if (!best || bd > 0.12) continue;
      m -= 12 * Math.round((m - best.midi) / 12);
      if (Math.abs(m - best.midi) <= 2.5) out.push([t, m]);
    }
    return out;
  }

  /* everything a drill needs from the lead-vocal slice: the ghost notes inside the phrase window.
     drill: {start, end, from, to, focus, hints} in seconds of the song; voice: mono samples of [start, end]. */
  function prepareDrill(voice, sr, drill) {
    var rel = function (x) { return x - drill.start; };
    var hints = (drill.hints || []).map(function (h) { return { from: rel(h.from), to: rel(h.to), min: h.min, max: h.max, note: !!h.note }; });
    var tr = trackPitch(voice, sr, 0.01, { rangeAt: hintRange(hints) });
    var notes = ghostNotes(tr, { from: drill.from != null ? rel(drill.from) : null, to: drill.to != null ? rel(drill.to) : null, gradeMin: drill.gradeMin });
    var focus = null, i;
    hints.forEach(function (h) {                              // {note: true}: one sustained note fills this window
      if (!h.note) return;
      var vals = [], k;
      for (k = 0; k < tr.t.length; k++) if (tr.t[k] >= h.from && tr.t[k] <= h.to && !isNaN(tr.midi[k]) && tr.clarity[k] >= 0.5) vals.push(tr.midi[k]);
      if (vals.length < 5) return;
      var raw = median(vals), m = Math.round(raw);
      notes = notes.filter(function (o) { var c = (o.t0 + o.t1) / 2; return c < h.from || c > h.to; });
      notes.push({ t0: h.from, t1: h.to, dur: h.to - h.from, voiced: h.to - h.from, midi: m, raw: raw, target: m + Math.max(-0.2, Math.min(0.2, raw - m)), graded: true, quick: false, name: noteName(m), steady: 1, loose: false, pinned: true, parts: null });
      notes.sort(function (p, q) { return p.t0 - q.t0; });
    });
    for (i = 0; i < notes.length; i++) {                      // a neighbour must not run into a pinned note
      if (i + 1 < notes.length && notes[i].t1 > notes[i + 1].t0) { notes[i].t1 = notes[i + 1].t0; notes[i].dur = notes[i].t1 - notes[i].t0; notes[i].voiced = Math.min(notes[i].voiced, notes[i].dur); notes[i].quick = notes[i].dur < 0.25; if (notes[i].dur < 0.06) notes[i].graded = false; }
    }
    if (drill.focus != null) {
      var ft = rel(drill.focus), bd = 1e9;
      for (i = 0; i < notes.length; i++) if (notes[i].graded) { var dd = (ft >= notes[i].t0 - 0.1 && ft <= notes[i].t1 + 0.1) ? 0 : Math.abs((notes[i].t0 + notes[i].t1) / 2 - ft); if (dd < bd) { bd = dd; focus = i; } }
    }
    var own = hearSelf(voice, sr, notes);
    var fnote = focus != null ? notes[focus] : null;
    for (i = 0; i < notes.length; i++) if (notes[i].graded && !notes[i].pinned && own[i] && own[i].graded && !own[i].ok) notes[i].graded = false;
    notes = notes.filter(function (o) { return o.graded || !o.quick; });
    focus = fnote && fnote.graded ? notes.indexOf(fnote) : null;
    return { notes: notes, focus: focus, line: pitchLine(tr, notes) };
  }
  /* the record's own voice through the same listener and grader the singer gets */
  function hearSelf(voice, sr, notes) {
    var L = new Listener(sr, notes), step = Math.round(sr / 60), need = L.det.need, end;
    for (end = need; end <= voice.length; end += step) L.hear(voice, end - need, (end - need / 2) / sr);
    return gradeRep(notes, toGrid(L.frames, 0.02, 0, voice.length / sr), LEVELS[LEVELS.length - 1]).notes;
  }

  /* ---------- slow mode: stretch time without changing pitch (WSOLA) ---------- */
  function stretch(channels, sr, rate) {
    if (Math.abs(rate - 1) < 1e-3) return channels.map(function (c) { return c.slice(0); });
    var n = channels[0].length, N = Math.round(sr * 0.046) & ~1, Hs = N >> 1, Ha = Hs * rate, delta = Math.round(sr * 0.012), dec = 4;
    var outLen = Math.floor(n / rate) + N, nch = channels.length, out = [], norm = new Float32Array(outLen), ch, i;
    for (ch = 0; ch < nch; ch++) out.push(new Float32Array(outLen));
    var mono = new Float32Array(n);
    for (ch = 0; ch < nch; ch++) for (i = 0; i < n; i++) mono[i] += channels[ch][i] / nch;
    var win = new Float32Array(N); for (i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    var prev = 0, outPos = 0, frame = 0;
    while (true) {
      var nominal = Math.round(frame * Ha), pos = nominal;
      if (frame > 0) {
        var target = prev + Hs, bestC = -Infinity, bestP = nominal, lo = Math.max(0, nominal - delta), hi = Math.min(n - N - 1, nominal + delta);
        if (target + N < n && hi > lo) {
          for (var p = lo; p <= hi; p += 2) {
            var c = 0;
            for (i = 0; i < Hs; i += dec) c += mono[p + i] * mono[target + i];
            if (c > bestC) { bestC = c; bestP = p; }
          }
          pos = bestP;
        }
      }
      if (pos + N >= n || outPos + N >= outLen) break;
      for (ch = 0; ch < nch; ch++) { var src = channels[ch], dst = out[ch]; for (i = 0; i < N; i++) dst[outPos + i] += src[pos + i] * win[i]; }
      for (i = 0; i < N; i++) norm[outPos + i] += win[i];
      prev = pos; outPos += Hs; frame++;
    }
    var used = Math.min(outLen, Math.floor(n / rate));
    return out.map(function (dst) { var r = new Float32Array(used); for (var k = 0; k < used; k++) r[k] = norm[k] > 1e-3 ? dst[k] / norm[k] : 0; return r; });
  }
  /* the same notes on the slowed clock */
  function slowNotes(notes, rate) {
    return notes.map(function (o) { var c = {}; for (var k in o) c[k] = o[k]; c.t0 = o.t0 / rate; c.t1 = o.t1 / rate; c.dur = o.dur / rate; c.voiced = (o.voiced || o.dur) / rate; if (o.parts) c.parts = o.parts.map(function (p) { return [p[0] / rate, p[1] / rate]; }); return c; });
  }

  /* ---------- live listening: one reading per screen frame while he sings ---------- */
  var LIVE_LP = 1000;                                          // Hz; tested against drum bleed from the phone speaker
  function Listener(sr, notes, opts) {
    opts = opts || {};
    this.det = new Detector(sr, { fmin: opts.fmin || 95, fmax: opts.fmax || 1000, minRms: opts.minRms, lp: opts.lp === undefined ? LIVE_LP : opts.lp, frame: opts.frame });
    this.notes = notes || []; this.frames = []; this.minClarity = opts.minClarity || 0.55;
  }
  /* which note to listen for at phrase time t (-1 between phrases) */
  Listener.prototype.noteAt = function (t) {
    var ns = this.notes, pick = -1, i;
    for (i = 0; i < ns.length; i++) { if (t >= ns[i].t0 - 0.03) pick = i; else break; }
    if (pick >= 0 && t > ns[pick].t1 + 0.25) pick = (pick + 1 < ns.length && t >= ns[pick + 1].t0 - 0.35) ? pick + 1 : -1;
    if (pick < 0 && ns.length && t >= ns[0].t0 - 0.35 && t < ns[0].t0) pick = 0;
    return pick;
  };
  /* buf holds at least det.need samples from `off`; t is the phrase time of the middle of that frame */
  Listener.prototype.hear = function (buf, off, t) {
    var i = this.noteAt(t), p = i >= 0 ? this.det.detectNear(buf, off, this.notes[i].target) : this.det.detect(buf, off);
    if (!p || p.clarity < this.minClarity) return null;
    var r = { t: t, midi: p.midi, clarity: p.clarity, lvl: p.lvl, note: i };
    this.frames.push(r);
    return r;
  };
  /* live readings arrive at uneven times; put them on an even grid for grading */
  function toGrid(frames, hop, t0, t1) {
    hop = hop || 0.02; var out = [], j = 0, n = frames.length;
    if (!n) return out;
    for (var t = t0; t <= t1; t += hop) {
      while (j + 1 < n && Math.abs(frames[j + 1].t - t) <= Math.abs(frames[j].t - t)) j++;
      if (Math.abs(frames[j].t - t) <= hop * 1.5) out.push({ t: t, midi: frames[j].midi });
    }
    return out;
  }

  /* ---------- difficulty ladder ---------- */
  var LEVELS = [
    { name: "Level 1", say: "Get to every note", inCents: 60, stayCents: 50, stayNeed: 0.35, lateMax: 0.30, passShare: 0.6 },
    { name: "Level 2", say: "Get there and stay", inCents: 55, stayCents: 40, stayNeed: 0.50, lateMax: 0.25, passShare: 0.7 },
    { name: "Level 3", say: "In tune and on time", inCents: 50, stayCents: 30, stayNeed: 0.60, lateMax: 0.20, passShare: 0.75 },
    { name: "Level 4", say: "Record-ready", inCents: 45, stayCents: 25, stayNeed: 0.65, lateMax: 0.15, passShare: 0.85 }
  ];

  /* ---------- grading one rep ----------
     notes: ghost notes (seconds from the start of the window). sung: [{t, midi}] voiced readings on an even grid, same clock.
     A note clears when he arrives on time and then stays on it long enough. Vibrato is averaged out before judging
     (a 0.2 s running mean), so a note that wobbles evenly around the pitch counts as on it. */
  function gradeRep(notes, sung, opts) {
    opts = opts || {};
    var inC = opts.inCents || 50, stayC = opts.stayCents || 30, lateMax = opts.lateMax || 0.20, early = opts.early || 0.25, stayNeed = opts.stayNeed || 0.6, passShare = opts.passShare || 0.75, hop = opts.hop || 0.02;
    var res = [], cleared = 0, graded = 0, start = 0;
    for (var i = 0; i < notes.length; i++) {
      var nt = notes[i]; if (!nt.graded) { res.push({ i: i, graded: false }); continue; }
      graded++;
      var tgt = nt.target != null ? nt.target : nt.midi, T = [], C = [], k, j;
      while (start < sung.length && sung[start].t < nt.t0 - early - 0.15) start++;
      for (k = start; k < sung.length && sung[k].t <= nt.t1 + 0.35; k++) { T.push(sung[k].t); C.push(foldCents(sung[k].midi, tgt)); }
      var S = new Array(C.length);                              // running mean over +-0.1 s, same note only
      for (k = 0; k < C.length; k++) {
        var acc = 0, cnt = 0;
        for (j = k; j >= 0 && T[k] - T[j] <= 0.1; j--) if (Math.abs(C[j] - C[k]) < 120) { acc += C[j]; cnt++; }
        for (j = k + 1; j < C.length && T[j] - T[k] <= 0.1; j++) if (Math.abs(C[j] - C[k]) < 120) { acc += C[j]; cnt++; }
        S[k] = acc / cnt;
      }
      var arr = null, run = 0, heard = 0, sumN = 0, cntN = 0, needRun = nt.quick ? 2 : 3;
      for (k = 0; k < C.length; k++) {
        if (T[k] < nt.t0 - (nt.quick ? 0.12 : early)) continue;
        if (T[k] >= nt.t0 && T[k] <= nt.t1) heard++;
        if (T[k] >= nt.t0 - 0.05 && T[k] <= nt.t1 && Math.abs(C[k]) <= 250) { sumN += C[k]; cntN++; }
        if (arr === null && T[k] <= nt.t1 + (nt.quick ? 0.08 : 0.1)) { if (Math.abs(S[k]) <= inC) { run++; if (run >= needRun) arr = T[k - needRun + 1]; } else run = 0; }
      }
      var lag = arr === null ? null : arr - nt.t0, on = 0, sumOn = 0, cntOn = 0, base = Math.max(nt.quick ? 0.08 : 0.12, nt.voiced || nt.dur);
      if (arr !== null) {
        var h0 = Math.max(arr, nt.t0 - 0.10), h1 = h0 + nt.dur;
        var sc = nt.loose ? Math.max(stayC, 60) : nt.quick ? Math.max(stayC, 50) : stayC;
        for (k = 0; k < C.length; k++) { if (T[k] < h0) continue; if (T[k] > h1) break; if (Math.abs(S[k]) <= sc) { on += hop; sumOn += C[k]; cntOn++; } }
      }
      var share = Math.min(1, on / base), near = cntN ? sumN / cntN : null, avg = cntOn ? sumOn / cntOn : near;
      var need = (nt.dur < 0.3 || nt.loose || nt.quick) ? Math.min(stayNeed, 0.3) : stayNeed;
      var r = { i: i, graded: true, name: nt.name, lag: lag, share: share, cents: avg, near: near, arrived: arr !== null, late: lag !== null && lag > (nt.quick ? Math.min(lateMax, 0.15) : lateMax), heard: heard * hop / nt.dur };
      r.ok = r.arrived && !r.late && share >= need;
      if (r.ok) { r.why = "ok"; cleared++; }
      else if (r.heard < 0.2 && !r.arrived) r.why = "silent";
      else if (!r.arrived) r.why = (near !== null && near < -inC) ? "under" : (near !== null && near > inC) ? "over" : "missed";
      else if (r.late) r.why = "late";
      else r.why = (near !== null && near < -20) ? "flat" : (near !== null && near > 20) ? "sharp" : "fell off";
      res.push(r);
    }
    var share2 = graded ? cleared / graded : 0, pass = graded > 0 && share2 >= passShare - 1e-9, hg = 0, hc = 0;
    for (i = 0; i < res.length; i++) if (res[i].graded && !notes[i].quick) { hg++; if (res[i].ok) hc++; }
    if (pass && hg && hc / hg < passShare - 1e-9) pass = false;
    if (pass && opts.focus != null && res[opts.focus] && res[opts.focus].graded && !res[opts.focus].ok) pass = false;
    return { notes: res, cleared: cleared, graded: graded, share: share2, pass: pass, held: hg, heldCleared: hc };
  }

  /* the most common way he missed in a rep, and the first note it happened on */
  function worstMiss(g) {
    var count = {}, first = {}, worst = null, i, r;
    for (i = 0; i < g.notes.length; i++) { r = g.notes[i]; if (r.graded && !r.ok) { count[r.why] = (count[r.why] || 0) + 1; if (!first[r.why]) first[r.why] = r; } }
    for (var w in count) if (!worst || count[w] > count[worst]) worst = w;
    return worst ? { why: worst, note: first[worst], count: count[worst] } : null;
  }
  /* one-line verdict for a rep: blunt and specific */
  function verdict(g, focus) {
    if (!g.graded) return "Nothing to grade in that one.";
    if (g.cleared === g.graded) return "Clean. Every note was there.";
    var m = worstMiss(g);
    if (focus != null && g.notes[focus] && g.notes[focus].graded && !g.notes[focus].ok) m = { why: g.notes[focus].why, note: g.notes[focus] };
    var f = m.note, where = f ? " on " + f.name : "", off = f && f.near != null ? Math.round(Math.abs(f.near)) : null, msg = {
      silent: "I didn't hear you" + where + ". Sing it, don't think it.",
      under: "You never got up to " + (f ? f.name : "it") + (off ? ". You sat " + off + " cents under." : "."),
      over: "You overshot " + (f ? f.name : "it") + (off ? " by " + off + " cents." : "."),
      missed: "Wrong note" + where + ". Listen to the call again.",
      late: "Late" + where + (f && f.lag != null ? " by " + f.lag.toFixed(2) + " seconds." : ".") + " Start the note when he does.",
      flat: "You got there, then sagged flat" + where + ".",
      sharp: "You got there, then drifted sharp" + where + ".",
      "fell off": "You touched it and left" + where + ". Stay on it."
    }[m.why] || "Not there yet.";
    return (g.pass ? "Passed, but: " : "") + msg + " (" + g.cleared + " of " + g.graded + " notes)";
  }

  var api = { NAMES: NAMES, LEVELS: LEVELS, hzToMidi: hzToMidi, midiToHz: midiToHz, noteName: noteName, foldCents: foldCents, median: median,
    Detector: Detector, trackPitch: trackPitch, hintRange: hintRange, ghostNotes: ghostNotes, prepareDrill: prepareDrill,
    stretch: stretch, slowNotes: slowNotes, Listener: Listener, toGrid: toGrid, gradeRep: gradeRep, worstMiss: worstMiss, verdict: verdict };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.VG = api;
})(typeof window !== "undefined" ? window : this);
