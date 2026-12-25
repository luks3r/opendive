const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const phi = require("../app/phi");
const { Access } = require("../app/browser");
const { modelTool } = require("../app/cua-actions");
const win = { pid: 7, window_id: 33, app_name: "Phi Browser" };
const origin = "https://example.org/";

// Exercise the exact script sent to Phi, including the page probe and
// selection checks. Provide a scrollable panel over a scrollable document.
async function fixture() {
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
    windows: [win],
    ids: [42],
    sent: [],
    tab: { targetId: "a", url: origin },
    value: "",
    controller: new AbortController(),
    panel,
    root,
  };
  const page = {
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: () => ({ overflowY: "auto" }),
    document: {
      scrollingElement: root,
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
      f.tab = { targetId: "b", url };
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
  const session = await phi.bind(desktop, win, signal, invoke);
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
