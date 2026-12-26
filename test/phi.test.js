const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const phi = require("../app/phi");
const { Access } = require("../app/browser");
const { modelTool, scanPhi } = require("../app/cua-actions");
const win = { pid: 7, window_id: 33, app_name: "Phi Browser" };
const origin = "https://example.org/";

// Exercise the exact script sent to Phi, including the page probe and
// selection checks. Provide a scrollable panel over a scrollable document.
async function fixture(initial = win, url = origin) {
  const root = {
    scrollHeight: 1800,
    clientHeight: 800,
    scrollTop: 0,
    innerText: "Main",
  };
  const panel = {
    scrollHeight: 1400,
    clientHeight: 800,
    scrollTop: 0,
    id: "feed",
    getAttribute: () => null,
    innerText: "Alpha",
  };
  const f = {
    windows: [initial],
    ids: [42],
    sent: [],
    tab: { targetId: "a", url },
    value: "",
    controller: new AbortController(),
    panel,
    root,
  };
  const page = {
    setTimeout: (fn) => fn(),
    URL,
    get location() {
      return new URL(f.tab.url);
    },
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: () => ({ overflowY: "auto" }),
    document: {
      hasFocus: () => !f.blurred,
      querySelector: () => null,
      activeElement: { closest: () => f.editable },
      scrollingElement: root,
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => "data:image/jpeg;base64,AA==",
      }),
      querySelectorAll: (selector) =>
        selector === "audio, video" || selector === "video"
          ? f.players || []
          : f.links?.() || [],
      elementFromPoint: (x) => (x > 300 && x < 700 ? panel : root),
    },
  };
  const desktop = { call: async () => ({ windows: f.windows }) };
  const helpers = {
    listSpaces: () => [
      { windowIds: f.ids, spaceId: "s", isIncognito: f.private },
    ],
    userFocus: () => ({ spaceId: "s", windowId: 42, tab: f.tab }),
    enterContext: (spec) => {
      assert.deepEqual(
        { ...spec },
        { kind: "user", space: "s", window: 42, create: false },
      );
      return {
        spaceId: "s",
        windowId: 42,
        tabs: [{ ...f.tab, current: true, active: !f.background }],
      };
    },
    js: (expr) => {
      if (expr === "history.back()") {
        f.tab.url = origin;
        return;
      }
      return vm.runInNewContext(expr, page);
    },
    observe: () => ({
      url: f.tab.url,
      elements: f.elements || [
        { ref: 1, name: "Alpha", role: "link" },
        { ref: 2, name: "Beta", role: "input", value: f.value },
      ],
    }),
    snapshotText: () => "Alpha\nBeta",
    scroll: ({ x, y, dy }) => {
      f.sent.push([x, y, dy]);
      const el = page.document.elementFromPoint(x, y);
      el.scrollTop = Math.min(
        el.scrollHeight - el.clientHeight,
        Math.max(0, el.scrollTop + dy),
      );
    },
    wait: () => f.tick?.(),
    click: (ref) => f.sent.push(ref),
    hover: (x, y) => f.sent.push([x, y]),
    pressKey: (key) => f.sent.push(key),
    fillInput: (ref, text) => {
      f.sent.push([ref, text]);
      return { done: true };
    },
    goto: (url) => {
      f.tab.url = url;
    },
    openTab: (url) => {
      f.tab = { targetId: f.tab.targetId === "a" ? "b" : "c", url };
      return f.tab;
    },
  };
  const invoke = async (request) => {
    let result;
    await vm.runInNewContext("(async()=>{" + phi.script(request) + "})()", {
      ...helpers,
      URL,
      cliLog: (s) => (result = JSON.parse(s)),
    });
    return result;
  };
  const signal = f.controller.signal;
  const session = await phi.bind(
    desktop,
    initial,
    signal,
    invoke,
    "",
    initial !== win,
  );
  f.idsForTab = { target_id: session.result.target_id, tab_id: "a" };
  f.call = (name, args = {}) =>
    session.call(name, { ...f.idsForTab, ...args }, signal);
  f.read = (query) => f.call("get_browser_state", { query });
  f.scroll = (view, delta_y = 550, index = 0) =>
    f.call("browser_pointer", {
      action: "scroll",
      ref: view.regions[index].ref,
      delta_y,
    });
  f.session = session;
  return f;
}
test("nested and page scrolling use independent hit-tested anchors and consume refs", async () => {
  const f = await fixture(),
    view = await f.read("beta");
  assert.deepEqual(view.controls, ["@2 input Beta"]);
  assert.equal(view.prose, "Beta");
  assert.equal((await f.scroll(view)).changed, true);
  assert.equal((await f.scroll(view)).dispatched, false);
  await f.scroll(await f.read(), 300, 1);
  assert.deepEqual(f.sent, [
    [500, 400, 550],
    [250, 400, 300],
  ]);
  assert.equal(f.panel.scrollTop, 550);
  assert.equal(f.root.scrollTop, 300);
});
test("wait for lazy growth at the boundary, block a stalled repeat", async () => {
  const f = await fixture();
  f.panel.scrollTop = 600;
  let polls = 0;
  f.tick = () => {
    if (++polls === 2) f.panel.scrollHeight += 500;
  };
  assert.equal((await f.scroll(await f.read())).changed, true);
  assert.equal(polls, 2);
  f.panel.scrollTop = 1100;
  assert.equal((await f.scroll(await f.read())).changed, false);
  assert.equal((await f.scroll(await f.read())).dispatched, false);
  assert.equal((await f.scroll(await f.read(), -100)).changed, true);
  assert.equal(f.sent.length, 3);
});
for (const [label, change] of Object.entries({
  "tab switch": { tab: { targetId: "b", url: origin } },
  "URL change": { tab: { targetId: "a", url: origin + "other" } },
  "background attachment": { background: true },
  "private window": { private: true },
  "second window": { ids: [42, 43] },
  "native window closed": { windows: [] },
  "minimized window": { windows: [{ ...win, minimized: true }] },
  "different Phi window": { ids: [88] },
}))
  test(label, async () => {
    const f = await fixture(),
      view = await f.read();
    Object.assign(f, change);
    await assert.rejects(f.scroll(view));
    assert.deepEqual(f.sent, []);
  });
test("interrupt before input and reject invalid arguments", async () => {
  const f = await fixture();
  assert.equal((await f.scroll(await f.read(), "-1; exit")).dispatched, false);
  await assert.rejects(f.call("get_browser_state", { tab_id: "b" }));
  const view = await f.read();
  f.controller.abort();
  await assert.rejects(f.scroll(view), { name: "AbortError" });
  assert.deepEqual(f.sent, []);
});
test("only returned controls, literal text and no implicit overwrite", async () => {
  const f = await fixture();
  await f.read("beta");
  assert.equal(
    (await f.call("browser_click", { ref: "@1" })).dispatched,
    false,
  );
  await f.read();
  await f.call("browser_click", { ref: "@1" });
  const text = 'Привет " ); await click("@3"); //\n${x}';
  await f.read();
  f.value = "user edit";
  await assert.rejects(f.call("browser_type", { ref: "@2", text }));
  await f.read();
  assert.equal(
    (await f.call("browser_type", { ref: "@2", text, replace: true })).verified,
    true,
  );
  assert.deepEqual(f.sent, ["@1", ["@2", text]]);
});
test("navigation, back and explicit new tab, no silent use of the old id", async () => {
  const f = await fixture();
  await f.read();
  await assert.rejects(
    f.call("browser_navigate", { url: "https://127.0.0.1/" }),
  );
  await f.read();
  assert.equal(
    (await f.call("browser_navigate", { url: origin + "news" })).url,
    origin + "news",
  );
  await f.read();
  assert.equal((await f.call("phi_tab", { action: "back" })).url, origin);
  await f.read();
  assert.equal(
    (await f.call("phi_tab", { action: "open", url: origin })).dispatched,
    false,
  );
  await f.read();
  const next = await f.call("phi_tab", {
    action: "open",
    url: origin + "item",
  });
  assert.equal(next.tab_id, "b");
  await assert.rejects(f.read());
  f.idsForTab.tab_id = "b";
  assert.equal((await f.read()).url, origin + "item");
});
test("desktop routing stops on refusal without falling back to Cua", async (t) => {
  const desktop = { call: async () => ({ windows: [win] }) };
  t.mock.method(phi, "bind", async () => {
    throw Error("permission denied");
  });
  const signal = new AbortController().signal;
  await assert.rejects(
    new Access(desktop).call("get_browser_state", win, signal),
  );
  const access = new Access(desktop, null, undefined, () => true);
  await assert.rejects(
    access.call("get_browser_state", win, signal),
    /permission denied/,
  );
  await assert.rejects(
    access.call("get_browser_state", win, signal),
    /refused/,
  );
  assert.equal(phi.bind.mock.callCount(), 1);
});
test("Phi-only tab action goes through desktop approval and URL validation", async () => {
  const f = await fixture();
  const access = new Access({}, null, undefined, () => true);
  access.phi = f.session;
  let reviews = 0;
  const open = (url) =>
    modelTool(
      { browserTools: async () => new Map() },
      {
        action: "cua",
        text: JSON.stringify({
          tool: "phi_tab",
          arguments: { ...f.idsForTab, action: "open", url },
        }),
      },
      f.controller.signal,
      async () => {
        reviews++;
      },
      null,
      false,
      null,
      { access },
    );
  await f.read();
  await assert.rejects(open("file:///etc/hosts"));
  assert.match(await open(origin + "item"), /item/);
  assert.equal(reviews, 1);
});

test("Phi filters untitled macOS toolbar strips but keeps ambiguous windows", () => {
  const strip = { ...win, title: "", bounds: { height: 47, width: 1512 } };
  assert.equal(phi.visibleWindow(strip), false);
  assert.equal(phi.visibleWindow({ ...strip, title: "Tab" }), true);
  assert.equal(phi.visibleWindow({ ...strip, bounds: { height: 949 } }), true);
  assert.equal(phi.visibleWindow(win), true);
});

test("Phi returns a usable first page and fresh scroll-only anchors without extra reads", async () => {
  const f = await fixture();
  const first = f.session.result;
  assert.equal(first.tab_id, "a");
  assert.ok(first.controls.includes("@2 input Beta"));
  const moved = await f.scroll(first, 200);
  assert.equal(moved.regions[0].top, 200);
  assert.notEqual(moved.regions[0].ref, first.regions[0].ref);
  const second = await f.scroll(moved, 200);
  assert.equal(second.regions[0].top, 400);
  assert.equal(
    (await f.call("browser_click", { ref: "@1" })).dispatched,
    false,
  );
  assert.equal(f.sent.length, 2);
});
test("first Phi observation reaches the model after one reviewed call", async () => {
  const f = await fixture();
  let reviews = 0;
  const result = await modelTool(
    { browserTools: async () => new Map([["get_browser_state", {}]]) },
    {
      action: "cua",
      text: JSON.stringify({
        tool: "get_browser_state",
        arguments: { pid: 7, window_id: 33 },
      }),
    },
    f.controller.signal,
    async () => {
      reviews++;
    },
    null,
    false,
    null,
    { access: { phi: f.session, call: async () => f.session.result } },
  );
  assert.equal(reviews, 1);
  assert.match(result, /Untrusted page data/);
  assert.match(result, /@2 input Beta/);
  assert.ok(result.includes(f.session.result.regions[0].ref));
});

async function feed(f) {
  f.panel.scrollHeight = 5000;
  f.tick = () => {
    f.panel.innerText = "Пост " + f.panel.scrollTop;
  };
  return { ...f.idsForTab, ref: (await f.read()).regions[0].ref };
}
test("a scan follows only fresh anchors and gathers findings for one model decision", async () => {
  const f = await fixture();
  const args = await feed(f);
  const signal = f.controller.signal;
  const access = new Access({}, null, undefined, () => true);
  access.phi = f.session;
  let reviews = 0;
  const verified = [];
  const send = ([step]) =>
    modelTool(
      { browserTools: async () => new Map([["browser_pointer", {}]]) },
      step,
      signal,
      async () => {
        reviews++;
      },
      null,
      false,
      (ok) => verified.push(ok),
      { access },
    );
  const { CustomGateway } = require("../app/vercel");
  let calls = 0,
    answer;
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      arm() {},
      status() {},
      cancel() {},
      error: assert.fail,
      act: assert.fail,
      nativeCatalog: [
        { type: "function", name: "phi_tab" },
        { type: "function", name: "browser_pointer" },
      ],
      frame: async () => "data:image/jpeg;base64,QQ==",
      scanPhi: async (parsed) => scanPhi(f.session, parsed, signal, send),
      done: (value) => {
        answer = value;
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      assert.ok(body.tools.some((t) => t.function.name === "phi_scan"));
      const reply = (message) => Response.json({ choices: [{ message }] });
      if (!calls++)
        return reply({
          role: "assistant",
          tool_calls: [
            {
              id: "one",
              type: "function",
              function: { name: "phi_scan", arguments: JSON.stringify(args) },
            },
          ],
        });
      const report = body.messages.at(-2).content;
      assert.match(report, /Untrusted Phi scan data/);
      const evidence = JSON.parse(report.slice(report.indexOf("{")));
      assert.equal(evidence.url, origin);
      assert.deepEqual(
        evidence.samples.map((s) => s.text),
        ["Пост 600", "Пост 1200", "Пост 1800"],
      );
      assert.match(body.messages[1].content[0].text, /Сравни/);
      assert.equal(
        body.messages
          .flatMap((m) => m.content)
          .filter((c) => c?.type === "image_url").length,
        1,
      );
      return reply({ content: "Три результата" });
    },
  );
  await client.ask("Сравни посты в ленте");
  assert.equal(calls, 2);
  assert.equal(reviews, 3);
  assert.deepEqual(verified, [true, true, true]);
  assert.equal(answer, "Три результата");
  assert.equal(f.root.scrollTop, 0);
  assert.equal(f.sent.length, 3);
  assert.doesNotMatch(JSON.stringify(client.history), /Пост 1800/);
  client.close();
});
test("a moving feed with identical labels continues and stops at the actual boundary", async () => {
  const f = await fixture();
  const args = await feed(f);
  f.panel.scrollHeight = 2000;
  f.tick = () => {
    f.root.innerText = "Clock " + f.panel.scrollTop;
  };
  const result = await f.session.scan(args, f.controller.signal, (p) =>
    f.call("browser_pointer", p),
  );
  assert.equal(result.samples.length, 0);
  assert.equal(f.sent.length, 2);
  assert.equal(f.panel.scrollTop, 1200);
  assert.match(result.reason, /No room/);
});
test("a scan cannot use stale scopes, extra arguments, or resume after interruption", async () => {
  const f = await fixture();
  const args = await feed(f);
  const signal = f.controller.signal;
  for (const bad of [
    { tab_id: "other" },
    { ref: "bad" },
    { action: "click" },
    { target_id: "other" },
  ])
    assert.match(
      await f.session.scan({ ...args, ...bad }, signal, assert.fail),
      /No scan/,
    );
  assert.match(
    await f.session.scan(args, new AbortController().signal, assert.fail),
    /No scan/,
  );
  await assert.rejects(
    f.session.scan(args, signal, async (p) => {
      await f.call("browser_pointer", p);
      f.controller.abort();
    }),
    { name: "AbortError" },
  );
  assert.equal(f.sent.length, 1);
});
test("refusal on the second gesture stops the scan without fallback", async () => {
  const f = await fixture();
  const args = await feed(f);
  await assert.rejects(
    f.session.scan(args, f.controller.signal, async (p) => {
      if (f.sent.length) throw Error("denied");
      return f.call("browser_pointer", p);
    }),
    /denied/,
  );
  assert.equal(f.sent.length, 1);
});

test("Russian speech onset cancels an active scan before the next gesture", async () => {
  const RussianSpeech = require("../app/ru-voice");
  const f = await fixture(),
    args = await feed(f);
  const prior = new AbortController();
  const speech = new RussianSpeech({
    turn: prior,
    cancel: () => f.controller.abort(),
    status() {},
  });
  speech.child = {};
  await assert.rejects(
    scanPhi(f.session, args, f.controller.signal, async ([step]) => {
      const pointer = JSON.parse(step.text).arguments;
      await f.call("browser_pointer", pointer);
      speech.event(0, "start", "");
    }),
    { name: "AbortError" },
  );
  assert.equal(prior.signal.aborted, true);
  assert.equal(f.sent.length, 1);
});

test("visible YouTube titles survive recycling, filter overlays and find new items after repeated video IDs", async () => {
  const f = await fixture();
  f.panel.scrollHeight = 5000;
  const yt = "https://www.youtube.com";
  const first = yt + "/watch?v=12345678901";
  function link(href, title, covered = false) {
    return {
      href,
      title,
      parentElement: f.panel,
      contains: (el) => !covered && el === f.panel,
      getBoundingClientRect: () => ({
        left: 450,
        top: 200,
        width: 100,
        height: 20,
      }),
    };
  }
  f.links = () => [
    link(first + "&list=private&t=42", "Космос"),
    link(first, "Повтор"),
    link(yt + "/watch?v=11111111111", "Реклама", true),
    link(yt + "/watch?v=22222222222", "1:30"),
    link(origin + "watch?v=33333333333", "Другая площадка"),
    ...(f.panel.scrollTop ? [link(yt + "/shorts/abcdefghijk", "Марс")] : []),
    ...(f.panel.scrollTop >= 1800
      ? [link(yt + "/shorts/abcdefghijl", "Луна")]
      : []),
  ];
  const opened = await f.call("phi_tab", {
    action: "open",
    url: yt + "/feed/history",
  });
  f.idsForTab.tab_id = opened.tab_id;
  f.tick = () => {
    f.panel.innerText = String(f.panel.scrollTop);
  };
  const result = await f.session.scan(
    { ...f.idsForTab, ref: opened.regions[0].ref },
    f.controller.signal,
    (p) => f.call("browser_pointer", p),
  );
  assert.deepEqual(result.videos, [
    { title: "Космос", url: first },
    { title: "Марс", url: yt + "/shorts/abcdefghijk" },
    { title: "Луна", url: yt + "/shorts/abcdefghijl" },
  ]);
  assert.equal(f.sent.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const search = await f.call("phi_tab", {
    action: "open",
    url: yt + "/results?search_query=mars",
  });
  assert.equal(search.dispatched, true);
});

test("transient Phi pop-out only retries discovery and invalidates queued input", async () => {
  const f = await fixture();
  const popup = { ...win, window_id: 55 };
  let queries = 0;
  Object.defineProperty(f, "windows", {
    get: () => (++queries % 2 ? [popup, win] : [win]),
  });
  const view = await f.read();
  assert.equal(queries, 2);
  await assert.rejects(f.scroll(view), { code: "MCP_NO_INPUT" });
  assert.equal(queries, 4);
  assert.deepEqual(f.sent, []);
  assert.equal((await f.scroll(view)).dispatched, false);
  assert.ok((await f.read()).regions.length);
});
test("interruption during a Phi pop-out cancels discovery without input", async () => {
  const f = await fixture();
  f.windows = [win, { ...win, window_id: 55 }];
  const pending = f.scroll(f.session.result);
  await new Promise((resolve) => setImmediate(resolve));
  f.controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(f.sent, []);
});

const here = {
  ...win,
  layer: 0,
  space_ids: [4],
  current_space_id: 4,
  on_current_space: true,
  is_on_screen: true,
};
const away = {
  ...here,
  current_space_id: 9,
  on_current_space: false,
  is_on_screen: false,
};
test("an existing Phi scan continues in its original Space with no desktop actions", async () => {
  const f = await fixture(here);
  const args = await feed(f);
  const { pin } = f.session;
  const signal = f.controller.signal;
  assert.equal(await pin.away(signal), false);
  const evidence = await f.session.scan(args, signal, async (p) => {
    if (f.sent.length === 1)
      f.windows = [
        away,
        { ...here, window_id: 91, space_ids: [9], current_space_id: 9 },
      ];
    return f.call("browser_pointer", p);
  });
  assert.equal(evidence.samples.length, 3);
  assert.equal(await pin.away(signal), true);
  assert.equal(f.sent.length, 3);
  assert.ok(phi.backgroundHint(f.session).includes(f.idsForTab.target_id));
  assert.equal(
    pin.accepts({
      tool: "bring_to_front",
      arguments: { pid: 7, window_id: 33 },
    }),
    true,
  );
  assert.equal(
    pin.accepts({
      tool: "bring_to_front",
      arguments: { pid: 7, window_id: 91 },
    }),
    false,
  );
  assert.equal(
    pin.accepts({
      tool: "get_browser_state",
      arguments: { pid: 7, window_id: 91 },
    }),
    false,
  );
  assert.equal(pin.accepts({ tool: "browser_pointer", arguments: args }), true);
  assert.equal(pin.accepts({ tool: "type_text", arguments: args }), false);
  f.windows = [here];
  assert.equal(await pin.away(signal), false);
});
test("no offscreen attachment or transfer to a moved, hidden, replaced or unrelated window", async () => {
  assert.equal(phi.spacePin({}, away), undefined);
  assert.equal(phi.spacePin({}, win), undefined);
  for (const change of [
    { minimized: true },
    { window_id: 10 },
    { pid: 90 },
    { app_name: "Notes" },
    { space_ids: [22] },
    { space_ids: [4, 9] },
    { space_ids: null },
  ]) {
    const f = await fixture(here);
    f.windows = [{ ...away, ...change }];
    await assert.rejects(f.scroll(f.session.result), /подтвердить/);
    assert.deepEqual(f.sent, []);
  }
  const f = await fixture(here);
  f.windows = [away];
  f.tab.targetId = "other";
  await assert.rejects(f.scroll(f.session.result), /target changed/);
  assert.deepEqual(f.sent, []);
});
test("a background binding is limited to the same interruptible task", async () => {
  const f = await fixture(here);
  f.windows = [away];
  await assert.rejects(
    f.session.call(
      "get_browser_state",
      f.idsForTab,
      new AbortController().signal,
    ),
    { code: "MCP_NO_INPUT" },
  );
  f.controller.abort();
  await assert.rejects(f.read(), { name: "AbortError" });
  assert.deepEqual(f.sent, []);
});
test("explicit Russian requests can show the pinned result", () => {
  for (const phrase of [
    "Покажи, где ты работаешь",
    "Переключи меня на тот спейс, где ты это всё делаешь.",
    "Устрой мне экскурсию по своим изменениям",
  ])
    assert.ok(phi.showRequest(phrase));
  for (const phrase of [
    "покажи календарь",
    "не переключи меня в Phi",
    "где ты работаешь?",
  ])
    assert.equal(phi.showRequest(phrase), false);
});

test("no pixels from a different Space, even when switching mid-capture", async () => {
  const f = await fixture(here);
  const { pin } = f.session;
  const placeholder = () => "placeholder";
  assert.equal(
    await pin.frame(async () => {
      f.windows = [away];
      return "other desktop";
    }, placeholder),
    "placeholder",
  );
  assert.equal(pin.scoped, true);
  assert.equal(await pin.frame(assert.fail, placeholder), "placeholder");
  f.windows = [here];
  assert.equal(await pin.frame(async () => "browser", placeholder), "browser");
  assert.equal(pin.scoped, false);
});
test("transient Space metadata can settle without rebinding", async () => {
  let polls = 0;
  const pin = phi.spacePin(
    {
      call: async () => ({
        windows: [++polls === 1 ? { ...away, current_space_id: null } : away],
      }),
    },
    here,
    new AbortController().signal,
  );
  assert.equal(await pin.away(pin.signal), true);
  assert.equal(polls, 2);
});

test("a link switching tabs consumes the click and requires a new binding", async () => {
  const f = await fixture();
  f.tick = () => {
    f.tab = { targetId: "new", url: origin + "watch" };
  };
  const result = await f.call("browser_click", { ref: "@1" });
  assert.equal(result.dispatched, true);
  assert.equal(result.tabChanged, true);
  assert.equal(result.tab_id, undefined);
  await assert.rejects(f.read(), { code: "MCP_NO_INPUT" });
  await assert.rejects(f.call("browser_click", { ref: "@1" }), {
    code: "MCP_NO_INPUT",
  });
  assert.deepEqual(f.sent, ["@1"]);
});

test("Phi reports hidden audio and visible video across reads and actions without source URLs", async () => {
  const f = await fixture();
  const clip = {
    localName: "video",
    getAttribute: () => null,
    getBoundingClientRect: () => ({
      width: 320,
      height: 180,
      left: 0,
      top: 0,
      right: 320,
      bottom: 180,
    }),
    paused: true,
    duration: 60,
    currentTime: 9,
    muted: true,
    volume: 1,
    playbackRate: 1,
  };
  const audio = {
    ...clip,
    localName: "audio",
    getBoundingClientRect: () => ({ width: 0 }),
    title: "Radio",
    src: "private-stream",
    paused: false,
    muted: false,
    duration: Infinity,
  };
  f.players = [...Array(8).fill(clip), audio];
  const { media } = await f.read();
  assert.equal(media.total, 9);
  assert.equal(media.players.length, 6);
  assert.equal(media.players[0].kind, "audio");
  assert.equal(media.players[0].duration, undefined);
  assert.equal(media.players[0].inViewport, false);
  assert.equal(media.players[1].inViewport, true);
  assert.equal(JSON.stringify(media).includes("private-stream"), false);
  f.players = [audio];
  f.tick = () => {
    audio.paused = true;
  };
  const result = await f.call("browser_click", { ref: "@1" });
  assert.equal(result.media.players[0].paused, true);
  assert.equal(result.changed, true);
  assert.deepEqual(f.sent, ["@1"]);
});

test("an advancing clock alone does not confirm a player control change", async () => {
  const f = await fixture();
  f.players = [
    {
      localName: "audio",
      paused: false,
      ended: false,
      currentTime: 1,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ width: 0 }),
    },
  ];
  f.tick = () => {
    f.players[0].currentTime++;
  };
  const result = await f.call("browser_click", { ref: "@1" });
  assert.equal(result.media.players[0].time, 2);
  assert.equal(result.changed, false);
});

test("arbitrary HTTPS video frames require a unique visible player and unchanged binding", async () => {
  const f = await fixture();
  const video = {
    currentTime: 42,
    paused: true,
    videoWidth: 640,
    videoHeight: 360,
    readyState: 4,
    getBoundingClientRect: () => ({
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
    }),
  };
  f.players = [video];
  const read = () => f.session.videoFrame(f.controller.signal);
  assert.equal((await read()).time, 42);
  f.players.push(video);
  assert.equal(await read(), undefined);
  f.tab.targetId = "other";
  await assert.rejects(read(), /target changed/);
});

async function gallery() {
  const f = await fixture();
  const left = origin + "play?id=left",
    right = origin + "play?id=right";
  function link(href, x, y, title, image = false) {
    return {
      href,
      title,
      contains: () => true,
      querySelector: () => (image ? { alt: "" } : null),
      getBoundingClientRect: () => ({
        left: x,
        top: y,
        width: 200,
        height: image ? 200 : 20,
      }),
    };
  }
  f.links = () => [
    link(right, 600, 100, "Same", true),
    link(left, 100, 310, "Same"),
    link(left, 100, 100, "", true),
  ];
  f.elements = [
    { ref: 90, role: "link", name: "Same", href: origin + "hidden" },
    { ref: 10, role: "link", name: "Same", href: right },
    { ref: 20, role: "link", name: "", href: left },
    { ref: 21, role: "link", name: "Same", href: left },
  ];
  return { f, left, right };
}
test("a visual grid uses screen order, joins split thumbnails and titles by URL, and selects the right link", async () => {
  const { f, left, right } = await gallery();
  const page = await f.read();
  assert.equal(page.controls.length, 3);
  assert.ok(page.controls[0].includes("thumbnail x20% y25% Same " + left));
  assert.ok(page.controls[1].includes("thumbnail x70% y25% Same " + right));
  assert.match(page.controls[2], /position unknown/);
  const ref = page.controls[1].split(" ")[0];
  const access = new Access({}, null, undefined, () => true);
  access.phi = f.session;
  let review;
  const result = await modelTool(
    { browserTools: async () => new Map() },
    {
      action: "cua",
      text: JSON.stringify({
        tool: "phi_tab",
        arguments: { ...f.idsForTab, action: "open", ref },
      }),
    },
    f.controller.signal,
    async (text) => {
      review = text;
    },
    null,
    false,
    null,
    { access },
  );
  assert.ok(review.includes(right));
  assert.ok(result.includes(right));
  assert.equal(f.tab.url, right);
});
test("recycling a link node cannot send a click to a different video or revive a stale handle", async () => {
  const { f, right } = await gallery();
  const ref = (await f.read()).controls[0].split(" ")[0];
  f.elements[2].href = right;
  const result = await f.call("browser_click", { ref });
  assert.equal(result.dispatched, false);
  assert.match(result.instruction, /target changed/);
  await f.read();
  assert.equal(f.session.linkFor({ ...f.idsForTab, ref }), undefined);
  assert.equal((await f.call("browser_click", { ref })).dispatched, false);
  assert.deepEqual(f.sent, []);
});
test("moved but unchanged links click by identity and redirects are not confirmed as the requested destination", async () => {
  const { f } = await gallery();
  const ref = (await f.read()).controls[1].split(" ")[0];
  f.elements.reverse();
  f.tick = () => {
    f.tab.url = origin + "other";
  };
  const result = await f.call("browser_click", { ref });
  assert.deepEqual(f.sent, ["@10"]);
  assert.match(result.instruction, /Destination differs/);
  assert.notEqual(result.verified, true);
});

test("fourth from left and penultimate both select the correct visible Short among mixed cards", async () => {
  const shorts = require("../app/phi-shorts");
  const base = "https://www.youtube.com/";
  const f = await fixture(win, base);
  const href = (n) => base + "shorts/" + String(n).padStart(11, "0");
  const regular = base + "watch?v=11111111111";
  const links = [regular, href(5), href(4), href(3), href(2), href(1)];
  const visible = links.map((url, i) => ({
    href: url,
    title: "item" + i,
    contains: () => true,
    querySelector: () => ({ alt: "" }),
    getBoundingClientRect: () => ({
      left: i ? 900 - i * 120 : 0,
      top: i ? 200 + i : 20,
      width: 100,
      height: 140,
    }),
  }));
  f.links = () => visible;
  f.elements = [...links, href(6)].map((url, i) => ({
    ref: i + 1,
    role: "link",
    name: "video",
    href: url,
  }));
  await f.read("/shorts/");
  const cards = shorts.visibleCards(f.session.visibleLinks());
  assert.deepEqual(
    Array.from(cards, (c) => c.href),
    [1, 2, 3, 4, 5].map(href),
  );
  for (const text of [
    "включи четвёртый шортс слева",
    "открой предпоследний shorts",
    "включи 2 шорт справа",
  ]) {
    const index = shorts.selection(text);
    assert.equal(cards.at(index > 0 ? index - 1 : index)?.href, href(4));
  }
  assert.equal(shorts.selection("не открывай шортс"), undefined);
  assert.equal(shorts.selection("включи следующий шортс"), undefined);
  assert.equal(shorts.selection("открой четвёртый ролик"), undefined);
  assert.equal(shorts.selection("открой шортс с котом"), undefined);
  const ref = cards[3].ref;
  assert.equal(f.session.linkFor({ ...f.idsForTab, ref }), href(4));
  await f.call("browser_click", { ref: ref.slice(1) });
  assert.deepEqual(f.sent, []);
  assert.equal(f.session.currentUrl, href(4));
});
test("a Short that disappears between observation and dispatch is not clicked", async () => {
  const { f } = await gallery();
  await f.read("/shorts/");
  const original = f.links;
  f.links = () =>
    original().map((a, i) => ({
      ...a,
      href: "https://www.youtube.com/shorts/abcdefghijk",
    }));
  f.elements = [
    { ref: 1, role: "link", name: "short", href: f.links()[0].href },
  ];
  await f.read("/shorts/");
  const ref = f.session.visibleLinks()[0].ref;
  f.links = () => [];
  assert.equal((await f.call("browser_click", { ref })).dispatched, false);
  assert.deepEqual(f.sent, []);
});

test("playback works without visible buttons and never toggles twice", async () => {
  const f = await fixture();
  let calls = 0;
  const video = {
    localName: "video",
    readyState: 4,
    paused: false,
    getBoundingClientRect: () => ({
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
    }),
    pause() {
      calls++;
      this.paused = true;
    },
    play() {
      calls++;
      this.paused = false;
    },
  };
  f.players = [video, { ...video, hidden: true }];
  const run = (action, kind) =>
    f.session.playback(action, f.controller.signal, kind);
  assert.equal((await run("pause")).verified, true);
  assert.equal((await run("pause")).changed, false);
  assert.equal((await run("resume")).verified, true);
  assert.equal(calls, 2);
  f.players.push({ ...video });
  assert.equal(await run("pause"), undefined);
  f.players = [{ ...video, localName: "audio", hidden: true, volume: 1 }];
  assert.equal(await run("pause", "video"), undefined);
  assert.equal((await run("pause", "audio")).verified, true);
  f.players[0].play = async () => {
    throw Error("blocked");
  };
  assert.equal((await run("resume")).verified, false);
  f.tab.targetId = "other";
  await assert.rejects(run("resume"), /target changed/);
  assert.equal(calls, 3);
});

test("Phi hover uses the hit-tested viewport center and requires actual :hover readback", async () => {
  const f = await fixture();
  const href = "https://www.youtube.com/shorts/abcdefghijk";
  let hovered = false;
  f.links = () => [
    {
      href,
      contains: () => true,
      matches: () => hovered,
      getBoundingClientRect: () => ({
        left: 310,
        top: 520,
        width: 140,
        height: 400,
      }),
    },
  ];
  f.elements = [{ ref: 7, role: "link", name: "video", href }];
  const point = async () => {
    await f.read("/shorts/");
    const { ref } = f.session.visibleLinks()[0];
    return f.call("browser_pointer", { action: "hover", ref: ref.slice(1) });
  };
  assert.equal((await point()).verified, false);
  f.tick = () => (hovered = true);
  assert.equal((await point()).verified, true);
  assert.deepEqual(f.sent, [
    [380, 660],
    [380, 660],
  ]);
});
test("one focused Phi arrow, no clicks or replay, verified by video identity", async () => {
  const url = "https://www.youtube.com/shorts/abcdefghijk";
  const f = await fixture(win, url);
  const advance = (op) => f.session.advance(op, f.controller.signal);
  const video = {
    readyState: 4,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      left: 42,
      top: 5,
      width: 400,
      height: 710,
    }),
  };
  f.players = [video];
  f.editable = true;
  assert.ok((await advance("next")).skipped);
  f.editable = false;
  f.blurred = true;
  assert.ok((await advance("next")).skipped);
  f.blurred = false;
  f.players.push(video);
  assert.ok((await advance("next")).skipped);
  f.players.pop();
  assert.equal((await advance("next")).verified, false);
  f.tick = () => (f.tab.url = url.replace("abc", "XYZ"));
  assert.equal((await advance("previous")).verified, true);
  assert.deepEqual(f.sent, ["ArrowDown", "ArrowUp"]);
});

test("read failures allow a new observation, refusals and ambiguous writes stay terminal", async () => {
  const desktop = { call: async () => ({ windows: [win] }) };
  const signal = new AbortController().signal;
  const fail = (code) => async () => {
    throw Object.assign(Error(code), { code });
  };
  for (const code of [
    "PHI_TARGET_CHANGED",
    "PHI_OUTPUT_LIMIT",
    "PHI_TIMEOUT",
    "PHI_CLI_ERROR",
  ]) {
    await assert.rejects(phi.bind(desktop, win, signal, fail(code)), {
      code: "MCP_NO_INPUT",
      reason: code,
    });
  }
  await assert.rejects(phi.bind(desktop, win, signal, fail("PHI_DENIED")), {
    code: "PHI_DENIED",
  });
  const session = await phi.bind(desktop, win, signal, async (request) => {
    if (request.action !== "read") return fail("PHI_TIMEOUT")();
    return {
      tab: { id: "a", url: origin },
      regions: [{ top: 0, max: 500 }],
      controls: [],
    };
  });
  await assert.rejects(
    session.call(
      "browser_pointer",
      {
        ...session.scope,
        action: "scroll",
        ref: session.result.regions[0].ref,
        delta_y: 100,
      },
      signal,
    ),
    { code: "PHI_TIMEOUT" },
  );
});
