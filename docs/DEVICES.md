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
| `AURA_MT` | Translation: `auto` (OPUS-MT for its nine languages, M2M100 for the rest), `m2m100` (always) or `opus` (the nine only) | `auto` |
| `AURA_SUMMARY` | After-conversation note: `rules`, `claude` or `off` (see "Personal words and the after-conversation note") | `rules` |
| `AURA_TTS` | `local`, `google` or `off` | `local` |
| `GOOGLE_TTS_KEY` | Google Cloud Text-to-Speech API key, for `AURA_TTS=google` | — |

**Engines on the server** (all free, all on the server's processor)

| Step | Engine | Licence |
|---|---|---|
| Find speech, remove background | RNNoise | BSD-3-Clause |
| Recognise alarms, sirens, horns… | Audio Spectrogram Transformer (AudioSet) | BSD-3-Clause |
| Who is speaking, and is it the wearer | pyannote segmentation 3.0, WeSpeaker ResNet34 | MIT, CC BY 4.0 |
| Speech to text | Whisper base | MIT |
| Translation, nine languages | OPUS-MT, one small model per pair | CC BY 4.0 |
| Translation, every other language | M2M100 418M, one model for all pairs | MIT |
| Spoken translation, `local` | MMS-TTS — English, Spanish, French, German, Hindi, Vietnamese, Arabic | **CC BY-NC 4.0: evaluation only, not for sale** |
| Spoken translation, `google` | Google Cloud Text-to-Speech — includes Indonesian | Paid service with a free monthly allowance |

There is no free on-server Indonesian voice with a licence that allows selling. For an
Indonesian-speaking wearer use `AURA_TTS=google`. That path is written but has not been
run, because it needs an API key.

**Try it without hardware**

```
npm run server
node tools/device-sim.mjs --file public/demo/street.wav --source en --target es --token choose-a-secret
```

(`npm run device-sim -- …` loses its options in Windows PowerShell, so call `node` directly.)

The simulator plays the file into the server at real-time speed, as a device microphone
would, prints every alert and caption with its time, and saves the returned speech to
`tools/out/sim/`.

**Try it with this computer's microphone**

With the server running, open `http://localhost:8787/live` in Chrome or Edge. The page
sends the microphone to the server exactly as a device would and lists every person,
noise, background, caption and alert as it arrives. Play a video on a phone next to the
laptop, or talk. "Enrol my voice" learns the wearer's voice from eight seconds of speech
and keeps the fingerprint in that browser. Browsers allow the microphone only on
`localhost` or over HTTPS, so from another computer the server must sit behind HTTPS.
The page was checked by feeding it the street demo scene in place of a microphone; a real
microphone picking up a loudspeaker in a room has not been measured.

### Conversation IDs and source labels

Every connection is one conversation with an ID that does not repeat:
`<account>-<date>-<six random characters>`, for example `budi-20261224-k3f9q2`. Inside it,
every source of sound gets a label, and `<conversation>/<label>` names it everywhere.

| Label | What it is | What the wearer gets |
|---|---|---|
| `H1`, `H2`, … | A person speaking, told apart by voice | Captions and spoken translation |
| `self` | The wearer, once their voice is enrolled | Nothing: their own speech is not shown or played back |
| `N1`, `N2`, … | A noise that comes and goes (horn, bark, phone) | Nothing, unless it is one of the alert sounds |
| `B1`, `B2`, … | Background that stays, found by the sound level between words | Nothing |

Enrolling takes one sentence: the device sends `enroll`, the wearer speaks for a few
seconds, and the server returns a voice fingerprint (256 numbers, not audio) that the
device stores and sends back in later conversations. Without it the wearer is simply
labelled as one more person.

### Personal words and the after-conversation note

**Personal words.** The device sends a list of up to 20 words or phrases in `hello`
(`"watch":["Budi","excuse me","A12"]`). When one is said by someone else, the server sends
a `mention` straight after the caption, so the device can buzz. Names are often heard one
letter wrong, so words of five letters or more also match when one letter differs, and the
message says so (`"exact":false`). The wearer's own speech never triggers it.

**The note.** The server keeps the conversation's captions, the wearer's turns (as times
only) and the alerts while the connection is open. `{"type":"summary"}` returns a short
note; `{"type":"transcript"}` returns every line. Nothing is written to disk, and it is
gone when the device disconnects.

| `AURA_SUMMARY` | What writes the note | Where the text goes |
|---|---|---|
| `rules` (default) | No language model: who spoke, the alerts, and the lines that hold a number, a question or one of the wearer's words | Stays on the server |
| `claude` | Claude (`claude-opus-5-6`), in the wearer's language: what it was about, what was asked of the wearer, and the dates, times, amounts and names mentioned | **The conversation's text is sent to Anthropic**, which keeps it for up to 30 days. Needs `ANTHROPIC_API_KEY`. If the call fails, the `rules` note is returned instead, marked `fellBack` |
| `off` | — | — |

### Protocol

WebSocket at `/v1/stream`.

Device → server

| Message | Content |
|---|---|
| Text, first | `{"type":"hello","token":"…","device":"name","account":"budi","source":"en","target":"id","speak":true,"enhance":false,"alerts":["siren","smoke",…]}`. Optional `"voiceprint":"…"` from an earlier `enrolled` message, so the wearer does not enrol again. |
| Binary | Microphone audio: PCM, 16-bit little-endian, 16 kHz, mono, any chunk size |
| Text | `{"type":"config", …}` to change languages or options; `{"type":"ping"}` |
| Text | `{"type":"enroll","seconds":6}` — the wearer speaks alone for the next 3–15 seconds so their voice can be learned |

Server → device

| Message | Content |
|---|---|
| `{"type":"ready","conversation":"budi-20261224-k3f9q2", …}` | Settings in force and the conversation's ID; `voice` says whether translations will be spoken, `ownVoiceKnown` whether the wearer's voice is enrolled |
| `{"type":"enrolled","voiceprint":"…"}` | The wearer's voice was learned. The device keeps the fingerprint; the server holds it only for this conversation |
| `{"type":"turn","speaker":"H1","ref":"budi-20261224-k3f9q2/H1","at":20.1,"seconds":3,"self":false,"certain":true,"overlap":false}` | Someone spoke. `self: true` is the wearer; those turns get no caption and no speech |
| `{"type":"sound","label":"N1","kind":"noise","name":"Vehicle horn","play":false, …}` | A noise (`N`) or a steady background (`B`, with `levelDb`) was found. Listed so it can be logged; never for the wearer's ears |
| `{"type":"alert","id":"siren","name":"Emergency siren","urgent":true,"score":0.71,"sound":"N2"}` | A sound that matters was heard |
| `{"type":"mention","word":"Budi","heard":"budy","exact":false,"speaker":"H1","caption":4}` | One of the wearer's words was said |
| `{"type":"summary","engine":"rules","text":"…"}` | The note, in answer to `{"type":"summary"}` |
| `{"type":"transcript","lines":[…]}` | Every line kept so far, in answer to `{"type":"transcript"}` |
| `{"type":"caption","id":1,"speaker":"H1","ref":"…/H1","text":"…","translation":"…"}` | One turn of one person, recognised and translated |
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
| Street | −4.1 dB | 4.2 dB | +8.4 dB |
| Home | −3.1 dB | 8.6 dB | +11.7 dB |

SI-SDR against the clean talker. It adds 21 ms of delay before the network's own delay,
and uses about 6% of one processor core per device.

The cleaner watches what share of the sound's energy it is removing. When that share is
small there is little noise, and it passes the original sound through instead, because
RNNoise distorts speech that is already clean. Clean demo speech came out at 9–11 dB
without this guard and 21–28 dB with it.

**Voice cleaning on real competition data** (`tools/kaggle/vaani_eval.py`, run on Kaggle)

The same server code was scored on the 695 synthetic validation clips of the
Datathon@IndoML 2026 (Indic speech from the Vaani corpus, with clean references), one hour
of audio. The audio stayed on Kaggle; only these numbers were taken out.

| Clips | How many | Before | Gain, bare RNNoise | Gain, with the guard | Made worse by over 1 dB: bare → guard |
|---|---|---|---|---|---|
| All | 695 | −0.3 dB | +1.5 dB | +1.9 dB | 12.7% → 1.7% |
| Noisy to start with (below 0 dB) | 448 | −5.2 dB | +2.3 dB | +2.1 dB | 3.1% → 2.7% |
| 0 to 5 dB | 100 | 2.4 dB | +2.3 dB | +2.0 dB | 0% → 0% |
| 5 to 10 dB | 49 | 6.9 dB | +1.3 dB | +1.2 dB | 0% → 0% |
| 10 to 15 dB | 43 | 12.8 dB | −0.9 dB | +1.3 dB | 53% → 0% |
| Nearly clean (15 dB and up) | 55 | 17.5 dB | −3.8 dB | +0.6 dB | 93% → 0% |

With the guard, 85% of clips improve (75% without). By kind of noise the gain is about
+2 dB for animals, children, vehicles, phones and alarms, and music, and only +0.3 dB for
appliances and machines, where a quarter of the clips still get worse by over 1 dB.

Three things follow. The gain on real recordings is much smaller than on the three demo
scenes above (+3 to +12 dB), which were built by this project and are easier. The guard
removes the damage to recordings that are already clean, at a cost of 0.1–0.3 dB on the
noisy ones. And the guard's setting was picked from three candidates on this same set of
clips, so on other recordings it may do a little worse than shown. The guard is in the
server only; the web app and the Android app do not have it yet.

**Who is speaking, and leaving the wearer's own voice out** (`python tools/make_dialogue.py`,
then `node tools/device-sim.mjs --file tools/out/dialogue/dialogue.wav --enrol tools/out/dialogue/enrol.wav`)

A 33-second conversation built for this test: the wearer and two other people, seven turns,
one of the wearer's replies starting 0.9 s before the other person finishes, a low hum
throughout and a car horn at the end. The wearer first reads one sentence (7 s) to enrol.

| What | Result |
|---|---|
| The other two people's turns (4) | All captioned; 3 labelled H1 and 1 labelled H2, all correct |
| The wearer's turns (3) | All recognised as the wearer and left out, including the one that overlapped |
| The overlapped sentence | Captioned in full and correctly |
| Hum | Labelled B1 two seconds into the conversation |
| Car horn | Labelled N1 and raised as an alert; not turned into a caption |
| One-word turn "Great." | **Lost.** It was cut off from its sentence by a pause and dropped |
| Same recording without enrolling | Three people found (H1, H2, H3), so the wearer's speech is captioned like anyone else's; the one-word "Almost." was given to the wrong person and marked as a guess |
| Text reaches the device | 4.2–6.0 s after the talker stopped |

In the street scene the traffic was labelled B1 and the horn and siren N1 and N2; text
took 2.3–3.3 s, about half a second slower than before speaker labels were added. In the
café scene the babble was labelled B1, but one of the background talkers was loud enough
to be labelled as a person (H2), and text took over 8 s because the talker did not pause.

What this test does not show: the voices are two Windows text-to-speech voices (the third
is one of them re-pitched), mixed by adding signals, with no room. Real people, similar
voices and long stretches of two people talking at once are harder, and none of that has
been tried. Speech from two people at once is not separated: an overlapped stretch goes to
whoever the turn model hears as dominant. Voices are told apart with pyannote
segmentation 3.0 (MIT) and WeSpeaker ResNet34 (CC BY 4.0).

**Personal words and the note**

| Checked | Result |
|---|---|
| Word matching, nine cases (exact, a phrase, a name one letter off, a word inside another word, a short word one letter off, Japanese, a queue number) | All nine as intended |
| Test conversation with the words "keys, tickets, taxi, concert tonight" | "taxi", "tickets" and "concert tonight" reported with the right speaker. "keys" was said only by the wearer, so it was correctly not reported |
| Note, `rules` | Returned in 1 ms: people and turns, the horn alert, and three lines. It is a pick of lines, not a summary: it cannot tell what matters |
| Note, `claude`, without credentials | Fell back to the `rules` note and said why |
| Note, `claude`, with credentials | **Not run**: there is no API key on this machine, so the quality of the written note is unknown |
| Live page | Words highlighted as they arrive, note shown on request |

A mention arrives with its caption, so it is as late as the caption is (seconds after the
word was said). That is too slow for "look out!"; urgent sounds are what the alerts are for.

**Translation beyond the nine languages** (M2M100)

The language menus offer 34 languages. Pairs inside the original nine still use OPUS-MT;
any pair with another language goes through M2M100, directly, without English in between.
One two-sentence test text was translated from English into nine languages, and a second
sentence between four other pairs. I can judge only some of these languages, so this is a
smoke test, not a quality score.

| Checked | Result |
|---|---|
| English → Japanese, Korean, Russian, Turkish, Malay | Read correctly, though "appointment" became "meeting" in Japanese and Korean, and Malay added "afternoon" |
| English → Thai | "Appointment" came out as "setting" |
| English → Javanese, Swahili | Wrong, so these two and Sundanese were taken out of the menu |
| Indonesian → Japanese | Dropped "across the road" |
| Japanese → Indonesian, Korean → English, Russian → Indonesian | Understandable; "bus stop" became "bus station" |
| English → Indonesian, M2M100 against OPUS-MT | OPUS-MT was right; M2M100 added "in the morning", which is why the nine keep OPUS-MT |
| Time per caption | 1.5–4 s for M2M100, against about 0.5–1 s for OPUS-MT |
| Street scene, English → Japanese, whole pipeline | All three captions translated; text arrived 7.6–9.9 s after the talker stopped, against 2.3–3.3 s for English → Spanish |

So the extra languages work but are slower and less exact than the nine, and wrong added
or missing words do occur. Speech recognition in the extra languages (Whisper base) was
not tested at all: every test here had English or typed text as its input. Spoken
translation exists only for the languages the voice engine has. The first use downloads
about 630 MB.

**Capacity.** One device talking continuously keeps the language models busy most of the
time, so this laptop-class machine serves a handful of devices, not hundreds. Sentences
from several devices queue up one after another.

**Android.** `gradlew assembleDebug` produces a 30.7 MB APK with the microphone, audio
settings, vibration and internet permissions. It has not been installed on a phone.

## Not done yet

- **No route has run on real hardware.** The APK builds but has not been installed on a
  phone. The firmware has not been compiled. The server has only met a simulated device on
  the same computer, so network delay and dropouts are untested.
- **Speaker labels on real voices.** Telling people apart and leaving out the wearer's own
  voice has only been tried on one synthetic conversation (see "Measured"). Two voices at
  once are not separated, very short turns can be lost or given to the wrong person, and a
  loud bystander is labelled as a person.
- **Labels in the apps and on the device.** Conversation IDs and the H / N / B labels are in
  the device server only. The web app, the Android app and the firmware do not use them
  yet, and the firmware still plays everything its own microphone hears.
- **The clean-sound guard in the apps.** Only the server's voice cleaning has it.
- **The Docker image** has not been built, and `AURA_TTS=google` has not been run.
- **Opus compression** for the upload, needed before route 3 is affordable.
- **Per-device accounts.** One shared token protects the server; a product needs a key per
  device and a way to revoke it.
- **Hearing fitting.** The firmware applies one flat gain. A real hearing device shapes
  amplification per frequency to the wearer's hearing test and limits loud sounds.
- **Background use on Android** (screen off) needs a foreground service.
- **Regulation.** A device sold as a hearing aid is a medical device in most countries.
  This project is an assistive listening tool and makes no medical claim.
