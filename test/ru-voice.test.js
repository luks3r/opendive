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
test("a standalone spoken stop needs no screenshot or model, but a correction still runs", async (t) => {
  const { client, speech, turns } = fixture(t);
  const replies = [];
  client.done = (message) => replies.push(message);
  speech.event(0, "start", "");
  speech.event(0, "final", "Стоп!");
  await tick();
  assert.deepEqual(replies, ["Остановлено"]);
  assert.deepEqual(turns, []);
  speech.event(0, "start", "");
  speech.event(0, "final", "стоп открой другую статью");
  await tick();
  assert.deepEqual(turns, ["стоп открой другую статью"]);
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
    timeout: 90000,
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
    // Replay faster than real time. Exercise a long correction and long
    // pauses with the actual worker, without network, GUI or microphone.
    const { spawnSync } = require("node:child_process");
    const voice = process.env.OPENDIVE_RU_VOICE;
    const worker = fs.readFileSync(
      join(__dirname, "../app/ru-voice.py"),
      "utf8",
    );
    const pcm = (frames) => Buffer.concat(frames).toString("base64");
    const pause = (ms) => Buffer.alloc(ms * 32).toString("base64");
    const unfinished = synth("unfinished", "Ну в общем мне кажется что");
    const long = Array(Math.ceil(32 / (first.length * 0.02))).fill(pcm(first));
    const replay = spawnSync(
      join(voice, "venv/bin/python"),
      ["-I", "-u", "-c", worker],
      {
        cwd: voice,
        encoding: "utf8",
        timeout: 20000,
        input: [
          pause(240),
          pcm(unfinished),
          pause(1500),
          pcm(second),
          pause(2800),
          "",
          "!hold",
          pause(240),
          ...long,
          pause(3500),
          pcm(second),
          "!release",
          "",
          "!hold",
          pcm(first),
          pause(3200),
          "",
          pause(2600),
          "",
        ].join("\n"),
      },
    );
    assert.equal(replay.status, 0, replay.stderr);
    const finals = replay.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(([, event]) => event === "final");
    assert.deepEqual(
      finals.map(([generation]) => generation),
      [0, 1],
    );
    assert.match(finals[0][2], /кажется.*интересное/i);
    assert.match(finals[1][2], /ленту.*интересное/i);
    const { client, turns, partials, errors } = fixture(t);
    client.ruVoice = process.env.OPENDIVE_RU_VOICE;
    const silence = (n) => Array(n).fill(Buffer.alloc(640));
    for (const [gap, count, release] of [
      [420, 1],
      [800, 1],
      [1200, 2],
      [420, 1, true],
    ]) {
      turns.length = partials.length = 0;
      const complete = Promise.withResolvers();
      client.done = () => {
        if (turns.length === count) complete.resolve(performance.now());
      };
      client.error = complete.reject;
      await client.voiceReady();
      if (release) client.speech.speechControl("hold");
      for (const frame of [
        ...silence(12),
        ...first,
        ...silence(gap / 20),
        ...second,
      ]) {
        client.audio(frame);
        await require("node:timers/promises").setTimeout(20);
      }
      const ended = performance.now();
      if (release) client.speech.speechControl("release");
      for (const frame of silence(release ? 30 : 125)) {
        client.audio(frame);
        await require("node:timers/promises").setTimeout(20);
      }
      const elapsed = Math.round((await complete.promise) - ended);
      t.diagnostic(
        "gap " +
          gap +
          " ms, " +
          (release ? "release" : "automatic") +
          ", final after " +
          elapsed +
          " ms",
      );
      if (release) assert.ok(elapsed < 600);
      client.speech.close();
      assert.equal(turns.length, count, String(gap));
      assert.match(turns.join(" "), /ленту.*интересное/i);
      assert.ok(partials.some((text) => text && !turns.includes(text)));
      assert.deepEqual(errors, []);
    }
  },
);

test("release drains six PCM frames and never sends partial words; unmute and reset cancel the flush", (t) => {
  const { speech, turns } = fixture(t);
  const writes = [];
  speech.child.stdin.write = (line) => writes.push(line);
  const frames = (n) => {
    for (let i = 0; i < n; i++) speech.push(Buffer.alloc(640));
  };
  speech.event(0, "start", "");
  speech.event(0, "partial", "открой");
  speech.speechControl("release");
  frames(5);
  assert.equal(writes.length, 5);
  frames(1);
  assert.equal(writes.length, 7);
  assert.equal(writes.at(-1), "!release\n");
  assert.deepEqual(turns, []);
  speech.speechControl("release");
  speech.speechControl("toggle");
  frames(6);
  speech.speechControl("release");
  speech.reset();
  frames(6);
  assert.equal(writes.filter((line) => line === "!release\n").length, 1);
  assert.deepEqual(turns, []);
});

test("Russian speech overlaps frame capture but sends only the final observation", async (t) => {
  const { client, speech, errors } = fixture(t);
  const SpeechFrames = require("../app/speech-frames");
  const pending = Promise.withResolvers();
  let requests = 0,
    captures = 0;
  client.speechFrames = new SpeechFrames(
    () => 1,
    () => {
      captures++;
      return pending.promise;
    },
  );
  client.workflow = undefined;
  client.frame = (_, preview) => preview.read();
  const bodies = [];
  client.request = async (_, options) => {
    requests++;
    bodies.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: "Готово" } }] });
  };
  speech.event(0, "start", "");
  speech.event(0, "partial", "что");
  await tick();
  assert.equal(captures, 1);
  assert.equal(requests, 0);
  speech.event(0, "final", "что видно на экране");
  await tick();
  assert.equal(requests, 0);
  pending.resolve("data:image/jpeg;base64,QQ==");
  await tick();
  assert.deepEqual(errors, []);
  assert.equal(requests, 1);
  assert.deepEqual(bodies[0].messages.at(-1).content, [
    { type: "text", text: "что видно на экране" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,QQ==" } },
  ]);
});

test("cancelled hold drops the entire draft, including late worker results", (t) => {
  const { speech, turns, partials } = fixture(t);
  const writes = [];
  speech.child.stdin.write = (line) => writes.push(line);
  speech.speechControl("hold");
  speech.event(0, "start", "");
  speech.event(0, "partial", "открой");
  speech.speechControl("cancel");
  speech.event(0, "final", "открой");
  assert.deepEqual(writes, ["!hold\n", "\n"]);
  assert.equal(partials.at(-1), "");
  assert.deepEqual(turns, []);
});

test("Space change during observation sends only fresh pixels and hints with the original prompt", async (t) => {
  const { client, speech, errors } = fixture(t);
  const SpeechFrames = require("../app/speech-frames");
  let target = 42,
    reads = 0;
  client.speechFrames = new SpeechFrames(
    () => target,
    async () => "old",
  );
  client.workflow = undefined;
  const bodies = [];
  const done = Promise.withResolvers();
  client.done = () => done.resolve();
  client.frame = async (_, preview) => {
    reads++;
    return (await preview.read()) || "fresh";
  };
  client.observe = async (frame) => {
    if (frame === "old") target = 43;
    return "hint-" + frame;
  };
  client.status = (status) => {
    if (status.startsWith("Жду")) target = 42;
  };
  client.request = async (_, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: "Готово" } }] });
  };
  speech.event(0, "start", "");
  speech.event(0, "final", "что видно на экране");
  await done.promise;
  assert.deepEqual(errors, []);
  assert.equal(reads, 2);
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].messages.at(-1).content, [
    { type: "text", text: "что видно на экране" },
    { type: "text", text: "hint-fresh" },
    { type: "image_url", image_url: { url: "fresh" } },
  ]);
  assert.doesNotMatch(JSON.stringify(bodies), /hint-old/);
});
test("new speech cancels the command waiting for the original Space", async (t) => {
  const { client, speech, errors, turns } = fixture(t);
  const SpeechFrames = require("../app/speech-frames");
  let target = 42;
  client.speechFrames = new SpeechFrames(
    () => target,
    async () => "image",
  );
  speech.event(0, "start", "");
  target = 43;
  speech.event(0, "final", "открой ленту");
  await tick();
  assert.deepEqual(turns, []);
  speech.event(0, "start", "");
  speech.event(0, "final", "другая задача");
  await tick();
  assert.deepEqual(turns, ["другая задача"]);
  assert.deepEqual(errors, []);
});

test("show Phi locally, then use a fresh frame and prior goal only for an explicit tour", async (t) => {
  const { client, errors } = fixture(t);
  client.workflow = undefined;
  let calls = 0;
  client.presentPhi = async (text) => ({
    tour: text.includes("экскурсию"),
    message: "Окно Phi на экране.",
    previousGoal: "Сравни ролики",
  });
  client.frame = async (_, preview) => {
    assert.equal(preview, undefined);
    return "fresh Phi";
  };
  client.request = async (_, options) => {
    calls++;
    const content = JSON.parse(options.body).messages.at(-1).content;
    assert.match(content[1].text, /Сравни ролики/);
    assert.equal(content.at(-1).image_url.url, "fresh Phi");
    return Response.json({ choices: [{ message: { content: "Результаты" } }] });
  };
  await client.runTurn("Покажи, где ты работаешь", { spoken: true });
  assert.equal(calls, 0);
  await client.runTurn("Устрой мне экскурсию по результатам", {
    spoken: true,
    speechFrame: { check: () => true, read: assert.fail },
  });
  assert.equal(calls, 1);
  assert.deepEqual(errors, []);
});

test("feed focus can warm during speech but a correction or reset cannot send input", async (t) => {
  const { client, speech, errors } = fixture(t);
  let probes = 0;
  client.prepareFeed = () => ++probes;
  client.navigateFeed = assert.fail;
  speech.event(0, "start", "");
  speech.event(0, "partial", "следующий ролик");
  speech.event(0, "partial", "следующий ролик");
  assert.equal(probes, 1);
  speech.event(0, "final", "стоп");
  speech.event(0, "start", "");
  speech.event(0, "partial", "следующий ролик");
  speech.reset();
  speech.event(0, "final", "следующий ролик");
  await tick();
  assert.equal(probes, 2);
  assert.equal(speech.feedPreview, undefined);
  assert.deepEqual(errors, []);
});

test("Mimi starts local warmup on partial speech without sending an action", (t) => {
  const { client, speech, turns } = fixture(t);
  let count = 0;
  client.warmLive = () => count++;
  speech.event(0, "start", "");
  for (const text of ["лайв", "мимика", "ми"]) speech.event(0, "partial", text);
  assert.equal(count, 0);
  speech.event(0, "partial", "мими");
  assert.equal(count, 1);
  assert.deepEqual(turns, []);
});

test("Mimi diagnostics distinguish an interim wake word from the final transcript", async (t) => {
  const { speech, client } = fixture(t);
  const stages = [];
  client.speechTiming = (_, wake) => stages.push(wake);
  for (const text of ["открой ленту", "мими открой ленту"]) {
    speech.event(0, "start", "");
    speech.event(0, "partial", "мими");
    speech.event(0, "final", text);
    await tick();
  }
  assert.deepEqual(stages, ["partial", "final"]);
});

test("local recognition preserves wake privacy even when the final model drops the prefix", async (t) => {
  const { client, speech, turns } = fixture(t);
  client.core = { io: { enabled: () => false } };
  client.asrModel = "Qwen";
  client.asrWorker = {
    warm: async () => {},
    request: async (mode, { pcm }) => {
      assert.equal(mode, "Qwen");
      assert.equal(pcm, "sample");
      return { text: "Открой YouTube Shorts." };
    },
  };
  client.runTurn = async (text, options) =>
    turns.push([text, options.privateSpeech]);
  speech.event(0, "start", "");
  speech.event(0, "partial", "мими");
  speech.event(0, "final", "открой ютуб", "sample");
  assert.deepEqual(turns, []);
  await tick();
  assert.deepEqual(turns, [["Открой YouTube Shorts.", true]]);
});
test("reset discards delayed local speech and an unavailable engine falls back to the draft", async (t) => {
  const { client, speech, turns } = fixture(t);
  const wait = Promise.withResolvers();
  client.asrWorker = { warm: async () => {}, request: () => wait.promise };
  speech.event(0, "start", "");
  speech.event(0, "final", "первая", "pcm");
  await tick();
  speech.reset();
  wait.resolve({ text: "Первая." });
  await tick();
  assert.deepEqual(turns, []);
  client.asrWorker.request = async () => {
    throw Error("offline");
  };
  speech.event(1, "start", "");
  speech.event(1, "final", "вторая", "pcm");
  await tick();
  assert.deepEqual(turns, ["вторая"]);
});

test("GigaAM streams a private utterance and commits only its final text", async (t) => {
  const { client, turns, partials } = fixture(t);
  client.asrModel = "GigaAM";
  const speech = (client.speech = new RussianSpeech(client));
  speech.child = { stdin: { write() {} }, kill() {} };
  client.core = { io: { enabled: () => false } };
  let timing;
  client.speechTiming = (...args) => {
    timing = args;
  };
  client.runTurn = async (text, options) =>
    turns.push([text, options.privateSpeech]);
  speech.event(0, "start", "");
  speech.event(0, "partial", "Mimi, открой");
  assert.deepEqual(turns, []);
  assert.equal(partials.at(-1), "Mimi, открой");
  speech.event(0, "final", "Mimi, открой YouTube Shorts.", null, 19);
  speech.event(0, "final", "повтор", null, 19);
  await tick();
  assert.deepEqual(turns, [["Mimi, открой YouTube Shorts.", true]]);
  assert.deepEqual(timing.slice(1), ["final", "GigaAM", 19]);
});
