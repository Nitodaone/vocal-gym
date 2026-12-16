# Vocal Gym

A phone-first singing practice app. The original singer sings a phrase, the band comes back, and it's your turn: ghost notes to hit, a slow tuner, and a daily gauntlet of phrases that have to be cleared 4 times out of 5.

- Runs entirely in the browser. Practice audio is loaded from the phone and kept in the browser's own storage.
- Recordings, scores and words stay on the device unless the singer shares them.
- This repository holds only the app's code and the day's plan. No audio, no lyrics, no melody data: the notes are read on the device from the singer's own files.

## Files

- `index.html`, `app.js`: the daily session (warm-up clock, check-in, gauntlet, take recorder, cool-down)
- `engine.js`: pitch detection, ghost notes, slow mode and grading; also runs under Node for testing
- `takemap.js`: scores a full take on the device and picks the weakest phrases (loaded only when asked for)
- `homework.json`: the day's plan (which phrases, in what order)
- `ear.html`, `ear.js`, `ear-core.js`: the ear trainer. It sings a note, the singer sings it back and holds it, and it says the verdict out loud
  (hit, flat, sharp); then short runs, judged on right note or wrong note. No timer, nothing to watch. All notes are made on the device;
  `ear-core.js` (the judging) also runs under Node for testing

## Credits

- Piano samples in `piano/`: FluidR3 GM soundfont (acoustic grand piano), converted by the
  [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts) project, used under
  [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/us/). Trimmed to C3 through C5;
  the app corrects each sample's pitch at playback.

- Pitch through a full band (take scoring): [SwiftF0](https://github.com/lars76/swift-f0) by Lars Nieradzik, MIT License.
  The model file is in `swiftf0/`.
- Model runtime in the browser: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.20.1, MIT License, in `ort/`.

## Older builds

`stable/` and `v3/` are frozen copies of earlier builds, kept as fallbacks.
