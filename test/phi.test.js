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
async function fixture(initial = win) {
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
    tab: { targetId: "a", url: origin },
    value: "",
    controller: new AbortController(),
    panel,
    root,
  };
  const page = {
    URL,
    get location() {
      return new URL(f.tab.url);
    },
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: () => ({ overflowY: "auto" }),
    document: {
      scrollingElement: root,
      querySelectorAll: () => f.links?.() || [],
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
      elements: [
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
      null,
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
  assert.equal(answer, "Три результата");
  assert.equal(f.root.scrollTop, 0);
  assert.equal(f.sent.length, 3);
  assert.doesNotMatch(JSON.stringify(client.history), /Пост 1800/);
  client.close();
});
test("unchanged feed stops a scan even when a sidebar changes", async () => {
  const f = await fixture();
  const args = await feed(f);
  f.tick = () => {
    f.root.innerText = "Clock " + f.panel.scrollTop;
  };
  const result = await f.session.scan(args, f.controller.signal, (p) =>
    f.call("browser_pointer", p),
  );
  assert.equal(result.samples.length, 0);
  assert.equal(f.sent.length, 1);
  assert.match(result.reason, /No new text/);
  assert.match(
    await f.session.scan(
      { ...args, ref: result.regions[0].ref },
      f.controller.signal,
      assert.fail,
    ),
    /No scan/,
  );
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

test("visible YouTube titles survive recycling, filter overlays and stop on repeated video IDs", async () => {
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
    { title: "Марс", url: yt + "/watch?v=abcdefghijk" },
  ]);
  assert.equal(f.sent.length, 2);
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
