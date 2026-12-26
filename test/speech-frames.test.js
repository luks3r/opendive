const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const SpeechFrames = require("../app/speech-frames");

test("only the latest speech frame can be read once, before the freshness limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0,
    n = 0;
  t.mock.method(performance, "now", () => now);
  const frames = new SpeechFrames(
    () => 1,
    async () => ++n,
  );
  frames.start();
  await tick();
  now = 160;
  t.mock.timers.tick(160);
  await tick();
  frames.pause();
  t.mock.timers.tick(500);
  const first = frames.finish();
  assert.equal(await first.read(), 2);
  assert.equal(first.read(), undefined);
  frames.start();
  now += 180;
  assert.equal(frames.finish().read(), undefined);
});
test("an interrupted capture cannot queue or overwrite the next turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let n = 0;
  const slow = Promise.withResolvers();
  const frames = new SpeechFrames(
    () => 1,
    () => (++n === 1 ? slow.promise : Promise.resolve("new")),
  );
  frames.start();
  frames.start();
  t.mock.timers.tick(200);
  assert.equal(n, 1);
  slow.resolve("old");
  await tick();
  t.mock.timers.tick(40);
  const preview = frames.finish();
  assert.equal(await preview.read(), "new");
  frames.stop();
  assert.throws(preview.check, { name: "AbortError" });
});
test("no speculative access without a target, no fallback on failure or focus change", async () => {
  let target;
  const frames = new SpeechFrames(() => target, assert.fail);
  frames.start();
  const empty = frames.finish();
  empty.check();
  assert.equal(empty.read(), undefined);
  target = 1;
  frames.capture = async () => {
    throw Error("denied");
  };
  frames.start();
  await tick();
  assert.throws(frames.finish().check, /denied/);
  frames.capture = async () => "image";
  frames.start();
  const preview = frames.finish();
  target = 2;
  assert.equal(preview.check(), false);
  assert.equal(preview.read(), undefined);
});

test("returning from a Space mid-utterance still retires the captured frame", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let target = "display/7/42";
  const frames = new SpeechFrames(
    () => target,
    async () => "stale",
  );
  frames.start();
  await tick();
  target = undefined;
  t.mock.timers.tick(160);
  target = "display/7/42";
  const preview = frames.finish();
  assert.equal(preview.check(), false);
  assert.equal(preview.read(), undefined);
  assert.equal(await preview.wait(new AbortController().signal), true);
  assert.equal(preview.check(), true);
});
test("a second window of the same app cannot take over a waiting command", async (t) => {
  let target = "display/7/42",
    now = 0;
  t.mock.method(performance, "now", () => now);
  const frames = new SpeechFrames(
    () => target,
    async () => "stale",
  );
  frames.start();
  const preview = frames.finish();
  target = "display/7/43";
  assert.equal(preview.check(), false);
  const wait = preview.wait(new AbortController().signal);
  now = 20100;
  assert.equal(await wait, false);
  assert.equal(preview.check(), false);
});

test("Omni anchors media history to voice onset and drops it on cancellation", async () => {
  let snapshot = "prior";
  const frames = new SpeechFrames(
    () => 1,
    async () => "image",
    () => snapshot,
  );
  frames.start();
  await tick();
  snapshot = "during";
  assert.equal(frames.finish().recent, "prior");
  assert.equal(frames.finish().recent, undefined);
  frames.start();
  frames.stop();
  assert.equal(frames.finish(), undefined);
});
