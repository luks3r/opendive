const test = require("node:test");
const assert = require("node:assert/strict");
const { runLive, liveRequest } = require("../app/live-executor");
const click = { action: "click", x: 350, y: 450 };
function fixture(mode = "C") {
  const actions = [],
    marks = [],
    requests = [];
  const controller = new AbortController();
  const io = {
    current: () => true,
    status() {},
    measure() {},
    observe() {},
    matches: () => true,
    frame: () => "screen",
    fresh: () => "fresh",
    mark: (s) => marks.push(s),
    send: async (s) => {
      actions.push(s);
      return "Sent";
    },
    worker: {
      warm() {
        return (this.ready = Promise.resolve());
      },
      request: async (m, d) => {
        requests.push(d);
        return d.verify ? { verified: true } : { step: click };
      },
    },
  };
  return {
    io,
    marks,
    actions,
    requests,
    controller,
    run: (text = "Мими, нажми Next") =>
      runLive(liveRequest(text, null, mode), io, controller.signal),
  };
}
test("explicit mode or opted-in navigation only", () => {
  assert.equal(liveRequest("нажми Next"), undefined);
  assert.equal(liveRequest("следующий ролик", { key: "down" }, "B").mode, "B");
  assert.equal(liveRequest("Мими, следующий шортс").feed.key, "down");
});
for (const mode of ["B", "C"]) {
  test(mode + " pointing never dispatches", async () => {
    const f = fixture(mode);
    await f.run("Мими, покажи, где Next");
    assert.deepEqual(f.marks, [click]);
    assert.deepEqual(f.actions, []);
  });
  test(mode + " one command permits exactly one gesture", async () => {
    const f = fixture(mode);
    await f.run();
    assert.deepEqual(f.actions, [click]);
  });
  test(mode + " changed target prevents stale marks", async () => {
    const f = fixture(mode);
    f.io.matches = () => false;
    f.io.worker.request = async () => ({ step: click, verified: false });
    await f.run("Мими, обведи Next");
    assert.deepEqual(f.marks, []);
    assert.deepEqual(f.actions, []);
  });
}
test("wait samples again, keeps session, verifies against a fresh frame", async () => {
  const f = fixture();
  const ask = f.io.worker.request;
  let wait = true;
  f.io.worker.request = async (m, d) => {
    if (wait) {
      wait = false;
      return { wait: true };
    }
    return ask(m, d);
  };
  await f.run();
  assert.equal(f.requests[0].goal, undefined);
  assert.deepEqual(f.requests[1], { frame: "fresh", verify: true });
  assert.equal(f.actions.length, 1);
});
test("focus change and cancellation retire pending decisions", async () => {
  const f = fixture();
  f.io.worker.request = async () => {
    f.io.current = () => false;
    return { step: click };
  };
  await f.run();
  assert.deepEqual(f.actions, []);
  const g = fixture();
  g.io.worker.request = async () => {
    g.controller.abort();
    return { step: click };
  };
  await assert.rejects(g.run(), { name: "AbortError" });
  assert.deepEqual(g.actions, []);
});
test("reject unsafe keys, invalid coordinates, reversed navigation, unsolicited clicks and markup", async () => {
  for (const res of [
    { step: { action: "press", text: "up" } },
    { step: { action: "press", text: "cmd+q" } },
    { step: { ...click, x: 2000 } },
    { reply: "<｜DSML｜ calls>" },
  ]) {
    const f = fixture("B");
    f.io.worker.request = async () => res;
    const result = await f.run("Мими, следующий ролик");
    assert.doesNotMatch(result.message, /DSML/);
    assert.deepEqual(f.actions, []);
  }
  const g = fixture();
  await g.run("Мими, что на экране?");
  assert.deepEqual(g.actions, []);
});

test("Mimi is a whole wake name, shared across speech and typed commands", () => {
  for (const prefix of [
    "Мими,",
    "МИМИ",
    "ми ми",
    "Ми-ми",
    "Mimi:",
    "локально",
  ]) {
    assert.equal(liveRequest(prefix + " нажми Next").goal, "нажми Next");
  }
  for (const prefix of ["Лайв", "live", "мимика", "мимикрия"]) {
    assert.equal(liveRequest(prefix + " нажми Next"), undefined);
  }
  assert.deepEqual(liveRequest("Мими"), { greeting: true });
});

test("both local models reject arbitrary clicks in a Shorts navigation turn", async () => {
  for (const mode of ["B", "C"]) {
    const f = fixture(mode);
    await f.run("Мими, включи ка следующий шортс");
    assert.deepEqual(f.actions, []);
    const g = fixture(mode);
    g.io.worker.request = async (_, d) =>
      d.verify
        ? { verified: true }
        : { step: { action: "press", text: "down" } };
    await g.run("Мими, включи ка следующий шортс");
    assert.deepEqual(g.actions, [{ action: "press", text: "down" }]);
  }
});
for (const mode of ["B", "C"]) {
  test(
    mode + " grounding can move but never click on a hover request",
    async () => {
      const f = fixture(mode);
      await runLive(
        { mode, goal: "наведи мышь на фото", action: "hover" },
        f.io,
        f.controller.signal,
      );
      assert.deepEqual(f.actions, [{ ...click, action: "move" }]);
      assert.deepEqual(f.marks, []);
    },
  );
  test(mode + " only unresolved grounding permits escalation", async () => {
    const f = fixture(mode);
    const run = () =>
      runLive(
        { mode, goal: "open the image", action: "click" },
        f.io,
        f.controller.signal,
      );
    f.io.worker.request = async () => ({ refused: true });
    assert.equal((await run()).unresolved, undefined);
    f.io.worker.request = async () => ({ disagree: true });
    assert.equal((await run()).unresolved, true);
    assert.equal(f.actions.length, 0);
    f.io.worker.request = async () => ({ step: click, verified: true });
    f.io.send = async () => "Unconfirmed";
    assert.equal((await run()).unresolved, undefined);
  });
}

test("Omni only dispatches on fresh matching targets and maps hover to move", async () => {
  for (const match of [true, false]) {
    const f = fixture("Omni");
    f.io.matches = () => match;
    f.io.worker.warm = assert.fail;
    f.io.frame = assert.fail;
    await runLive(
      {
        mode: "Omni",
        goal: "target",
        action: "hover",
        planned: { frame: "screen", step: click },
      },
      f.io,
      f.controller.signal,
    );
    assert.deepEqual(f.actions, match ? [{ ...click, action: "move" }] : []);
  }
});

test("Omni executes keyboard and scroll on the planned frame with no further model request", async () => {
  for (const step of [
    { action: "press", text: "down" },
    { action: "scroll", x: 300, y: 700, dy: -600 },
  ]) {
    const f = fixture("Omni");
    f.io.worker.request = assert.fail;
    f.io.frame = assert.fail;
    const result = await runLive(
      { mode: "Omni", action: step.action, planned: { frame: "screen", step } },
      f.io,
      f.controller.signal,
    );
    assert.equal(result.sent, true);
    assert.deepEqual(f.actions, [step]);
  }
});

test("reserving dispatch does not invalidate speech focus, but switching windows does", async () => {
  const SpeechFrames = require("../app/speech-frames");
  for (const switchWindow of [false, true]) {
    let win = 42,
      busy = false,
      delivered = 0;
    const frames = new SpeechFrames(
      () => win,
      async () => "screen",
      undefined,
      () => !busy,
    );
    frames.start();
    const speech = frames.finish();
    const f = fixture("Omni");
    f.io.current = speech.check;
    f.io.send = async (_, beforeSend) => {
      busy = true;
      if (switchWindow) win++;
      try {
        await beforeSend();
      } catch {
        return "Skipped";
      }
      delivered++;
      return "Sent";
    };
    const result = await runLive(
      {
        mode: "Omni",
        action: "press",
        planned: {
          frame: await speech.read(),
          step: { action: "press", text: "down" },
        },
      },
      f.io,
      f.controller.signal,
    );
    assert.equal(delivered, switchWindow ? 0 : 1);
    if (switchWindow) assert.match(result.message, /не отправлен/);
    else assert.equal(result.sent, true);
    frames.capture = assert.fail;
    frames.start();
    assert.equal(frames.finish().read(), undefined);
  }
});
