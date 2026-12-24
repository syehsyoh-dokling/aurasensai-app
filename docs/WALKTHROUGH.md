# AURASENSAI — walkthrough for judges

Four parts, each independent. Part 1 needs only a browser and shows the core idea; the
others go deeper.

| Part | What you see | Needs | Time |
|---|---|---|---|
| 1 | Selective listening, alerts, captions and translation | Chrome or Edge on a laptop | 3 min |
| 2 | The same on your own surroundings | Earphones, a microphone | 3 min |
| 3 | The device server: who is speaking, noise labels, personal words, the note | Node.js 20+, this repository | 10 min plus a model download |
| 4 | The Android build | An Android phone | 5 min |

Every result quoted here was produced on one Windows laptop with the project's own demo
clips. "What has and has not been tested" at the end says where that stops.

## Part 1 — In the browser, no microphone

Open **https://syehsyoh-dokling.github.io/aurasensai-app/** in Chrome or Edge on a laptop.
Turn the laptop's sound on.

**1. Hear the voice come forward.**
Leave **Demo: café** selected and press **Start listening**. At the top of the "What you
hear" card, switch between **Original** and **AURASENSAI**.

- You should hear: the same talker both times, with the café pushed back in AURASENSAI.
- You should see: in the graph, the teal line (voice) stays and the grey line
  (surroundings) drops.

**2. See that important sounds still get through.**
Choose **Demo: street**. A car horn sounds about 4 seconds in and a siren passes from
9 seconds.

- You should see: an alert banner for each, and both listed under "Alert history".
- You should hear: the surroundings open up while the horn and siren last, then close.

**Demo: home** does the same with a ringing phone (5 s) and a smoke alarm (10 s).

**3. Read and translate what is said.**
Switch **Captions & translation** on. The first time, the browser downloads the speech
and translation models, about 200 MB for English to Indonesian; a progress line shows it.
Then play a demo scene again.

- You should see: each sentence a few seconds after it is spoken, in the language you
  chose, with the original underneath.
- Tick **Read the translation aloud** to hear it, if the laptop has a voice for that
  language.

On a laptop without a graphics chip, captions arrive much later (13 seconds for one
sentence in our test, against 2–6 seconds with one).

**4. Check the privacy claim.**
Once the models are downloaded, switch the network off and reload a demo scene. Listening,
alerts and captions keep working, because nothing is sent anywhere.

## Part 2 — On your own surroundings

Put earphones on first: through loudspeakers the output feeds back into the microphone.

1. Choose **My microphone** and allow the browser to use it.
2. Talk, or have someone talk to you, with a fan, music or a video playing nearby.
3. Try the three modes. **Conversation** pushes the room far back. **Aware** keeps the
   world audible and dips it only while someone speaks. **Calm** softens everything.
4. Move the **Surroundings** slider, and the voice clarity control.
5. Play an alarm or a ringtone from another device to raise an alert.

Wired earphones give the shortest delay. Bluetooth earphones add a clearly audible one.

## Part 3 — The device server

This is the software behind the two phone-free devices (a Wi-Fi unit and a unit with a SIM
card): the device sends its microphone to the server, and the server sends back captions,
translations, speech and alerts. No hardware is needed to try it; a simulated device and a
test page stand in.

**Start it**

```
git clone https://github.com/syehsyoh-dokling/aurasensai-app.git
cd aurasensai-app
npm install
npm run server
```

The first start downloads the models (several hundred MB). It is ready when
`http://localhost:8787/health` shows `"ready":true`. If your machine sets a `PORT`
variable, the server uses that port instead of 8787.

**3a. A simulated device**

In a second terminal:

```
node tools/device-sim.mjs --file public/demo/street.wav --source en --target es --watch "pharmacy,green light" --summary
```

This plays the street scene into the server at real-time speed, as a device's microphone
would, and prints what the device receives. This is what one run printed, shortened:

```
ready     conversation "demo-20261224-kugkcg", watch ["pharmacy","green light"]
 6.0 s    turn     H1                                   a person is speaking
 6.0 s    sound    B1  background, guess "Vehicle", -32 dB     never played to the wearer
 6.8 s    sound    N1  noise "Vehicle horn"                    never played to the wearer
 6.8 s    alert    Vehicle horn                         ...but the wearer is warned
10.9 s    sound    N2  noise "Emergency siren"
10.9 s    alert    Emergency siren
          caption  H1  "The bus stop is just across the road. Next to the pharmacy."
                       "La parada del autobús está justo al otro lado de la carretera. Junto a la farmacia."
          mention  "pharmacy", said by H1
          caption  H1  "wait for the green light and turn left at the corner"
                       "espera la luz verde y gira a la izquierda en la esquina"
          mention  "green light", said by H1
          caption  H1  "It is about a five minute walk."
                       "Está a unos cinco minutos a pie."
          speech   three spoken translations, saved to tools/out/sim/
summary   People: H1 (3 turns)
          Alerts: Vehicle horn at 0:07, Emergency siren at 0:11
          Lines with numbers, questions or your words: ...
```

What to look for:

- **A conversation ID that does not repeat**, built from account, date and six random
  characters. Every source is named `<conversation>/<label>`.
- **H, N and B labels.** People are `H1`, `H2`, … and get captions. Noises (`N`) and
  steady background (`B`) are logged with `"play":false` and are never sent to the
  wearer's ears.
- **Alerts** for the horn and the siren, each tied to its `N` label.
- **Mentions** for the wearer's own words, with the person who said them.
- **The note** at the end.

Three things you may see differ. The times: in that run text arrived 13 seconds after the
talker stopped, because the laptop was busy; in quieter runs it was 2.3–3.3 seconds, and
spoken translation always runs later than text. The horn: in one of two runs on the same
day it scored just under the alert threshold and only the siren raised an alert. And the
note: by default it is a rule-based pick of lines, not a written summary.

Use `node tools/device-sim.mjs …` as shown. In Windows PowerShell,
`npm run device-sim -- --file …` loses its options.

**3b. Your own microphone, live**

With the server running, open **http://localhost:8787/live** in Chrome or Edge.

1. Type one or two words into **Tell me when these are said**, for example a name.
2. Press **Start listening** and allow the microphone.
3. Play a video with people talking on a phone held near the laptop, or talk yourself.
   People appear as `H1`, `H2`, …, each caption carries its speaker and translation, and a
   word from your list is highlighted when someone says it.
4. Press **Enrol my voice** and speak for eight seconds. From then on your own speech is
   recognised as the wearer's and left out of the captions, so in a two-way conversation
   you read only the other person.
5. Press **Summarise so far** for the note.

The language menus offer 34 languages. The nine in the web app use small dedicated models;
any other choice downloads one larger model (about 630 MB) the first time and is slower
and less exact.

**3c. The written summary (optional)**

With `AURA_SUMMARY=claude` and an `ANTHROPIC_API_KEY` in the server's environment, the note
is written by Claude in the wearer's language instead of picked by rules. In that mode the
conversation's text is sent to Anthropic. Without a key the server falls back to the rule
note and says so. **We have not run this mode**, so we make no claim about its quality.

## Part 4 — The Android build

On an Android phone, open
**https://github.com/syehsyoh-dokling/aurasensai-app/releases/download/v0.3.0-test/aurasensai-debug.apk**
(31 MB), allow the install, and pair or plug in ordinary earphones. The app is the web
app of Parts 1 and 2 in a native wrapper, so the same steps apply.

It is a debug build, so Android will warn about an unknown source. **It has been built but
not yet installed on a phone by us**; if it fails to start, Part 1 opened in the phone's
browser shows the same thing.

## What the numbers say

| Measured | Result |
|---|---|
| Voice against background, three demo scenes (SI-SDR) | +3.4 dB café, +8.0 dB street, +10.7 dB home |
| Same voice cleaner on 695 clips of the Datathon@IndoML 2026 validation set, one hour, run on Kaggle | +1.9 dB on average; 85% of clips improve, 1.7% get worse by more than 1 dB |
| Alerts in the demo scenes | Horn, siren, phone and smoke alarm raised 1.4–4.4 s after the sound starts; no false alert in the café scene |
| Captions on the device server | Text 2.0–3.6 s after the talker stops on the demo scenes |
| Speaker labels, one built conversation of three people | 4 of 4 turns by others captioned with the right label; 3 of 3 turns by the wearer left out, one of them overlapping; a one-word turn was lost |
| Personal words | 9 of 9 matching cases as intended |

The gain on the competition clips is much smaller than on our own scenes, which we built
and which are easier. We report both. Sources and method:
[README.md](../README.md#measured-results) and [DEVICES.md](DEVICES.md#measured).

## What has and has not been tested

| | |
|---|---|
| **Tested** | The web app in desktop Chrome on the demo scenes. The device server with a simulated device on the same laptop. The live page, fed the street scene in place of a microphone. Translation into the extra languages as a read-through of a few sentences. |
| **Built, not run** | The Android APK on a phone. The Claude-written note. Google's voice for Indonesian speech. The Docker image. |
| **Written, not compiled** | The firmware for the Wi-Fi and SIM devices. No route has run on real hardware or over a real network. |
| **Not tested** | Real human voices for speaker labels (the test used computer voices). Speech recognition in any language but English. A real microphone on the live page. Battery use. |

Known weak points: captions can be wrong, sometimes in a way that changes the meaning;
competing voices are removed only partly; a loud bystander is labelled as a person; very
short turns can be lost; alerts can be missed. AURASENSAI is an aid, not a medical device
or a safety system, and no clinical validation has been done.
