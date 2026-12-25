const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { CustomGateway } = require("../app/vercel");
const RussianSpeech = require("../app/ru-voice");

function fixture(t) {
  const turns = [],
    partials = [],
    errors = [];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      language: "ru",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      partial: (text) => partials.push(text),
      error: (text) => errors.push(text),
      workflow(text) {
        turns.push(text);
        return Promise.resolve("done");
      },
      frame: assert.fail,
      act: assert.fail,
    },
    assert.fail,
  );
  t.after(() => client.close());
  const speech = (client.speech = new RussianSpeech(client));
  speech.child = { stdin: { write() {} }, kill() {} };
  return { client, speech, turns, partials, errors };
}

test("streaming onset interrupts work, partials never dispatch, final submits once", async (t) => {
  const { client, speech, turns, partials, errors } = fixture(t);
  const old = (client.turn = new AbortController());
  client.voiceRevision = () => (text) => "revision: " + text;
  speech.event(0, "start", "");
  assert.ok(old.signal.aborted);
  speech.event(0, "partial", "открой");
  assert.deepEqual(partials, ["", "открой"]);
  assert.deepEqual(turns, []);
  speech.event(0, "final", "открой ленту");
  speech.event(0, "final", "повтор");
  await tick();
  assert.deepEqual(turns, ["revision: открой ленту"]);
  assert.deepEqual(errors, []);
});
test("review reset, interruption, empty speech and close discard queued results", async (t) => {
  const { client, speech, turns, errors } = fixture(t);
  speech.event(0, "start", "");
  speech.reset();
  speech.event(0, "final", "да");
  speech.event(1, "start", "");
  client.interrupt();
  speech.event(1, "final", "открой");
  speech.event(2, "start", "");
  speech.event(2, "final", "");
  client.close();
  speech.event(3, "start", "");
  speech.event(3, "final", "кликни");
  await tick();
  assert.deepEqual(turns, []);
  assert.deepEqual(errors, []);
});
test("missing Russian worker fails closed without contacting Whisper", async (t) => {
  const { client } = fixture(t);
  client.ruVoice = "/missing/opendive-voice";
  await assert.rejects(client.voiceReady(), /Zipformer/);
});

// Optional local replay. No microphone, network, model requests or desktop input.
test(
  "Silero and streaming Zipformer keep a Russian request together across a breath",
  {
    skip: !process.env.OPENDIVE_RU_VOICE || process.platform !== "darwin",
    timeout: 45000,
  },
  async (t) => {
    const fs = require("node:fs");
    const { join } = require("node:path");
    const { execFileSync } = require("node:child_process");
    const dir = fs.mkdtempSync(
      join(require("node:os").tmpdir(), "opendive-ru-"),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    function synth(name, text) {
      const path = join(dir, name + ".wav");
      execFileSync("say", [
        "-v",
        "Milena",
        "-o",
        path,
        "--data-format=LEI16@16000",
        text,
      ]);
      const wav = fs.readFileSync(path);
      const start = wav.indexOf("data") + 8;
      assert.ok(start > 8);
      const frames = [];
      for (
        let i = start;
        i + 640 <= start + wav.readUInt32LE(start - 4);
        i += 640
      )
        frames.push(wav.subarray(i, i + 640));
      const loud = (b) =>
        new Int16Array(b.buffer, b.byteOffset, 320).reduce(
          (sum, v) => sum + v * v,
          0,
        ) >
        320 * 380 ** 2;
      return frames.slice(
        frames.findIndex(loud),
        frames.findLastIndex(loud) + 1,
      );
    }
    const first = synth("first", "Полистай эту ленту");
    const second = synth("second", "и найди что-нибудь интересное");
    const { client, turns, partials, errors } = fixture(t);
    client.ruVoice = process.env.OPENDIVE_RU_VOICE;
    const silence = (n) => Array(n).fill(Buffer.alloc(640));
    for (const [gap, count] of [
      [420, 1],
      [800, 1],
      [1200, 2],
    ]) {
      turns.length = partials.length = 0;
      const complete = Promise.withResolvers();
      client.done = () => {
        if (turns.length === count) complete.resolve();
      };
      client.error = complete.reject;
      await client.voiceReady();
      for (const frame of [
        ...silence(12),
        ...first,
        ...silence(gap / 20),
        ...second,
        ...silence(70),
      ]) {
        client.audio(frame);
        await require("node:timers/promises").setTimeout(20);
      }
      await complete.promise;
      assert.equal(turns.length, count, String(gap));
      assert.match(turns.join(" "), /ленту.*интересное/i);
      assert.ok(partials.some((text) => text && !turns.includes(text)));
      assert.deepEqual(errors, []);
    }
  },
);
