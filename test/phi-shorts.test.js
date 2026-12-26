const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { setImmediate: tick } = require("node:timers/promises");
const { worker, player, batch, valid, shortId } = require("../app/phi-shorts");
const { CustomGateway } = require("../app/vercel");
const { Access } = require("../app/browser");
const url = "https://www.youtube.com/shorts/abcdefghijk";
const image = "data:image/jpeg;base64,QQ==";
const signal = new AbortController().signal;
const tabs = Array.from({ length: 5 }, (_, i) => ({
  id: String(i),
  video: "abcdefghij" + i,
}));
test("the executor accepts only structured choices and never accepts arbitrary targets", () => {
  const args = { action: "pause", scope: "recent", finish: true };
  assert.ok(valid(args));
  for (const change of [
    { action: "play" },
    { scope: "any" },
    { finish: "true" },
    { target_id: "other" },
  ])
    assert.ok(!valid({ ...args, ...change }));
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
    run: (pause, capture = false) =>
      vm.runInNewContext(
        `(${worker})(${JSON.stringify({ window: 5, space: "s", id: "t", video: "abcdefghijk", pause, capture })},${shortId},${JSON.stringify(String(player))})`,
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
  await batch("pause", access.openedShorts.ids, signal, async (req) => {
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
function planner(t, replies) {
  const requests = [],
    operations = [],
    done = [];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      arm() {},
      status() {},
      cancel() {},
      error: assert.fail,
      frame: async () => "screen",
      act: assert.fail,
      recentShorts: () => 3,
      done: (m) => done.push(m),
      shorts: async (args, sig, limit) => {
        operations.push(args);
        return batch(
          args.action,
          new Map(tabs.slice(0, 3).map((t) => [t.id, t.video])),
          sig,
          async (req) =>
            !req
              ? { tabs }
              : {
                  paused: req.pause,
                  frames: req.capture ? [{ image, time: 1 }] : [],
                },
          { limit },
        );
      },
    },
    async (_, options) => {
      requests.push(JSON.parse(options.body));
      const reply = replies.shift();
      const message =
        typeof reply === "string"
          ? { content: reply }
          : {
              role: "assistant",
              tool_calls: [
                {
                  id: String(requests.length),
                  type: "function",
                  function: {
                    name: "phi_shorts",
                    arguments: JSON.stringify(reply),
                  },
                },
              ],
            };
      return Response.json({ choices: [{ message }] });
    },
  );
  t.after(() => client.close());
  return { client, requests, operations, done };
}
test("a paraphrase uses one planner call, then a verified local reply without another inference", async (t) => {
  const cmd =
    "Слушай, пусть пока замрут те ролики, которые ты только что открыл";
  const { client, requests, operations, done } = planner(t, [
    { action: "pause", scope: "recent", finish: true },
  ]);
  await client.runTurn(cmd, { spoken: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].messages.at(-1).content[0].text, cmd);
  assert.match(
    requests[0].tools.find((t) => t.function.name === "phi_shorts").function
      .description,
    /Recent group: 3/,
  );
  assert.equal(operations.length, 1);
  assert.match(done[0], /3 из 3/);
});
test("even the old literal command cannot dispatch on its own", async (t) => {
  const { client, operations, done } = planner(t, ["Какие именно?"]);
  await client.runTurn("Поставь все шортсы на паузу", { spoken: true });
  assert.equal(operations.length, 0);
  assert.equal(done[0], "Какие именно?");
});
test("compound voice request continues from a pause to a single multimodal comparison", async (t) => {
  const { client, requests, done, operations } = planner(t, [
    { action: "pause", scope: "recent", finish: false },
    { action: "frames", scope: "recent", finish: true },
    "Сравнение",
  ]);
  await client.runTurn("Останови их и расскажи, что в кадре у каждого", {
    spoken: true,
  });
  assert.deepEqual(
    operations.map((a) => a.action),
    ["pause", "frames"],
  );
  assert.match(requests[1].messages.at(-2).content, /3 из 3/);
  const final = requests.at(-1);
  assert.equal(final.tools, undefined);
  assert.deepEqual(
    final.messages
      .at(-1)
      .content.filter((c) => c.type === "image_url")
      .map((c) => c.image_url.url),
    [image, image, image],
  );
  assert.equal(done[0], "Сравнение");
});
test("invalid arguments and a repeated action cannot widen the group", async (t) => {
  const { client, operations } = planner(t, [
    { action: "pause", scope: "bad", finish: true },
    { action: "pause", scope: "recent", finish: false },
    { action: "pause", scope: "all", finish: true },
    "Готово",
  ]);
  await client.ask("Притормози те ролики");
  assert.equal(operations.length, 1);
  assert.equal(operations[0].scope, "recent");
});
test("no video commands if the window changed or the operation exceeds the budget", async () => {
  const run = async (req) => {
    assert.equal(req, null);
    return { tabs, window: 1, space: "a" };
  };
  await assert.rejects(
    batch("pause", null, signal, run, { owner: { window: 2, space: "a" } }),
    /изменилось/,
  );
  assert.equal(
    (await batch("pause", null, signal, run, { limit: 2 })).partial,
    true,
  );
});
test("combined operation takes a still after verifying pause and saves a planning round", async (t) => {
  const r = runner();
  const result = await r.run(true, true);
  assert.equal(result.paused, true);
  assert.equal(result.frames.length, 1);
  assert.deepEqual(r.stats(), ["t", 1]);
  const { client, requests, operations } = planner(t, [
    { action: "pause_and_frames", scope: "recent", finish: true },
    "Описание",
  ]);
  await client.ask("Замри на этом моменте во всех трёх и расскажи, что видишь");
  assert.equal(operations.length, 1);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages.at(-2).content, /3 из 3/);
  assert.equal(
    requests[1].messages.at(-1).content.filter((x) => x.type === "image_url")
      .length,
    3,
  );
});
