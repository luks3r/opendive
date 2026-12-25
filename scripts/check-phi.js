const test = require("node:test");
const assert = require("node:assert/strict");
const phi = require("../app/phi");
const { Access } = require("../app/browser");
const win = { pid: 7, window_id: 33, app_name: "Phi Browser" };

function fixture() {
  const state = { ids: [42], tab: "a", sent: [], windows: [win] };
  state.desktop = { call: async () => ({ windows: state.windows }) };
  state.run = async (args) => {
    if (args[0] === "space-list")
      return JSON.stringify([{ windowIds: state.ids }]);
    assert.deepEqual(args.slice(0, 2), ["--window-id", "42"]);
    if (args[2] === "tabs")
      return JSON.stringify([
        { current: true, targetId: state.tab, url: "https://example.org/" },
      ]);
    if (args[2] === "snapshot") return "@1 link Alpha\n@2 link Beta";
    assert.equal(args[2], "scroll");
    state.sent.push(args);
  };
  return state;
}
async function ready() {
  const f = fixture();
  f.signal = new AbortController().signal;
  const session = await phi.bind(f.desktop, win, f.signal, f.run);
  const target = { target_id: session.result.target_id, tab_id: "a" };
  const page = await session.call(
    "get_browser_state",
    { ...target, query: "beta" },
    f.signal,
  );
  assert.equal(page.snapshot, "@2 link Beta");
  f.scroll = (extra = {}) =>
    session.call(
      "browser_pointer",
      { ...target, ref: page.ref, action: "scroll", delta_y: 550, ...extra },
      f.signal,
    );
  return f;
}
test("pin the Phi window and consume the page ref once", async () => {
  const f = await ready();
  await f.scroll();
  await assert.rejects(f.scroll());
  assert.deepEqual(f.sent, [
    ["--window-id", "42", "scroll", "--dy", "550", "--quiet"],
  ]);
});
for (const [label, change] of Object.entries({
  "tab switch": { tab: "b" },
  "second window": { ids: [42, 43] },
  "native window closed": { windows: [] },
  "different Phi window": { ids: [88] },
}))
  test(label, async () => {
    const f = await ready();
    Object.assign(f, change);
    await assert.rejects(f.scroll());
    assert.equal(f.sent.length, 0);
  });
test("reject arbitrary arguments and wrong targets", async () => {
  for (const extra of [
    { delta_y: "-1; exit" },
    { tab_id: "b" },
    { action: "drag" },
  ]) {
    const f = await ready();
    await assert.rejects(f.scroll(extra));
    assert.equal(f.sent.length, 0);
  }
});
test("desktop routing stops on refusal without falling back to Cua", async (t) => {
  const f = fixture();
  t.mock.method(phi, "bind", async () => {
    throw Error("permission denied");
  });
  const old = phi.enabled;
  t.after(() => {
    phi.enabled = old;
  });
  phi.enabled = true;
  const access = new Access(f.desktop);
  const signal = new AbortController().signal;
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
