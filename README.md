# AURASENSAI

**Hear what matters. Ignore what doesn't.**

AURASENSAI turns a phone or laptop and an ordinary pair of earphones into a selective
listening aid. It splits the sound around you into a *voice* layer and a *surroundings*
layer, lets you turn the surroundings down, and still alerts you, on screen and by
vibration, when a sound you care about happens: a siren, a smoke alarm, a phone, a
doorbell.

Everything runs in the browser, on the device. No audio is uploaded or stored, there is
no account, and nothing needs to be installed.

Theme: **Accessibility**. Built for people who are hard of hearing, who struggle to
follow speech in noise, or who find loud places overwhelming.

## Try it in two minutes

No microphone is needed for the first three steps.

1. Open the app, leave **Demo: café** selected and press **Start listening**.
2. Switch between **Original** and **AURASENSAI** at the top of the "What you hear"
   card. The graph shows the voice (teal) staying while the surroundings (grey) drop.
3. Choose **Demo: street**. A car horn sounds about 4 seconds in and a siren passes from
   9 seconds. Each raises an alert banner, is logged under "Alert history", and is let
   through to your ears while it lasts. **Demo: home** does the same with a ringing
   phone (5 s) and a smoke alarm (10 s).
4. With earphones on, choose **My microphone** and try it on the room you are in. Try the
   three listening modes and the Surroundings slider. Play an alarm or ringtone from
   another device to trigger an alert.

Use earphones for step 4. Through loudspeakers the output feeds back into the microphone.

## What it does

| | |
|---|---|
| **Selective listening** | Voice and surroundings are separated 100 times a second and mixed back at the balance you choose. |
| **Three modes** | *Conversation* pushes the room far back. *Aware* keeps the world audible and dips it only while someone is speaking. *Calm* softens everything. |
| **Sounds that matter** | Ten alert types (siren, alarm, vehicle horn, doorbell, knock, phone, baby crying, shouting, dog, breaking glass), each switchable. An alert shows a banner, vibrates the phone and is written to a history. |
| **Let-through** | While an alert sound lasts, the surroundings are opened up again so the sound itself is heard, then closed. |
| **Voice clarity** | Adjustable boost of the frequency range that carries consonants. |
| **Hearing protection** | A limiter on the output, so a sudden loud sound is never passed on louder than the volume you set. |
| **Private by design** | Both neural networks run locally. The app keeps working with the network switched off once it has loaded. |

## How it works

```
microphone ─► voice engine ─┬─ voice ────────► gain ─┐
(or demo clip)              └─ surroundings ─► gain ─┴─► clarity EQ ─► limiter ─► earphones
        │                                       ▲
        └─► sound recogniser ─► alerts ─────────┘  (opens the surroundings during an alert)
```

- **Voice engine.** [RNNoise](https://github.com/xiph/rnnoise) (version 0.2, compiled to
  WebAssembly) runs inside an `AudioWorklet` on the audio thread. The worklet outputs the
  denoised voice and, time-aligned to the sample, everything that was removed. Because
  the two layers add up to the original, "Original" and "AURASENSAI" can be compared at
  matched level, and no sound is ever lost, only rebalanced.
- **Sound recogniser.** [YAMNet](https://www.kaggle.com/models/google/yamnet) (521
  AudioSet classes) runs through MediaPipe twice a second on the last second of raw input.
  Related classes are combined into alert groups; a group must be clearly the strongest
  and either very confident or present in two of the last three windows before the user
  is interrupted.
- **Delay.** The voice engine adds about 30 ms. The device's own audio path comes on top
  of that, and Bluetooth earphones add considerably more; wired earphones give the best
  result.

Source layout: `src/worklet/aura-processor.js` (voice engine), `src/engine.js` (audio
graph and modes), `src/detector.js` and `src/sounds.js` (alerts), `src/main.js` (interface).

## Measured results

`npm run evaluate` runs the voice engine on the three demo scenes and compares its output
with the clean talker, which is known because the scenes are mixed from separate stems.
SI-SDR is a standard measure of how close a signal is to a reference; higher is better.

| Scene | Before | After | Improvement |
|---|---|---|---|
| Café (competing talkers) | −1.5 dB | 1.9 dB | **+3.4 dB** |
| Street (traffic, horn, siren) | −4.2 dB | 3.8 dB | **+8.0 dB** |
| Home (fan, television, phone, alarm) | −3.5 dB | 7.2 dB | **+10.7 dB** |

Alerts on the demo scenes, checked in Chrome on a Windows laptop: horn, siren, phone and
smoke alarm are each raised within about two seconds of the sound starting, and the café
scene raises none.

## Limits, stated plainly

- **Competing voices are the hard case.** The voice engine removes noise well and other
  people's speech only partly, as the café figure shows. It does not yet follow one
  chosen speaker.
- **The demo clips are synthetic** (computer voices and generated sounds), so that they
  can be redistributed. The figures above describe those clips, not real-world recordings.
- **Alerts can be missed or raised in error**, particularly quiet or short sounds under
  loud noise. They are an aid, not a safety system.
- **Not a medical device.** No clinical validation has been done, and the app does not
  replace a hearing aid or a hearing test.
- **Testing so far** covers the demo scenes in desktop Chrome. Microphone use on phones,
  and battery use over long sessions, still need testing on real devices.

## Where it goes next

- Bring in the AURASENSAI research models behind this project: a fine-tuned Demucs
  denoiser (2nd place, IndoML 2026 Datathon, noise event removal) and a noise-event
  detection ensemble (5th place, same datathon). They are not in this build because the
  denoiser's upstream weights are licensed for non-commercial use only and both are too
  large to run in real time in a browser; they need retraining on permissively licensed
  data and distilling to a small streaming model.
- Live captions on the voice layer, on device.
- A personal hearing profile, set with a short in-app listening check.
- Following one chosen speaker in a group.
- A native app for lower delay, and integration with hearing devices.

## Run it

Requires Node.js 20 or newer.

```
npm install
npm run dev        # http://localhost:5173
```

```
npm run build      # static site in dist/
npm run preview    # serve the built site on http://localhost:4173
```

`dist/` is a plain static site with relative paths and can be hosted anywhere (GitHub
Pages, Netlify, Vercel, Cloudflare Pages). The microphone needs HTTPS or `localhost`.

Optional tools:

```
npm run evaluate     # the table above
npm run demo-audio   # rebuild the demo scenes (Windows, Python with numpy, scipy, soundfile)
```

## Third-party components

| Component | Licence |
|---|---|
| RNNoise (Xiph.Org, Mozilla), via `@jitsi/rnnoise-wasm` | BSD 3-Clause; wrapper Apache 2.0 |
| YAMNet (Google) | Apache 2.0 |
| MediaPipe Tasks Audio (Google) | Apache 2.0 |
| Vite (build tool only) | MIT |

All of these allow commercial use. The demo audio is generated by `tools/` from Windows
built-in voices and synthesised sounds.
