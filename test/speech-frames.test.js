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
  assert.throws(preview.check, /окно/);
});
