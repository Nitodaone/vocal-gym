# Vocal Gym

A phone-first singing practice app. The original singer sings a phrase, the band comes back, and it's your turn: ghost notes to hit, a slow tuner, and a daily gauntlet of phrases that have to be cleared 4 times out of 5.

- Runs entirely in the browser. Practice audio is loaded from the phone and kept in the browser's own storage.
- Recordings, scores and words stay on the device unless the singer shares them.
- This repository holds only the app's code, its own sounds (a sampled piano and a synthesized speaking voice) and the day's plan. No audio from records, no lyrics, no melody data: the notes are read on the device from the singer's own files.

## Files

- `index.html`, `app.js`: the daily session (warm-up clock, check-in, gauntlet, take recorder, cool-down)
- `engine.js`: pitch detection, ghost notes, slow mode and grading; also runs under Node for testing
- `takemap.js`: scores a full take on the device and picks the weakest phrases (loaded only when asked for)
- `homework.json`: the day's plan (which phrases, in what order)
- `ear.html`, `ear.js`, `ear-core.js`: the ear trainer. It says a note's name, plays it on the piano, the singer sings it back and holds
  it until a click, calls it himself (flat, on it, sharp), and then it says the verdict with the exact cents; it stays on a note until
  it has been hit three times in a row (fewer tries on the top notes). Then short runs, judged on right note or wrong note. No timer.
  Leaps: it plays two notes, he sings both and holds the second; where he lands is judged like a hold. How often each kind of
  leap comes up can follow his own numbers from a stage set. Those arrive in the link (`ear.html#stage=...`), are kept in the
  browser's storage and wiped from the address bar; they are not in this repo.
  The first try at a note shows a live line of his pitch against the target; the tries after it are blind. On a miss it plays his own
  take back, then the same take moved onto the note. The take is held in memory for that one note and is never stored or sent.
  There is no fixed level for what counts as singing: the bar sits 12 dB over the room and follows his own voice, so a phone across
  the room still hears him (the levels of the last try are shown under Settings). A pitch map shows where he sits on each note,
  from the tries made without the line.
  Sessions are logged in the browser's own storage on the phone, rep by rep; nothing is sent anywhere.
  One sound at a time: piano, spoken words and cues all go through one audio clock and queue behind each other, and it only listens
  while it is silent itself. All notes are made on the device; `ear-core.js` (the judging) also runs under Node for testing
- `say/`: the ear trainer's spoken words (note names, verdicts) as one mp3 plus a map of where each phrase sits. Recorded clips rather
  than the phone's speech engine, which runs on its own clock and cannot be queued with the notes (the first build overlapped and
  dropped sounds on an iPhone)

## Credits

- Piano samples in `piano/`: FluidR3 GM soundfont (acoustic grand piano), converted by the
  [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts) project, used under
  [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/us/). Trimmed to C3 through C5;
  the app corrects each sample's pitch at playback.

- Spoken words in `say/`: synthesized once with the open [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) text-to-speech model
  (Apache License 2.0), run through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). No recording of a person.
- Pitch through a full band (take scoring): [SwiftF0](https://github.com/lars76/swift-f0) by Lars Nieradzik, MIT License.
  The model file is in `swiftf0/`.
- Model runtime in the browser: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.20.1, MIT License, in `ort/`.

## Older builds

`stable/` and `v3/` are frozen copies of earlier builds, kept as fallbacks.
