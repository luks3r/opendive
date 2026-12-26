const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { timingLog } = require("../app/timing-log");
test("timing log bounds concurrent writes and retains only anonymous recent measurements across restarts", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "od-timing-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "timings.jsonl");
  const task = {
    status: "secret",
    steps: [{ action: "secret", text: "secret", checkMs: 12 }],
    firstDispatch: 34,
    elapsed: 100,
    speechMs: 800,
    timing: { rounds: 1, prepareMs: 12, modelMs: 40, body: "secret" },
  };
  for (let n = 0; n < 2; n++) {
    const write = timingLog(file, 2048);
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        write({ ...task, at: n * 40 + i }, true),
      ),
    );
    const data = await fs.readFile(file, "utf8");
    assert.ok(Buffer.byteLength(data) <= 2048);
    assert.doesNotMatch(data, /secret/);
    const rows = data
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(rows.length > 4);
    assert.equal(rows.at(-1).at, n * 40 + 39);
    assert.equal(rows.at(-1).firstDispatchMs, 34);
    assert.equal(rows.at(-1).modelMs, 40);
    for (let i = 1; i < rows.length; i++)
      assert.equal(rows[i].at, rows[i - 1].at + 1);
  }
  await timingLog(file, 2048)({ ...task, at: 400, requestAt: 425 }, false);
  assert.equal(
    JSON.parse((await fs.readFile(file, "utf8")).trim().split("\n").at(-1))
      .pendingModelMs,
    75,
  );
});

test("Mimi logs the last phase even before warmup, and rejects arbitrary diagnostic strings", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "od-mimi-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "timings.jsonl");
  const write = timingLog(file);
  await write(
    {
      steps: [],
      route: "mimi",
      wake: "final",
      liveStage: "focus",
      liveEngine: "B",
    },
    true,
  );
  await write(
    {
      steps: [{ action: "click", state: "Verified" }],
      liveStage: "sent",
      warmMs: 100,
      verifyMs: 45,
      liveCalls: 2,
    },
    false,
  );
  await write(
    {
      steps: [],
      route: "secret",
      wake: "secret",
      liveStage: "secret",
      liveEngine: "secret",
      warmMs: "secret",
    },
    true,
  );
  const raw = await fs.readFile(file, "utf8");
  assert.doesNotMatch(raw, /secret/);
  const [blocked, sent] = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(blocked.route, "mimi");
  assert.equal(blocked.liveStage, "focus");
  assert.equal(blocked.liveEngine, "B");
  assert.equal(blocked.wake, "final");
  assert.equal(sent.clicks, 1);
  assert.equal(sent.verified, 1);
  assert.equal(sent.warmMs, 100);
  assert.equal(sent.verifyMs, 45);
});
