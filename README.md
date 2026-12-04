# Vocal Gym

A phone-first singing practice app. The original singer sings a phrase, the band comes back, and it's your turn: ghost notes to hit, a slow tuner, and a daily gauntlet of phrases that have to be cleared 4 times out of 5.

- Runs entirely in the browser. Practice audio is loaded from the phone and kept in the browser's own storage.
- Recordings, scores and words stay on the device unless the singer shares them.
- This repository holds only the app's code and the day's plan. No audio, no lyrics, no melody data: the notes are read on the device from the singer's own files.

## Files

- `index.html`, `app.js`: the daily session (warm-up clock, check-in, gauntlet, take recorder, cool-down)
- `engine.js`: pitch detection, ghost notes, slow mode and grading; also runs under Node for testing
- `homework.json`: the day's plan (which phrases, in what order)
