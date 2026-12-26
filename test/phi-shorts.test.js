const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { setImmediate: tick } = require("node:timers/promises");
const { worker, player, batch, intent, shortId } = require("../app/phi-shorts");
const { CustomGateway } = require("../app/vercel");
const { Access } = require("../app/browser");
const url = "https://www.youtube.com/shorts/abcdefghijk";
const image = "data:image/jpeg;base64,QQ==";
const signal = new AbortController().signal;
const tabs = Array.from({ length: 5 }, (_, i) => ({
  id: String(i),
  video: "abcdefghij" + i,
}));
test("explicit pause and visual requests ignore unrelated or compound phrases", () => {
  assert.equal(intent("Поставь их всех на паузу."), "recent");
  assert.equal(intent("Поставь все шорты на паузу"), "pause");
  assert.equal(intent("Поставь на паузу все открытые Shorts"), "pause");
  assert.equal(intent("Сравни три открытые шортсы по кадрам"), "frames");
  assert.equal(intent("Посмотри, что происходит в этих шортсах?"), "frames");
  for (const s of [
    "Не поставь их на паузу",
    "поставь их на паузу и открой почту",
    "сравни мои фото",
    "поставь этот шортс на паузу",
  ])
    assert.equal(intent(s), undefined);
  assert.equal(shortId(url + "?feature=share"), "abcdefghijk");
  assert.equal(
    shortId(url.replace("youtube.com", "youtube.com.example.org")),
    undefined,
  );
});
function runner({
  paused = false,
  changed = false,
  privateWindow = false,
} = {}) {
  let pauses = 0,
    selected;
  const video = {
    currentTime: 0,
    paused,
    readyState: 4,
    videoWidth: 1080,
    videoHeight: 1920,
    getBoundingClientRect: () => ({
      width: 200,
      height: 400,
      left: 0,
      right: 200,
      top: 0,
      bottom: 400,
    }),
    pause() {
      this.paused = true;
      pauses++;
    },
  };
  const page = {
    location: { href: changed ? url + "x" : url },
    innerWidth: 1000,
    innerHeight: 500,
    document: {
      querySelectorAll: () => [
        video,
        { getBoundingClientRect: () => ({ width: 0, height: 0 }) },
      ],
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => image,
      }),
    },
  };
  const context = {
    userFocus: () => ({
      windowId: 5,
      spaceId: "s",
      tab: { targetId: "other" },
      isIncognito: privateWindow,
    }),
    listSpaces: () => [{ windowIds: [5], spaceId: "s" }],
    enterContext: () => ({
      windowId: 5,
      spaceId: "s",
      tabs: [{ targetId: "t", url }],
    }),
    switchTab: (id) => {
      selected = id;
      return { url };
    },
    wait: (ms) => {
      if (!video.paused) video.currentTime += ms;
    },
    js: (expr) => vm.runInNewContext(expr, page),
  };
  return {
    run: (pause) =>
      vm.runInNewContext(
        `(${worker})(${JSON.stringify({ window: 5, space: "s", id: "t", video: "abcdefghijk", pause })},${shortId},${JSON.stringify(String(player))})`,
        context,
      ),
    stats: () => [selected, pauses],
  };
}
test("a pause is idempotent and verified on the original video only", async () => {
  const r = runner();
  assert.equal((await r.run(true)).paused, true);
  assert.equal((await r.run(true)).paused, true);
  assert.deepEqual(r.stats(), ["t", 1]);
  const moved = runner({ changed: true });
  assert.equal((await moved.run(true)).paused, undefined);
  assert.equal(moved.stats()[1], 0);
  await assert.rejects(runner({ privateWindow: true }).run(true), /Ambiguous/);
});
test("video observations sample moving frames without playing, pausing or seeking", async () => {
  const r = runner();
  const result = await r.run(false);
  assert.deepEqual(
    Array.from(result.frames, (f) => f.time),
    [0, 0.8, 1.6],
  );
  assert.deepEqual(r.stats(), ["t", 0]);
  assert.equal((await runner({ paused: true }).run(false)).frames.length, 1);
});
test("three independent tabs at a time; partial outcome and cancellation stop later groups", async () => {
  let active = 0,
    peak = 0;
  const run = async (req, sig) => {
    if (!req) return { tabs };
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    sig.throwIfAborted();
    return { paused: req.id !== "2" };
  };
  const result = await batch("pause", null, signal, run);
  assert.equal(peak, 3);
  assert.match(result.message, /4 из 5/);
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(
    batch("pause", null, controller.signal, async (req) => {
      if (!req) return { tabs };
      count++;
      await tick();
      controller.abort();
      return { paused: true };
    }),
    { name: "AbortError" },
  );
  assert.equal(count, 3);
});
test("pronoun scope only includes matching tab and video IDs returned by the browser", async () => {
  const access = new Access({}, null, undefined, () => true);
  access.phi = { call: async () => ({ dispatched: true, url, tab_id: "t" }) };
  await access.call("phi_tab", { action: "open", tab_id: "old" }, signal);
  const observed = [];
  await batch("recent", access.openedShorts.ids, signal, async (req) => {
    if (!req)
      return {
        tabs: [
          ...tabs,
          { id: "t", video: "changed_id1" },
          { id: "other", video: shortId(url) },
          { id: "t", video: shortId(url) },
        ],
      };
    observed.push(req.id);
    return { paused: true };
  });
  assert.deepEqual(observed, ["t"]);
});
test("one spoken pause skips inference; three tabs use a single image request with no desktop or tools", async (t) => {
  let requests = 0;
  const done = [];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      arm() {},
      status() {},
      cancel() {},
      error: assert.fail,
      frame: assert.fail,
      act: assert.fail,
      done: (m) => done.push(m),
      shorts: (text, sig) =>
        batch(intent(text), null, sig, async (req) =>
          !req
            ? { tabs: tabs.slice(0, 3) }
            : req.pause
              ? { paused: true }
              : { frames: [{ image, time: 1 }] },
        ),
    },
    async (_, options) => {
      requests++;
      const body = JSON.parse(options.body);
      assert.equal(body.tools, undefined);
      assert.equal(
        body.messages.at(-1).content.filter((c) => c.type === "image_url")
          .length,
        3,
      );
      return Response.json({
        choices: [{ message: { content: "Сравнение" } }],
      });
    },
  );
  t.after(() => client.close());
  await client.runTurn("Поставь все шортсы на паузу", { spoken: true });
  assert.equal(requests, 0);
  assert.match(done[0], /3 из 3/);
  await client.runTurn("Сравни открытые Shorts", { spoken: true });
  assert.equal(requests, 1);
  assert.equal(done[1], "Сравнение");
});
