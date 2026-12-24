# Three ways to put AURASENSAI on a device

| Route | What the person wears | Where the AI runs | Network needed | State today |
|---|---|---|---|---|
| **1. Phone + ordinary earphones** | Any Bluetooth or wired earphones | In the Android app, on the phone | Only for the first model download | APK builds; not yet run on a phone |
| **2. Wi-Fi device, no phone** | A small body-worn unit with earpieces | On the AURASENSAI device server | Wi-Fi | Server tested with a simulated device; firmware is an untested reference |
| **3. Device with a SIM card** | The same unit with an LTE modem | On the AURASENSAI device server | Mobile data | Same server and firmware as route 2; not tested on a mobile network |

## One rule that shapes all three

Live sound has to be processed where the ear is. A hearing aid passes sound through in a
few milliseconds; when the delay grows past a few tens of milliseconds the wearer hears
their own voice and the room as an echo. A round trip to a server takes far longer than
that, on Wi-Fi and even more on mobile data.

So the work is split:

- **On the device (or phone):** making sound louder and clearer, right now.
- **On the server (routes 2 and 3):** the slow, heavy things where a second of delay is
  acceptable — recognising alarms and sirens, turning speech into text, translating it,
  and speaking the translation.

The server can also send back the voice with the background removed (`enhance: true`), for
earpieces that seal the ear, but the reference firmware leaves this off.

---

## Route 1 — Android app with ordinary earphones

The Android app is the web app in a native wrapper (Capacitor). Everything runs on the
phone; nothing the microphone hears leaves it.

**Install**

1. On the phone, open
   [this download link](https://github.com/syehsyoh-dokling/aurasensai-app/releases/download/v0.3.0-test/aurasensai-debug.apk),
   or build the APK yourself (below).
2. Open the file on the phone and allow installing from that source.
3. Pair the earphones with the phone as usual, open AURASENSAI, press the power button and
   allow the microphone.

**Build it yourself** (JDK 17 and the Android SDK needed)

```
npm install
npm run android
cd android
gradlew assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

**How sound flows:** phone microphone → app → earphones. The phone is the microphone on
purpose: put it on the table near the person speaking. Using the earphones' own microphone
would switch Bluetooth to its call mode, which lowers sound quality sharply.

**Limits**

- Bluetooth earphones add roughly 0.1–0.3 s of delay. Captions, translation and alerts are
  unaffected; the live "hear the voice" part works best with earphones that seal the ear,
  or with wired earphones, which have almost no delay.
- The screen stays on while the app is open; listening stops if the app goes to the background.
- Captions need a phone with a recent graphics chip and download about 200 MB once.
- The debug APK is signed with a development key. A Play Store release needs your own
  signing key and a store listing.
- iPhone: there is no iOS build yet. The web app works in Safari and can be added to the
  home screen.

---

## Route 2 — Wi-Fi device without a phone

**Which device.** There is no mainstream earbud with Wi-Fi inside: an earbud battery is far
too small for a Wi-Fi radio. The products that translate without a phone are closed
"standalone interpreter" handhelds and hubs, and they cannot run other software. The class
of hardware that fits is the **ESP32-S3 voice wearable** — the pendants, badges and cards
built around Espressif's ESP32-S3 chip for AI assistants — worn on the neck or clipped to
clothing, with wired or bone-conduction earpieces. It has Wi-Fi, enough power for a
microphone, a small amplifier and a full day's battery, and costs a few dollars in parts.

The open-hardware hearing-aid kit Tympan is the best-known research platform for the
hearing part, but it has Bluetooth only and no Wi-Fi.

**Install**

1. Run the device server somewhere reachable (see "The device server" below).
2. Open `firmware/esp32s3/aurasensai_device/aurasensai_device.ino` in the Arduino IDE
   (arduino-esp32 core 3.x, libraries `arduinoWebSockets` and `ArduinoJson`).
3. Fill in the Wi-Fi name and password, the server address and token, the two languages,
   and the pin numbers of your board. Upload.

The device amplifies sound by itself from the moment it is switched on. Once Wi-Fi is up it
adds alerts (a beep pattern) and spoken translation.

---

## Route 3 — Device with its own SIM card

**Which device.** No hearing aid on the market has a SIM card; today's hearing aids reach
the network through a phone over Bluetooth. A behind-the-ear shell cannot hold an LTE radio
and the battery it needs, and a micro-SIM alone (15 × 12 mm) is larger than most of the
electronics in one. A realistic design is the same body-worn unit as route 2 with an
**LTE Cat-1 modem and a nano-SIM or eSIM**. Boards that combine the two already exist, for
example LILYGO T-SIM7670G-S3, Waveshare ESP32-S3-SIM7670G-4G and M5Stack's Cat-1 card.

**Install**

Same firmware as route 2: uncomment `#define USE_CELLULAR`, set the APN of the mobile
operator and the modem pins, and upload. The device server is the same one.

**Data use.** The device currently uploads uncompressed sound: 256 kbit/s, about
115 MB per hour. That is fine on Wi-Fi and too much for a SIM plan. Before route 3 is
used for real the upload needs the Opus codec (about 10 MB per hour) — see "Not done yet".

---

## The device server

One server handles any number of route 2 and route 3 devices, up to its processor's limit.

**Run it**

```
npm install
set AURA_TOKEN=choose-a-secret
npm run server
```

or with Docker:

```
docker build -f Dockerfile.server -t aurasensai-server .
docker run -p 8787:8787 -e AURA_TOKEN=choose-a-secret aurasensai-server
```

Put it behind HTTPS (any reverse proxy or a hosting platform that terminates TLS) before
devices connect over the internet. `GET /health` reports whether the models are loaded.

| Setting | Meaning | Default |
|---|---|---|
| `PORT` | Port to listen on | 8787 |
| `AURA_TOKEN` | Secret every device must send | none — set one |
| `AURA_MAX_DEVICES` | Devices allowed at once | 4 |
| `AURA_TTS` | `local`, `google` or `off` | `local` |
| `GOOGLE_TTS_KEY` | Google Cloud Text-to-Speech API key, for `AURA_TTS=google` | — |

**Engines on the server** (all free, all on the server's processor)

| Step | Engine | Licence |
|---|---|---|
| Find speech, remove background | RNNoise | BSD-3-Clause |
| Recognise alarms, sirens, horns… | Audio Spectrogram Transformer (AudioSet) | BSD-3-Clause |
| Speech to text | Whisper base | MIT |
| Translation | OPUS-MT | CC BY 4.0 |
| Spoken translation, `local` | MMS-TTS — English, Spanish, French, German, Hindi, Vietnamese, Arabic | **CC BY-NC 4.0: evaluation only, not for sale** |
| Spoken translation, `google` | Google Cloud Text-to-Speech — includes Indonesian | Paid service with a free monthly allowance |

There is no free on-server Indonesian voice with a licence that allows selling. For an
Indonesian-speaking wearer use `AURA_TTS=google`. That path is written but has not been
run, because it needs an API key.

**Try it without hardware**

```
npm run server
npm run device-sim -- --file public/demo/street.wav --source en --target es --token choose-a-secret
```

The simulator plays the file into the server at real-time speed, as a device microphone
would, prints every alert and caption with its time, and saves the returned speech to
`tools/out/sim/`.

### Protocol

WebSocket at `/v1/stream`.

Device → server

| Message | Content |
|---|---|
| Text, first | `{"type":"hello","token":"…","device":"name","source":"en","target":"id","speak":true,"enhance":false,"alerts":["siren","smoke",…]}` |
| Binary | Microphone audio: PCM, 16-bit little-endian, 16 kHz, mono, any chunk size |
| Text | `{"type":"config", …}` to change languages or options; `{"type":"ping"}` |

Server → device

| Message | Content |
|---|---|
| `{"type":"ready", …}` | Settings in force; `voice` says whether translations will be spoken |
| `{"type":"alert","id":"siren","name":"Emergency siren","urgent":true,"score":0.71}` | A sound that matters was heard |
| `{"type":"caption","id":1,"text":"…","translation":"…"}` | One sentence, recognised and translated |
| `{"type":"speech","id":1,"samples":41600}` … `{"type":"speech-end","id":1}` | Wraps the spoken translation; a long caption is sent sentence by sentence, each further sentence announced by `speech-part` |
| Binary, first byte `0x02` | Spoken translation: PCM16, 16 kHz, mono |
| Binary, first byte `0x01` | Live voice with the background removed (only with `enhance`) |
| `{"type":"error","message":"…"}` | Something went wrong; the connection may close |

## Measured

All of this is the server and the simulated device on one laptop (16 logical cores, no
graphics chip used), playing the three demo scenes, English speech. Nothing here involves
a real network or real hardware.

**Alerts** — seconds from the start of the sound to the alert reaching the device

| Scene | Sound | Delay |
|---|---|---|
| Street | Car horn | 1.4 s |
| Street | Siren | 1.9 s |
| Home | Phone ringing | 2.9 s |
| Home | Smoke alarm | 4.4 s |
| Café | (none in the scene) | no false alert |

The sound check itself takes 0.43 s on average (1.0 s at worst) and runs once a second.
Delays varied by about half a second between runs.

**Captions and spoken translation** — measured from the moment the talker stopped

| Scene | Text reaches the device | Speech starts | Notes |
|---|---|---|---|
| Home, English → French | 2.3–3.3 s | 5.8–6.0 s | Both sentences correct. |
| Street, English → Spanish | 2.3–2.9 s | 9.7 s, 13.6 s, 14.0 s | All three sentences correct. Speech falls further behind with each sentence. |
| Café, English → Indonesian | 2.0–3.6 s | no Indonesian voice | The appointment time was misheard: "Thursday at three o'clock" became "Thursday, the 3th Friday". The first two sentences came as one caption. |

The local voices are the slow step: making speech takes about as long as the speech
itself, so when someone talks without pauses the spoken translation runs later and
later. Text does not wait for it. A faster voice engine (a cloud voice, or a server with a
graphics chip) is what fixes this. The returned audio was checked for length, not
listened to.

**Voice cleaning on the server** (`enhance`, `node tools/evaluate-server.mjs`)

| Scene | Before | After | Gain |
|---|---|---|---|
| Café | −1.4 dB | 1.7 dB | +3.1 dB |
| Street | −4.1 dB | 4.2 dB | +8.3 dB |
| Home | −3.1 dB | 6.8 dB | +9.9 dB |

SI-SDR against the clean talker. It adds 21 ms of delay before the network's own delay,
and uses about 6% of one processor core per device.

**Voice cleaning on real competition data** (`tools/kaggle/vaani_eval.py`, run on Kaggle)

The same server code was scored on the 695 synthetic validation clips of the
Datathon@IndoML 2026 (Indic speech from the Vaani corpus, with clean references), one hour
of audio. The audio stayed on Kaggle; only these numbers were taken out.

| Clips | How many | Before | After | Gain | Share improved |
|---|---|---|---|---|---|
| All | 695 | −0.3 dB | 1.2 dB | +1.5 dB | 75% |
| Noisy to start with (below 0 dB) | 448 | −5.2 dB | −2.9 dB | +2.3 dB | 88% |
| 0 to 5 dB | 100 | 2.4 dB | 4.7 dB | +2.3 dB | 85% |
| 5 to 10 dB | 49 | 6.9 dB | 8.2 dB | +1.3 dB | 76% |
| 10 to 15 dB | 43 | 12.8 dB | 12.0 dB | −0.9 dB | 23% |
| Nearly clean (15 dB and up) | 55 | 17.5 dB | 13.7 dB | −3.8 dB | 0% |

By kind of noise the gain is about +2 dB for animals, children, vehicles, phones and
alarms, and music, and only +0.4 dB for appliances and machines.

Two things follow. The gain on real recordings is much smaller than on the three demo
scenes above (+3 to +10 dB), which were built by this project and are easier. And on
recordings that are already clean the engine makes things slightly worse, so it should
step aside when there is little noise; it does not do that yet.

**Capacity.** One device talking continuously keeps the language models busy most of the
time, so this laptop-class machine serves a handful of devices, not hundreds. Sentences
from several devices queue up one after another.

**Android.** `gradlew assembleDebug` produces a 30.7 MB APK with the microphone, audio
settings, vibration and internet permissions. It has not been installed on a phone.

## Not done yet

- **No route has run on real hardware.** The APK builds but has not been installed on a
  phone. The firmware has not been compiled. The server has only met a simulated device on
  the same computer, so network delay and dropouts are untested.
- **Leaving clean sound alone.** On nearly clean recordings the voice cleaning lowers
  quality (see "Measured"); it needs a check that turns it down when there is little noise.
- **The Docker image** has not been built, and `AURA_TTS=google` has not been run.
- **Opus compression** for the upload, needed before route 3 is affordable.
- **Per-device accounts.** One shared token protects the server; a product needs a key per
  device and a way to revoke it.
- **Hearing fitting.** The firmware applies one flat gain. A real hearing device shapes
  amplification per frequency to the wearer's hearing test and limits loud sounds.
- **Background use on Android** (screen off) needs a foreground service.
- **Regulation.** A device sold as a hearing aid is a medical device in most countries.
  This project is an assistive listening tool and makes no medical claim.
