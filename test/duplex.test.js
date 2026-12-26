const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Observer } = require("../app/duplex");
const { setImmediate: tick } = require("node:timers/promises");

async function fixture(t, prompt) {
  const ws = new EventEmitter(),
    sent = [];
  let lost = 0;
  ws.send = (s) => sent.push(JSON.parse(s));
  ws.terminate = () => ws.emit("close");
  const observer = new Observer({ prompt, lost: () => lost++ }, () => ws);
  t.after(() => observer.close());
  const ready = observer.start();
  ws.emit("open");
  await tick();
  const emit = (m) =>
    ws.emit("message", JSON.stringify({ session_id: "a", ...m }));
  emit({ type: "session.created", mode: "full_duplex" });
  await ready;
  const text = (n, text) =>
    emit({
      type: "response.output.delta",
      kind: "text",
      text,
      response_id: "a_resp_" + n,
    });
  return { observer, ws, sent, lost: () => lost, text };
}

test("one second of mono app sound and microphone input goes only to MiniCPM", async (t) => {
  const { observer, sent } = await fixture(t);
  assert.equal(sent[0].payload.use_tts, false);
  const mic = Buffer.alloc(640);
  mic.writeInt16LE(16384, 638);
  observer.push(mic);
  const app = Buffer.alloc(64000);
  app.writeFloatLE(0.25, 63996);
  observer.tick({
    frames: [{ image: "old" }, { image: "latest" }],
    audio: app.toString("base64"),
  });
  const pcm = Buffer.from(sent[1].input.audio, "base64");
  assert.equal(pcm.length, 64000);
  assert.equal(pcm.readFloatLE(63996), 0.75);
  assert.deepEqual(sent[1].input.video_frames, ["latest"]);
  observer.tick({});
  assert.ok(Buffer.from(sent[2].input.audio, "base64").every((x) => !x));
});
test("delayed observations cannot replace a new utterance, survive stop or grow an input backlog", async (t) => {
  const { observer, text, sent, lost } = await fixture(t);
  observer.begin();
  observer.tick({});
  observer.begin();
  text(1, "old");
  observer.tick({});
  text(2, "new");
  const signal = new AbortController().signal;
  assert.equal(await observer.observation(signal), "new");
  observer.reset();
  text(2, "later");
  assert.equal(await observer.observation(signal), undefined);
  for (let i = 0; i < 8; i++) observer.tick({});
  assert.equal(lost(), 1);
  assert.equal(sent.length, 7);
});
test("disconnect while connecting rejects promptly and does not retry", async () => {
  const ws = new EventEmitter();
  ws.terminate = () => {};
  const observer = new Observer({ lost: assert.fail }, () => ws);
  const p = observer.start();
  ws.emit("close");
  await assert.rejects(p);
  assert.ok(observer.closed);
});

test("observer gets only observation instructions inside the server envelope", async (t) => {
  const { resolve } = require("../app/mimi-prompts");
  const config = resolve({
    persona: "PRIVATE",
    planner: "PLAN",
    observer: "Отмечай смену звука.",
  });
  const { sent } = await fixture(t, config.observer);
  const prompt = sent[0].payload.system_prompt;
  assert.match(
    prompt,
    /^<\|audio_end\|>Ты наблюдатель\. Отмечай смену звука\./,
  );
  assert.match(prompt, /отдельный агент.*<\|im_end\|>\n$/);
  assert.doesNotMatch(prompt, /PRIVATE|PLAN/);
});
test("HD adapts to backlog and recall retains the unmixed app channel, including pre-speech evidence", async (t) => {
  const { observer, sent, text } = await fixture(t);
  const snapshot = {
    frames: [{ image: "data:image/jpeg;base64,YQ==", age: 0.3 }],
    audio: Buffer.from(new Float32Array(16000).fill(0.25).buffer).toString(
      "base64",
    ),
    ranges: [[0, 16000]],
  };
  observer.tick(snapshot, "a");
  text(1, "before");
  observer.begin();
  observer.push(Buffer.alloc(640, 1));
  observer.tick(snapshot, "a");
  observer.tick(snapshot, "a");
  assert.deepEqual(
    sent.slice(1).map((s) => s.input.max_slice_nums),
    [1, 2, 1],
  );
  assert.equal(observer.timeline.rows[0].note, "before");
  assert.equal(observer.timeline.rows[1].audio.readFloatLE(63996), 0.25);
  assert.notEqual(
    Buffer.from(sent[2].input.audio, "base64").readFloatLE(63996),
    0.25,
  );
  observer.close();
  assert.equal(observer.timeline.rows.length, 0);
  assert.equal(observer.pending.size, 0);
});

test("focused clip comparison isolates the cue, frames and answer from live speech and timeline", async (t) => {
  const { observer, ws, sent, text } = await fixture(t);
  observer.timeline.append("a", {});
  const send = ws.send;
  ws.send = (s) => {
    send(s);
    const n = observer.sent;
    if (n === 2) text(n, "red to blue");
    ws.emit(
      "message",
      JSON.stringify({
        session_id: "a",
        response_id: "a_resp_" + n,
        type: "response.done",
      }),
    );
  };
  observer.begin();
  observer.speaking = false;
  const images = ["red", "blue"].map((name) => ({
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64," + name },
  }));
  const result = await observer.analyze(
    images,
    "a",
    new AbortController().signal,
    { cue: async () => Buffer.alloc(64000) },
  );
  assert.equal(result, "red to blue");
  assert.deepEqual(
    sent.slice(1, 3).map((p) => p.input.video_frames),
    [["red"], ["blue"]],
  );
  assert.equal(observer.latest(), "");
  assert.equal(observer.timeline.rows.length, 1);
  assert.equal(observer.timeline.rows[0].note, undefined);
  assert.equal(
    await observer.analyze(images, "b", new AbortController().signal),
    undefined,
  );
});

test("mic level is measured before app audio and cleared between utterances", async (t) => {
  const { observer, sent } = await fixture(t);
  assert.match(sent[0].payload.system_prompt, /шёпот.*крик.*смех.*мяуканье/);
  observer.begin();
  const mic = Buffer.alloc(640);
  for (let i = 0; i < 640; i += 2) mic.writeInt16LE(16384, i);
  observer.push(mic);
  observer.tick({
    audio: Buffer.from(new Float32Array(16000).fill(1).buffer).toString(
      "base64",
    ),
  });
  assert.equal(observer.turn.peakDb, -6);
  observer.begin();
  observer.push(Buffer.alloc(640));
  assert.equal(observer.turn.peakDb, undefined);
});

test("quiet app audio is lifted for CPM but remains unmixed for recognition and metering", async (t) => {
  const { observer, sent } = await fixture(t);
  const snapshot = {
    audio: Buffer.from(new Float32Array(16000).fill(0.02).buffer).toString(
      "base64",
    ),
    ranges: [[0, 16000]],
  };
  observer.tick(snapshot, "a");
  const mix = Buffer.from(sent[1].input.audio, "base64");
  assert.ok(Math.abs(mix.readFloatLE(0) - 0.08) < 0.001);
  assert.ok(
    Math.abs(observer.timeline.rows[0].audio.readFloatLE(0) - 0.02) < 0.001,
  );
  assert.deepEqual(observer.timeline.appSound("a"), {
    state: "signal",
    peakDbFS: -34,
    capturedMs: 1000,
  });
  observer.tick({}, "b");
  assert.equal(observer.timeline.appSound("a"), undefined);
  assert.equal(observer.timeline.appSound("b").state, "missing");
  observer.tick(
    { ...snapshot, audio: Buffer.alloc(64000).toString("base64") },
    "b",
  );
  assert.equal(observer.timeline.appSound("b").state, "quiet");
});
test("replay sends the cue before unmixed audio, synchronizes frames and isolates model text", async (t) => {
  const { observer, ws, sent, text } = await fixture(t);
  observer.timeline.append("a", {});
  const send = ws.send;
  ws.send = (s) => {
    send(s);
    if (observer.sent === 3) text(3, "поезд");
    ws.emit(
      "message",
      JSON.stringify({
        session_id: "a",
        response_id: "a_resp_" + observer.sent,
        type: "response.done",
      }),
    );
  };
  const audio = Buffer.alloc(128000);
  audio.writeFloatLE(0.25, 0);
  audio.writeFloatLE(-0.5, 64000);
  const images = ["first", "second"].map((x) => ({
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64," + x },
  }));
  const result = await observer.analyze(
    images,
    "a",
    new AbortController().signal,
    {
      clip: { audio, ages: [3500, 2500], endAgoMs: 2000 },
      cue: async (media) => {
        assert.equal(media, "speech");
        return Buffer.alloc(64000);
      },
    },
  );
  assert.equal(result, "поезд");
  assert.deepEqual(
    sent.slice(2, 4).map((s) => s.input.video_frames),
    [["first"], ["second"]],
  );
  assert.deepEqual(
    sent
      .slice(1, 5)
      .map((s) => Buffer.from(s.input.audio, "base64").readFloatLE()),
    [0, 0.25, -0.5, 0],
  );
  assert.equal(observer.timeline.rows[0].note, undefined);
});

test("duplex requires a configured SSH alias and rejects options, URLs and shell syntax before spawn", () => {
  const { validHost, connect } = require("../app/duplex");
  for (const bad of [
    undefined,
    null,
    {},
    "",
    "-Ffile",
    "a b",
    "a\n",
    "ssh://host",
    "x@y",
    "a;echo",
    "a".repeat(254),
  ]) {
    assert.equal(validHost(bad), false);
    assert.throws(() => connect(bad), /SSH host alias/);
  }
  assert.equal(validHost("observer-1.example.org"), true);
});
