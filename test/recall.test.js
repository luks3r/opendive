const test = require("node:test");
const assert = require("node:assert/strict");
const { Timeline, plan } = require("../app/recall");
const frame = (age, label) => ({
  age,
  image: "data:image/jpeg;base64," + Buffer.from(label).toString("base64"),
});
const snapshot = (label) => ({
  frames: [frame(0.8, label + "1"), frame(0.2, label + "2")],
  audio: Buffer.alloc(64000, label).toString("base64"),
  ranges: [[0, 16000]],
});
test("request-time evidence survives inference delay, selects only the interval and preserves audio gaps", () => {
  const t = new Timeline();
  t.append("win", snapshot("a"), 1000);
  t.append("win", snapshot("b"), 2000);
  t.append("win", snapshot("c"), 4000);
  const a = plan(
    { seconds: 2, end_ago: 0, source: "both", count: 2 },
    4,
  ).recall;
  const before = t.select("win", a, 2000, 4000);
  assert.deepEqual(before.ages, [1800, 200]);
  assert.equal(before.audioSeconds, 2);
  assert.equal(before.audio[63999], 97);
  assert.equal(before.audio[64000], 98);
  const current = t.select("win", { ...a, anchor: "now" }, 2000, 4000);
  assert.equal(current.audioSeconds, 1);
  assert.equal(current.audio[63000], 0);
  assert.equal(current.audio[64000], 99);
  assert.deepEqual(current.ages, [800, 200]);
  assert.deepEqual(
    t.select("win", { ...a, anchor: "now", end_ago: 2 }, 2000, 4000).ages,
    [3800, 2200],
  );
});
test("recall is session and window limited, raw microphone and unsupported fields cannot be selected", () => {
  const t = new Timeline();
  t.append("win", snapshot("a"), 1000);
  const a = { seconds: 1, source: "screen" };
  for (const extra of [
    { source: "mic" },
    { seconds: 31 },
    { end_ago: -1 },
    { end_ago: 120 },
    { count: 9 },
    { count: 1.5 },
    { file: "path" },
    { anchor: "bad" },
  ])
    assert.ok(plan({ ...a, ...extra }).feedback);
  assert.ok(plan({ ...a, count: 0 }).feedback);
  assert.equal(t.select("win", plan(a).recall, 1000, 1000).audio, undefined);
  assert.equal(
    t.select("win", plan({ ...a, source: "audio" }).recall, 1000, 1000).content
      .length,
    0,
  );
  t.append("new", snapshot("b"), 2000);
  assert.equal(t.select("win", a, 2000, 2000), undefined);
  assert.equal(t.rows.length, 1);
  t.append("new", snapshot("c"), 123000);
  assert.equal(t.rows.length, 1);
  t.clear();
  assert.equal(t.bytes, 0);
  assert.equal(t.rows.length, 0);
});
test("recent MiniCPM notes stop at the request boundary and stay in the current window", () => {
  const t = new Timeline();
  for (const time of [100, 1200, 2200, 11000]) {
    t.append("win", {}, time);
    t.rows.at(-1).note = String(time) + " ";
  }
  assert.equal(t.recentNotes("win", 11000), "1200 2200 ");
  assert.equal(t.recentNotes("other", 11000), undefined);
});
