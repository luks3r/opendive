// Explicit, local-only smoke test. Never log page text, URLs or user tab IDs.
const { join } = require("node:path");
const { Cua } = require("../app/cua");
const phi = require("../app/phi");
const { Access } = require("../app/browser");

async function main() {
  if (!process.argv.includes("--live")) {
    require("../test/phi.test");
    return;
  }
  if (!phi.cli) throw Error("Phi CLI unavailable.");
  const desktop = new Cua(
    join(__dirname, "../vendor", process.platform + "-" + process.arch),
    join(__dirname, "../packaging/cua/sunset.cua-theme"),
  );
  const access = new Access(desktop, null, undefined, () => true);
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(60000),
  ]);
  process.once("SIGINT", () => controller.abort());
  try {
    const { windows } = await desktop.call(
      "list_windows",
      { on_screen_only: true },
      signal,
    );
    const candidates = windows.filter(phi.visibleWindow);
    if (candidates.length !== 1)
      throw Error("Expected one visible Phi window.");
    const { pid, window_id } = candidates[0];
    const started = performance.now();
    const view = await access.call(
      "get_browser_state",
      { pid, window_id },
      signal,
    );
    const { target_id, tabs } = view;
    if (process.env.PHI_TEST_URL && tabs[0].url !== process.env.PHI_TEST_URL)
      throw Error("Different test page selected.");
    const ids = { target_id, tab_id: tabs[0].tab_id };
    const read = () => access.call("get_browser_state", ids, signal);
    console.log("Ready ms", Math.round(performance.now() - started));
    console.log("Visible Phi tab bound", {
      controls: view.controls.length,
      regions: view.regions.map(({ x, y, top, max }) => ({ x, y, top, max })),
    });
    if (!process.argv.includes("--scroll")) return;
    const region = view.regions.find(
      (r) =>
        r.top < r.max &&
        (!process.argv.includes("--nested") || r.name !== "page"),
    );
    if (!region) throw Error("No region with room to scroll down.");
    const beforeScroll = performance.now();
    const result = await access.call(
      "browser_pointer",
      { ...ids, action: "scroll", ref: region.ref, delta_y: 420 },
      signal,
    );
    console.log(
      "Scroll and readback ms",
      Math.round(performance.now() - beforeScroll),
    );
    const next = await read();
    if (
      !result.changed ||
      !result.regions?.some(
        (r) =>
          r.x === region.x &&
          r.y === region.y &&
          r.top > region.top &&
          r.ref !== region.ref,
      ) ||
      !next.regions.some(
        (r) =>
          r.x === region.x &&
          r.y === region.y &&
          r.name === region.name &&
          r.top > region.top,
      )
    )
      throw Error("Scroll not verified. No retry.");
    console.log("Scroll verified on a fresh read.");
  } finally {
    await access.close();
    await desktop.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
