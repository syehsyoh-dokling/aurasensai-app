# AURASENSAI

**Hear what matters. Ignore what doesn't.**

AURASENSAI turns a phone or laptop and an ordinary pair of earphones into a hearing
assistant and interpreter. It splits the sound around you into a *voice* layer and a
*surroundings* layer, lets you turn the surroundings down, and still alerts you, on
screen and by vibration, when a sound you care about happens: a siren, a smoke alarm, a
phone, a doorbell. It can also show what is being said as captions, translate it into
your language, and read the translation to you.

```
sound in ─► detect ─► remove background ─► focus on the voice ─► text ─► translate ─► speech
```

The web app runs entirely in the browser, on the device. No audio is uploaded or stored,
there is no account, and nothing needs to be installed.

Theme: **Accessibility**. Built for people who are hard of hearing, who struggle to
follow speech in noise, or who find loud places overwhelming.

| | |
|---|---|
| **Live demo** | https://syehsyoh-dokling.github.io/aurasensai-app/ (Chrome or Edge on a laptop; no microphone needed) |
| **Judges' walkthrough** | [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md): what to click, what you should see, and what has not been tested |
| **Android test build** | [APK, 31 MB](https://github.com/syehsyoh-dokling/aurasensai-app/releases/download/v0.3.0-test/aurasensai-debug.apk) |
| **Devices without a phone** | [docs/DEVICES.md](docs/DEVICES.md): the device server, its protocol and its measurements |

## Try it in two minutes

No microphone is needed for the first three steps.

1. Open the [live demo](https://syehsyoh-dokling.github.io/aurasensai-app/), leave **Demo: café** selected and press **Start listening**.
2. Switch between **Original** and **AURASENSAI** at the top of the "What you hear"
   card. The graph shows the voice (teal) staying while the surroundings (grey) drop.
3. Choose **Demo: street**. A car horn sounds about 4 seconds in and a siren passes from
   9 seconds. Each raises an alert banner, is logged under "Alert history", and is let
   through to your ears while it lasts. **Demo: home** does the same with a ringing
   phone (5 s) and a smoke alarm (10 s).
4. Switch **Captions & translation** on. The first time, it downloads the speech and
   translation models (about 200 MB for English to Indonesian; after that it works
   offline). Play a demo scene again: each sentence appears in the language you chose,
   with the original underneath. Tick **Read the translation aloud** to hear it.
5. With earphones on, choose **My microphone** and try it on the room you are in. Try the
   three listening modes and the Surroundings slider. Play an alarm or ringtone from
   another device to trigger an alert.

Use earphones for step 5. Through loudspeakers the output feeds back into the microphone.

## What it does

| | |
|---|---|
| **Selective listening** | Voice and surroundings are separated 100 times a second and mixed back at the balance you choose. |
| **Three modes** | *Conversation* pushes the room far back. *Aware* keeps the world audible and dips it only while someone is speaking. *Calm* softens everything. |
| **Sounds that matter** | Ten alert types (siren, alarm, vehicle horn, doorbell, knock, phone, baby crying, shouting, dog, breaking glass), each switchable. An alert shows a banner, vibrates the phone and is written to a history. |
| **Let-through** | While an alert sound lasts, the surroundings are opened up again so the sound itself is heard, then closed. |
| **Captions** | Each sentence is shown as text a moment after it is spoken. |
| **Translation** | Captions are translated between nine languages (English, Indonesian, Spanish, French, German, Chinese, Arabic, Hindi, Vietnamese). The device server offers 34 languages through a multilingual model, slower and less exact; see [docs/DEVICES.md](docs/DEVICES.md). |
| **Read aloud** | The translation can be spoken into your earphones; the live sound is turned down while it speaks. |
| **Voice clarity** | Adjustable boost of the frequency range that carries consonants. |
| **Hearing protection** | A limiter on the output, so a sudden loud sound is never passed on louder than the volume you set. |
| **Private by design** | Every model runs locally. The app keeps working with the network switched off once the models have been downloaded. |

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
- **Speech to text.** [Whisper](https://github.com/openai/whisper) (base, multilingual)
  runs through Transformers.js in a web worker. The voice engine's speech detector cuts
  the stream into sentences at pauses. Whisper is given the untouched sound for each
  sentence rather than the cleaned-up voice layer, because that proved more accurate (see
  below). The encoder runs on the graphics chip (WebGPU) where there is one.
- **Translation.** The browser's built-in translator is used where it exists and responds
  (Chrome on desktop); otherwise an [OPUS-MT](https://github.com/Helsinki-NLP/Opus-MT)
  model for the language pair is downloaded and run locally, going through English when
  neither language is English.
- **Text to speech.** The device's own voices, through the Web Speech API.
- **Delay.** The voice engine adds about 30 ms. The device's own audio path comes on top
  of that, and Bluetooth earphones add considerably more; wired earphones give the best
  result.

Source layout: `src/worklet/aura-processor.js` (voice engine), `src/engine.js` (audio
graph and modes), `src/detector.js` and `src/sounds.js` (alerts), `src/interpreter.js` and
`src/language-worker.js` (captions, translation, speech), `src/main.js` (interface).

## Why these engines

Each stage uses the cheapest engine that does the job: all of them are free, run on the
device, and are licensed for commercial use. Paid cloud services are more accurate and
faster on weak devices, at a running cost per minute or per character; the prices below
are from public comparisons dated late 2026 and should be checked before relying on them.

| Stage | In this app (free, on device) | Paid alternative, if quality must go up |
|---|---|---|
| Detect sounds | YAMNet | — |
| Remove background, focus on voice | RNNoise | Larger neural denoisers (need a server or a native app) |
| Speech to text | Whisper base | Hosted Whisper on Groq (about $0.02–0.04 per hour), ElevenLabs Scribe (about $0.20 per hour), Deepgram Nova-3 (about $0.26 per hour), OpenAI transcription (about $0.27–0.36 per hour) |
| Translation | Browser built-in translator, or OPUS-MT | A large language model or a cloud translation service |
| Text to speech | The device's own voices | Google Cloud standard voices (about $4 per million characters), OpenAI or Azure (about $15), ElevenLabs (about $40–80) |

A cloud engine cannot be called safely from a static page, because the page would have to
contain the secret key. Adding one means adding a small server in between.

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

Captions on the same scenes (English speech, translated to Indonesian with OPUS-MT, on a
laptop with an NVIDIA graphics chip):

| Scene | Recognised from the untouched sound | Recognised from the cleaned-up voice layer |
|---|---|---|
| Home | Correct | Correct |
| Street | Correct | One error ("green light" heard as "flight") |
| Café | Meaning kept, small wording differences ("were good" for "look good") | Wrong in a way that reverses the meaning ("the results weren't good") and loses the last sentence |

This is why recognition uses the untouched sound. A caption appeared 2 to 6 seconds after
the end of a sentence (recognition) plus 0.5 to 2 seconds (translation). Without a
graphics chip the same sentence took 13 seconds to recognise.

## Limits, stated plainly

- **Captions can be wrong, and a wrong caption can mislead.** The table above shows a
  meaning-reversing error. Do not rely on captions or translations for medical, legal or
  safety decisions.
- **Captions arrive after the sentence, not during it**, and need a device with a
  graphics chip to keep up. On phones and older laptops they will lag badly.
- **The first use needs a large download**: about 95 MB for speech, plus about 105 MB per
  translation direction when the browser has no translator of its own.
- **Read-aloud depends on the voices installed on the device.** If there is no voice for
  the language, the translation is shown but not spoken. Some browsers offer online
  voices; with those, the translated text (not the audio) is sent to the browser vendor.
- **The spoken language must be chosen by hand**; it is not detected automatically.
- **Not yet tested:** the browser's built-in translator, read-aloud, and any spoken
  language other than English. The test browser could not run the first two, and the demo
  clips are English.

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
- Faster captions: a streaming speech model, so text appears while the person is speaking.
- A personal hearing profile, set with a short in-app listening check.
- Following one chosen speaker in a group.
- Running the three install routes below on real hardware.

## Three ways to install

| Route | What the person wears | Where the AI runs |
|---|---|---|
| 1. Android app | Ordinary Bluetooth or wired earphones, paired to the phone | On the phone |
| 2. Wi-Fi device, no phone | A small body-worn unit (ESP32-S3) with earpieces | On the AURASENSAI device server |
| 3. Device with a SIM card | The same unit with an LTE modem | On the same server |

**[Download the Android test build (APK, 31 MB)](https://github.com/syehsyoh-dokling/aurasensai-app/releases/download/v0.3.0-test/aurasensai-debug.apk)**
— open the link on the phone. It is a development build that has not yet been run on a
phone.

The Android app is this web app in a native wrapper (`android/`). Routes 2 and 3 share one
server (`server/`) and one reference firmware (`firmware/`), and can be tried without any
hardware using the device simulator. Install steps, the device protocol, measured results
and what is still untested are in [docs/DEVICES.md](docs/DEVICES.md).

The device server does more than the web app, because it has a whole computer to work
with. So far these exist on the server only:

| | |
|---|---|
| **Who is speaking** | Each person is told apart by voice and labelled `H1`, `H2`, … on their captions. |
| **The wearer's own voice left out** | After an eight-second enrolment, the wearer's speech is recognised and not captioned or played back, so a two-way conversation shows only the other person. |
| **Noise and background labelled and dropped** | Passing noises (`N1`, `N2`, …) and steady background (`B1`, …) are logged under a conversation ID that does not repeat, and never sent to the wearer's ears. Alert sounds still raise an alert. |
| **Personal words** | The wearer lists up to 20 words, such as their name or a queue number, and is told when someone else says one. |
| **After-conversation note** | Who spoke, the alerts, and the lines with numbers, questions or the wearer's words. Optionally written by Claude instead; that path has not been run. |
| **34 languages** | Against nine in the web app; the extra ones are slower and less exact. |
| **Live test page** | `http://localhost:8787/live` sends this computer's microphone to the server as a device would. |

[docs/WALKTHROUGH.md](docs/WALKTHROUGH.md), Part 3, shows all of these in ten minutes.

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
npm run server       # device server for routes 2 and 3 (see docs/DEVICES.md)
node tools/device-sim.mjs --file public/demo/street.wav   # a simulated device that plays a demo scene into the server
npm run android      # build the web app and copy it into the Android project
npm run evaluate     # the table above
npm run demo-audio   # rebuild the demo scenes (Windows, Python with numpy, scipy, soundfile)
```

## Third-party components

| Component | Licence |
|---|---|
| RNNoise (Xiph.Org, Mozilla), via `@jitsi/rnnoise-wasm` | BSD 3-Clause; wrapper Apache 2.0 |
| YAMNet (Google) | Apache 2.0 |
| MediaPipe Tasks Audio (Google) | Apache 2.0 |
| Whisper (OpenAI), ONNX conversion by the ONNX community | MIT |
| OPUS-MT (Helsinki-NLP), ONNX conversion by Xenova | CC BY 4.0 (attribution required) |
| Transformers.js and ONNX Runtime Web | Apache 2.0, MIT |
| Vite (build tool only) | MIT |
| Capacitor (Android wrapper) | MIT |
| Device server: Audio Spectrogram Transformer (MIT CSAIL), ONNX conversion by Xenova | BSD 3-Clause |
| Device server: `ws` | MIT |
| Device server, optional written summary: Claude through `@anthropic-ai/sdk` | SDK is MIT; the service is paid |
| Device server, translation beyond the nine languages: M2M100 418M (Meta), ONNX conversion by Xenova | MIT |
| Device server, speaker labels: pyannote segmentation 3.0 and WeSpeaker ResNet34 (trained on VoxCeleb), ONNX conversions by onnx-community | MIT; CC BY 4.0 (attribution required) |
| Device server, optional voice: MMS-TTS (Meta), ONNX conversion by Xenova | **CC BY-NC 4.0 — non-commercial** |

Everything except the optional MMS-TTS voice allows commercial use; a product would use a
commercially licensed voice instead (see [docs/DEVICES.md](docs/DEVICES.md)). The speech and translation models are downloaded from
the Hugging Face Hub the first time they are needed, and cached by the browser. The demo audio is generated by `tools/` from Windows
built-in voices and synthesised sounds.
