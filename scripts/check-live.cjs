const path = require("node:path"),
  fs = require("fs"),
  assert = require("node:assert/strict");
const { LiveWorker, runLive } = require("../app/live-executor");
const base = process.argv[2];
const worker = new LiveWorker(
  path.resolve("vendor/live/venv/bin/python"),
  base
    ? path.resolve(base, "live/worker.py")
    : path.resolve("scripts/live-worker.py"),
  base
    ? path.resolve(base, "live/sdk")
    : path.resolve("vendor/live/skyduplex/src"),
);
const frame =
  "data:image/png;base64," +
  fs.readFileSync("test/fixtures/live-next.png").toString("base64");
async function run() {
  for (const mode of ["C", "B"]) {
    for (const [action, text] of [
      ["point", "покажи где Next"],
      ["hover", "наведи мышь на кнопку Next"],
      ["click", "нажми кнопку Next"],
    ]) {
      const sent = [],
        marked = [];
      const start = Date.now();
      const reports = [];
      const result = await runLive(
        { goal: text, action, point: action === "point", mode },
        {
          debug: true,
          trace: (event, data) => {
            if (event === "local.response" && data.phase === "infer")
              reports.push(data.response.details);
          },
          matches: (a, b) => a === b,
          current: () => true,
          measure: (mode, ms) => console.log(mode, ms),
          status: () => {},
          worker,
          frame: () => frame,
          fresh: () => frame,
          observe: () => {},
          mark: (s) => marked.push(s),
          send: async (s) => {
            sent.push(s);
            return true;
          },
        },
        new AbortController().signal,
      );
      console.log(mode, text, Date.now() - start, result, sent, marked);
      assert.deepEqual(reports.at(-1)?.source, [640, 384]);
      if (mode === "B") assert.ok(reports.at(-1).target && reports.at(-1).box);
      else assert.equal(reports.at(-1).normalized_xy.length, 2);
      const pointing = action === "point";
      assert.equal(marked.length, Number(pointing));
      assert.equal(sent.length, Number(!pointing));
      const s = marked[0] ?? sent[0];
      assert.equal(s.action, action === "hover" ? "move" : "click");
      assert.ok(s.x > 546 && s.x < 907 && s.y > 416 && s.y < 625);
    }
    worker.close();
  }
}
run().finally(() => worker.close());
