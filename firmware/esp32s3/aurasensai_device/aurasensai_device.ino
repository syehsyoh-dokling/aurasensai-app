// AURASENSAI reference firmware for a hearing device without a phone.
//
// STATUS: reference only. It has not been compiled or run on hardware yet. Pin numbers,
// modem model and gains must be checked against the board you build.
//
// What it does
//   1. Hearing path, on the device, no network: microphone -> gain -> speaker, 10 ms blocks.
//      This must stay on the device. A round trip to a server takes far longer than the
//      ear tolerates for live sound.
//   2. Smart path, over the network: the same microphone audio is streamed to the
//      AURASENSAI device server, which sends back alerts, captions and translated speech.
//      Translated speech is mixed into the speaker; alerts play a tone.
//
// Route 2 (Wi-Fi):      leave USE_CELLULAR commented out.
// Route 3 (SIM card):   uncomment USE_CELLULAR. Needs an ESP32-S3 board with an LTE Cat-1
//                       modem (for example SIM7670G or A7670) and the arduino-esp32 3.x core.
//
// Hardware assumed: ESP32-S3, I2S MEMS microphone (INMP441), I2S amplifier (MAX98357A).
// Libraries: arduinoWebSockets (links2004), ArduinoJson 7.

// #define USE_CELLULAR

#include <Arduino.h>
#include <ArduinoJson.h>
#include <WebSocketsClient.h>
#include <ESP_I2S.h>
#include <freertos/stream_buffer.h>
#ifdef USE_CELLULAR
#include <PPP.h>
#else
#include <WiFi.h>
#endif

// ---- settings: change these ----
const char *WIFI_NAME = "your-wifi";
const char *WIFI_PASSWORD = "your-wifi-password";
const char *CELL_APN = "internet";
const char *SERVER_HOST = "your-server.example.com";
const uint16_t SERVER_PORT = 443;
const bool SERVER_TLS = true;
const char *DEVICE_TOKEN = "the-AURA_TOKEN-of-your-server";
const char *SPOKEN_LANGUAGE = "en"; // what people around the wearer speak
const char *WEARER_LANGUAGE = "id"; // what the wearer wants to hear
const float HEARING_GAIN = 4.0f;    // plain amplification; a fitted device would shape this per frequency

// ---- pins: change these to match the board ----
const int MIC_BCLK = 4, MIC_WS = 5, MIC_DATA = 6;
const int AMP_BCLK = 15, AMP_WS = 16, AMP_DATA = 17;
#ifdef USE_CELLULAR
const int MODEM_TX = 11, MODEM_RX = 10, MODEM_RESET = 9;
#endif

const int SAMPLE_RATE = 16000;
const int BLOCK = 160;       // 10 ms
const int SEND_BLOCKS = 4;   // upload 40 ms at a time
const size_t SPEECH_QUEUE = SAMPLE_RATE * 12; // up to 12 s of translated speech

I2SClass mic;
I2SClass amp;
WebSocketsClient socket;

// Translated speech waiting to be played (ring buffer, lives in PSRAM).
int16_t *speech = nullptr;
volatile size_t speechHead = 0, speechTail = 0;
volatile int alertBeeps = 0;
bool serverReady = false;

int16_t uplink[BLOCK * SEND_BLOCKS];
int uplinkFilled = 0;
StreamBufferHandle_t uplinkPipe; // audio task -> network loop, about one second deep

void sayHello() {
  JsonDocument hello;
  hello["type"] = "hello";
  hello["device"] = "esp32s3-reference";
  hello["token"] = DEVICE_TOKEN;
  hello["source"] = SPOKEN_LANGUAGE;
  hello["target"] = WEARER_LANGUAGE;
  hello["speak"] = true;
  hello["enhance"] = false; // the live sound stays on the device
  String text;
  serializeJson(hello, text);
  socket.sendTXT(text);
}

void onSocket(WStype_t type, uint8_t *payload, size_t length) {
  if (type == WStype_CONNECTED) {
    sayHello();
  } else if (type == WStype_DISCONNECTED) {
    serverReady = false;
  } else if (type == WStype_TEXT) {
    JsonDocument message;
    if (deserializeJson(message, payload, length)) return;
    const char *kind = message["type"] | "";
    if (!strcmp(kind, "ready")) serverReady = true;
    if (!strcmp(kind, "alert")) alertBeeps = message["urgent"] ? 3 : 1;
    // "caption" carries the text; a device with a display would show it here.
  } else if (type == WStype_BIN && length > 1 && payload[0] == 0x02) {
    // Translated speech: PCM16, 16 kHz, mono.
    const int16_t *samples = (const int16_t *)(payload + 1);
    size_t count = (length - 1) / 2;
    for (size_t i = 0; i < count; i++) {
      size_t next = (speechHead + 1) % SPEECH_QUEUE;
      if (next == speechTail) break; // full: drop the rest
      speech[speechHead] = samples[i];
      speechHead = next;
    }
  }
}

// The hearing path. Runs on its own core so the network can never stall it.
void audioTask(void *) {
  static int32_t micBlock[BLOCK];
  static int16_t out[BLOCK];
  uint32_t beepPhase = 0;
  int beepSamplesLeft = 0, beepGapLeft = 0;

  for (;;) {
    mic.readBytes((char *)micBlock, sizeof(micBlock));
    bool speaking = speechHead != speechTail;
    for (int i = 0; i < BLOCK; i++) {
      int16_t heard = micBlock[i] >> 14; // INMP441 gives 24 bits in a 32-bit slot
      uplink[uplinkFilled * BLOCK + i] = heard;

      // Turn the room down a little while a translation is being spoken.
      float mix = heard * HEARING_GAIN * (speaking ? 0.35f : 1.0f);
      if (speechHead != speechTail) {
        mix += speech[speechTail];
        speechTail = (speechTail + 1) % SPEECH_QUEUE;
      }
      if (beepSamplesLeft > 0) {
        mix += 9000.0f * sinf(beepPhase++ * 2.0f * PI * 1800.0f / SAMPLE_RATE);
        if (--beepSamplesLeft == 0) beepGapLeft = SAMPLE_RATE / 8;
      } else if (beepGapLeft > 0) {
        beepGapLeft--;
      } else if (alertBeeps > 0) {
        alertBeeps--;
        beepSamplesLeft = SAMPLE_RATE / 6;
      }
      out[i] = (int16_t)constrain(mix, -32000.0f, 32000.0f);
    }
    amp.write((uint8_t *)out, sizeof(out));
    if (++uplinkFilled == SEND_BLOCKS) {
      // Hand the audio to loop(); the socket must only be used from one task.
      if (serverReady) xStreamBufferSend(uplinkPipe, uplink, sizeof(uplink), 0);
      uplinkFilled = 0;
    }
  }
}

void connectNetwork() {
#ifdef USE_CELLULAR
  PPP.setApn(CELL_APN);
  PPP.setResetPin(MODEM_RESET, false, 200);
  PPP.setPins(MODEM_TX, MODEM_RX);
  PPP.begin(PPP_MODEM_SIM7600); // the SIM7670 and A7670 families answer to the same commands
  while (!PPP.connected()) delay(500);
#else
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) delay(300);
#endif
}

void setup() {
  Serial.begin(115200);
  speech = (int16_t *)ps_malloc(SPEECH_QUEUE * sizeof(int16_t));
  uplinkPipe = xStreamBufferCreate(sizeof(uplink) * 25, sizeof(uplink));

  mic.setPins(MIC_BCLK, MIC_WS, -1, MIC_DATA);
  mic.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
  amp.setPins(AMP_BCLK, AMP_WS, AMP_DATA);
  amp.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO);

  // Hearing works from the first second, before any network is up.
  xTaskCreatePinnedToCore(audioTask, "audio", 8192, nullptr, 20, nullptr, 1);

  connectNetwork();
  if (SERVER_TLS) socket.beginSSL(SERVER_HOST, SERVER_PORT, "/v1/stream");
  else socket.begin(SERVER_HOST, SERVER_PORT, "/v1/stream");
  socket.onEvent(onSocket);
  socket.setReconnectInterval(3000);
  socket.enableHeartbeat(15000, 3000, 2);
}

void loop() {
  static uint8_t packet[sizeof(uplink)];
  socket.loop();
  while (xStreamBufferBytesAvailable(uplinkPipe) >= sizeof(packet)) {
    xStreamBufferReceive(uplinkPipe, packet, sizeof(packet), 0);
    if (serverReady) socket.sendBIN(packet, sizeof(packet));
  }
}
