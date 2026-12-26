const test = require("node:test");
const assert = require("node:assert/strict");
const Initiative = require("../app/initiative");
const { Timeline } = require("../app/recall");
const { CustomGateway } = require("../app/vercel");
const { primary, profiles } = require("../app/mimi-prompts");

function fixture() {
  const timeline = new Timeline(),
    requests = [],
    posted = [],
    events = [];
  let current = 0,
    ready = true;
  const job = new Initiative({
    scope: "window",
    ready: () => ready,
    preview: () => Buffer.alloc(24 * 16 * 4, current),
    ask: async (clip, first, signal) => {
      requests.push({ clip, first, signal });
      return "new " + requests.length;
    },
    publish: (answer) => {
      posted.push(answer);
      return true;
    },
    log: (task, event) => events.push(event),
  });
  function tick(time, level = 0, note = "", scope = "window") {
    current = level;
    timeline.append(
      scope,
      { frames: [{ image: "data:image/jpeg;base64,AQ==", age: 0 }] },
      time,
    );
    timeline.rows.at(-1).note = note;
    return job.tick(timeline, time);
  }
  return { job, requests, posted, events, tick, ready: (b) => (ready = b) };
}
test("a lead session can open once without speech, skip static scenes, then respond to visual or audio changes", async () => {
  const f = fixture();
  await f.tick(0);
  await f.tick(2000);
  assert.equal(f.requests.length, 0);
  await f.tick(3000);
  assert.deepEqual(f.posted, ["new 1"]);
  assert.equal(f.requests[0].first, true);
  assert.equal(f.requests[0].clip.ages.length, 2);
  assert.equal(f.requests[0].clip.audio, undefined);
  await f.tick(4000, 220);
  await f.tick(18000, 2);
  await f.tick(30000, 2);
  assert.equal(f.requests.length, 1);
  await f.tick(31000, 220);
  assert.equal(f.requests[1].first, false);
  await f.tick(49000, 220, "new scene note");
  await f.tick(65000, 220, "new scene note");
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[2].clip.notes, "new scene note");
});
test("interruption, window change and busy turns discard delayed comments without blocking the next task", async () => {
  for (const mode of ["speech", "window", "typing"]) {
    const f = fixture();
    let done, signal;
    f.job.ask = async (c, first, s) => {
      signal = s;
      return new Promise((resolve) => (done = resolve));
    };
    await f.tick(0);
    const request = f.tick(4000);
    if (mode === "speech") f.job.pause();
    if (mode === "window") await f.tick(5000, 10, "", "other");
    if (mode === "typing") {
      f.ready(false);
      await f.tick(5000);
    }
    assert.ok(signal.aborted);
    done("late");
    await request;
    assert.deepEqual(f.posted, []);
    assert.equal(f.events.at(-1), "initiative.cancel");
  }
});
test("silence and duplicates never create extra chat messages", async () => {
  const f = fixture();
  let i = 0;
  f.job.ask = async () => [undefined, "one", "one"][i++];
  await f.tick(0);
  await f.tick(4000);
  await f.tick(20000, 100);
  await f.tick(38000, 200);
  assert.deepEqual(f.posted, ["one"]);
});
test("Host receives history and observations without tools, and rejects tool responses", async () => {
  const calls = [];
  const replies = [
    { content: '{"comment":"Нравится?"}' },
    { content: '{"comment":null}' },
    { content: null, tool_calls: [{ id: "click" }] },
    { content: '{"comment":"<｜DSML｜ calls>"}' },
  ];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.com/v1",
      model: "test",
      preferences: "ru",
      mimiInstructions: primary(
        {},
        profiles.find((p) => p.id === "host"),
      ),
      chat: {
        history: () => [
          { role: "user", content: "люблю кино" },
          { role: "assistant", content: "да" },
        ],
      },
      act: assert.fail,
      done: assert.fail,
      status: assert.fail,
    },
    async (url, params) => {
      calls.push(JSON.parse(params.body));
      return Response.json({ choices: [{ message: replies.shift() }] });
    },
  );
  const ask = () =>
    client.comment(
      {
        notes: "голос из видео",
        content: [{ type: "image_url", image_url: { url: "screen" } }],
      },
      true,
      new AbortController().signal,
    );
  assert.equal(await ask(), "Нравится?");
  assert.equal(await ask(), undefined);
  assert.equal(await ask(), undefined);
  assert.equal(await ask(), undefined);
  for (const body of calls) {
    assert.equal(body.tools, undefined);
    assert.match(body.messages[0].content, /Ты ведёшь разговор/);
    assert.doesNotMatch(body.messages[0].content, /Host/);
    assert.ok(
      body.messages[0].content.includes(
        profiles.find((p) => p.id === "host").style,
      ),
    );
    assert.doesNotMatch(
      body.messages[0].content,
      /Работа с компьютером|жди моей реакции/,
    );
    assert.equal(body.messages[1].content, "люблю кино");
    assert.match(JSON.stringify(body.messages.at(-1)), /голос из видео/);
  }
  client.close();
});

test("lead can join counting before final without a frame, once per utterance", async () => {
  const f = fixture();
  const turn = { partial: "один", peakDb: -16 };
  f.job.speaking = () => turn;
  await f.tick(0);
  assert.equal(f.requests.length, 0);
  turn.partial = "один два";
  await f.tick(500);
  turn.partial = "один два три";
  await f.tick(18000);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.requests[0].clip.content, []);
  assert.equal(f.requests[0].clip.partial, "один два");
  assert.equal(f.requests[0].clip.micPeakDbFS, -16);
  assert.deepEqual(f.posted, ["new 1"]);
});
test("a wordless sound can prompt a comment, but a late reply cannot cross turns", async () => {
  const f = fixture();
  let turn = { text: "слышен смех" };
  f.job.speaking = () => turn;
  const response = Promise.withResolvers();
  f.job.ask = (clip) => {
    assert.equal(clip.notes, "слышен смех");
    assert.equal(clip.partial, "");
    return response.promise;
  };
  const pending = f.tick(10);
  turn = undefined;
  response.resolve("Что смешного?");
  await pending;
  assert.ok(f.events.includes("initiative.request"));
  assert.deepEqual(f.posted, []);
});
test("idle and speech share a rolling four-request budget", async () => {
  const f = fixture();
  let turn;
  f.job.speaking = () => turn;
  await f.tick(0);
  await f.tick(3000);
  for (const t of [4000, 13000, 22000, 31000, 40000, 49000]) {
    turn = { partial: "один два" };
    await f.tick(t);
  }
  assert.equal(f.requests.length, 4);
  await f.tick(63000);
  assert.equal(f.requests.length, 5);
});

test("lead can finish an ellipsis once on a static screen; interruption clears it", async () => {
  const f = fixture();
  f.job.speaking = () => undefined;
  await f.tick(0);
  f.job.replied("Пять…", 100);
  await f.tick(1100);
  assert.equal(f.requests.length, 1);
  await f.tick(2200);
  assert.equal(f.requests[1].clip.continuing, true);
  assert.deepEqual(f.requests[1].clip.content, []);
  await f.tick(4300);
  f.job.replied("Четыре...", 4400);
  f.job.pause();
  await f.tick(7000);
  assert.equal(f.requests.length, 2);
});
test("comments accept plain speech and distinguish silence from malformed markup", async (t) => {
  const answers = [
    "Четыре, три, два, один!",
    "[SILENCE]",
    '{"comment":',
    "<tool_call>test</tool_call>",
  ];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      model: "test",
      chat: { history: () => [{ role: "assistant", content: "Пять…" }] },
    },
    async (_, r) => {
      const body = JSON.parse(r.body);
      assert.match(body.messages[0].content, /закончи/);
      assert.equal(body.tools, undefined);
      return Response.json({
        choices: [{ message: { content: answers.shift() } }],
      });
    },
  );
  t.after(() => client.close());
  const ask = () =>
    client.comment(
      { content: [], continuing: true },
      false,
      new AbortController().signal,
    );
  assert.equal(await ask(), "Четыре, три, два, один!");
  for (let i = 0; i < 3; i++) assert.equal(await ask(), undefined);
});
test("an unsaved comment cannot schedule a continuation or suppress a later publication", async () => {
  const f = fixture();
  f.job.speaking = () => undefined;
  f.job.ask = async () => "Пять…";
  const publish = f.job.publish;
  f.job.publish = () => false;
  await f.tick(0);
  assert.equal(f.job.followUp, undefined);
  f.job.publish = publish;
  await f.tick(16000, 220);
  assert.deepEqual(f.posted, ["Пять…"]);
});

test("lead retains an explicit count goal for one opportunity, even without ellipsis", async () => {
  const f = fixture();
  f.job.speaking = () => undefined;
  f.job.replied(
    "Один, два, три, четыре, пять.",
    0,
    "Мими, посчитай до десяти.",
  );
  await f.tick(2100);
  assert.deepEqual(f.requests[0].clip.progress, { current: 5, target: 10 });
  assert.equal(f.job.followUp, undefined);
  f.job.replied("Десять…", 3000, "Считай до 10");
  assert.equal(f.job.followUp, undefined);
  f.job.replied("Пять…", 4000, "Подожди");
  assert.equal(f.job.followUp, undefined);
  f.job.replied("5", 5000, "count to 10");
  await f.tick(15100);
  assert.equal(f.requests.length, 1);
});
