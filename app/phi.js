const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const execute = promisify(execFile);
const cli = process.env.OPENDIVE_PHI_CLI;
const enabled = process.platform === "darwin" && cli?.startsWith("/");
const matches = (name) => /^phi(?: browser)?$/i.test(name);
const hint = enabled
  ? " In visible Phi Browser bind the window as above. Read the active tab with get_browser_state. Use browser_pointer action scroll with the returned page ref and delta_y (positive down). Read again and compare the screen after each scroll. For other gestures use visible desktop controls. Stop on permission refusal."
  : "";

async function run(args, signal) {
  try {
    const { stdout } = await execute(cli, args, {
      signal,
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return stdout.trim();
  } catch {
    signal.throwIfAborted();
    throw Error(
      "Phi CLI failed. Stop and check access and page state before retrying.",
    );
  }
}

// Native window numbers and Phi window IDs are separate namespaces.
// Only accept a single ordinary window on both sides.
async function bind(desktop, win, signal, invoke = run) {
  const { pid, window_id } = win;
  const target_id = "phi-" + randomUUID();
  async function check(signal) {
    signal.throwIfAborted();
    const { windows } = await desktop.call(
      "list_windows",
      { pid, on_screen_only: true },
      signal,
    );
    const visible = windows.filter((w) => w.pid === pid && matches(w.app_name));
    if (visible.length !== 1 || visible[0].window_id !== window_id)
      throw Error("Keep one Phi window visible and bind it again.");
    const spaces = JSON.parse(await invoke(["space-list", "--json"], signal));
    const open = spaces.filter((s) => s.windowIds?.length);
    if (
      open.length !== 1 ||
      open[0].isIncognito ||
      open[0].isAgentSpace ||
      open[0].windowIds.length !== 1 ||
      !Number.isSafeInteger(open[0].windowIds[0]) ||
      open[0].windowIds[0] <= 0
    )
      throw Error("Phi needs one open, non-private user window.");
    return open[0].windowIds[0];
  }
  const id = await check(signal);
  const call = (args, sig) => invoke(["--window-id", String(id), ...args], sig);
  async function current(sig) {
    const tabs = JSON.parse(await call(["tabs", "--json"], sig));
    const active = tabs.filter((t) => t.current);
    const url = new URL(active[0]?.url);
    if (
      active.length !== 1 ||
      !active[0].targetId ||
      url.protocol !== "https:" ||
      url.username ||
      url.password
    )
      throw Error("Select a single active HTTPS tab in Phi.");
    return active[0];
  }
  const tab = await current(signal);
  const tab_id = String(tab.targetId);
  let ref;
  async function verify(sig) {
    if ((await check(sig)) !== id) throw Error("Phi window changed. Rebind.");
    const now = await current(sig);
    if (now.targetId !== tab.targetId || now.url !== tab.url)
      throw Error("Phi tab changed. Rebind.");
  }
  return {
    result: {
      target_id,
      tabs: [{ tab_id, active: true, title: tab.title, url: tab.url }],
    },
    async call(tool, args, sig) {
      const previous = ref;
      ref = undefined;
      if (args.target_id !== target_id || args.tab_id !== tab_id)
        throw Error("Bind the current Phi tab first.");
      await verify(sig);
      if (tool === "get_browser_state") {
        const map = await call(["snapshot"], sig);
        await verify(sig);
        const q = String(args.query || "").toLowerCase();
        const lines = map
          .split("\n")
          .filter((line) => line.toLowerCase().includes(q));
        ref = "page-" + randomUUID();
        return {
          target_id,
          tab_id,
          ref,
          snapshot: lines.join("\n").slice(0, 10000),
        };
      }
      if (tool !== "browser_pointer" || args.action !== "scroll")
        throw Error("Phi CLI supports snapshots and page scrolling only.");
      const dy = args.delta_y;
      if (
        !previous ||
        args.ref !== previous ||
        args.delta_x ||
        !Number.isSafeInteger(dy) ||
        !dy ||
        Math.abs(dy) > 1200
      )
        throw Error(
          "Read a fresh Phi page ref and scroll by 1–1200 vertical pixels.",
        );
      await call(["scroll", "--dy", String(dy), "--quiet"], sig);
      await verify(sig);
      return {
        dispatched: true,
        instruction: "Inspect the screen and read the tab again.",
      };
    },
  };
}

module.exports = { enabled, hint, matches, bind };
