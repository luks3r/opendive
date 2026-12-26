const test = require("node:test");
const assert = require("node:assert/strict");
const { sample, valid } = require("../app/media-frames");
const image = "data:image/jpeg;base64,AA==";
const region = {
  source: "region",
  x: 0,
  y: 100,
  w: 900,
  h: 900,
  count: 3,
  interval_seconds: 1,
};
const video = { source: "video", count: 3, interval_seconds: 1 };
const noop = () => {};
test("frame sampling accepts only a bounded region or the bound video", () => {
  assert.equal(valid(region, false), true);
  assert.equal(valid(video, true), true);
  assert.equal(valid(video, false), false);
  for (const patch of [
    { x: -1 },
    { w: 0 },
    { y: 101 },
    { count: 9 },
    { count: 2.5 },
    { interval_seconds: 0 },
    { interval_seconds: Infinity },
    { interval_seconds: 6, count: 7 },
    { url: "https://example.org" },
  ])
    assert.equal(valid({ ...region, ...patch }, true), false);
});
test("sampling returns ordered timestamps and stops on a paused or stalled video", async () => {
  const signal = new AbortController().signal;
  const times = [3, 4, 4];
  const result = await sample(
    video,
    signal,
    () => ({ time: times.shift(), image }),
    noop,
    noop,
  );
  assert.equal(result.captured, 2);
  assert.deepEqual(
    result.content.filter((c) => c.type === "text").map((c) => c.text),
    ["Player time 3.00s", "Player time 4.00s"],
  );
  assert.equal(
    (
      await sample(
        video,
        signal,
        () => ({ time: 0, image, paused: true }),
        noop,
        noop,
      )
    ).captured,
    1,
  );
  assert.equal(
    (await sample(video, signal, () => undefined, noop, noop)).captured,
    0,
  );
});
test("focus change or cancellation during sampling discards the batch", async () => {
  const controller = new AbortController();
  let checks = 0;
  await assert.rejects(
    sample(
      region,
      controller.signal,
      () => ({ image }),
      () => {
        if (++checks === 4) throw Error("changed");
      },
      noop,
    ),
    /changed/,
  );
  await assert.rejects(
    sample(
      region,
      controller.signal,
      () => {
        controller.abort();
        return { image };
      },
      noop,
      noop,
    ),
    { name: "AbortError" },
  );
});

test("only explicit single playback commands get direct control", () => {
  const {
    playbackIntent,
    inspection,
    playbackKind,
  } = require("../app/media-frames");
  for (const t of [
    "Поставь стрим на паузу",
    "На паузу!",
    "поставь на паузу, пожалуйста",
    "Pause the video",
  ])
    assert.equal(playbackIntent(t), "pause");
  for (const t of ["Сними с паузы", "Продолжи воспроизведение", "resume"])
    assert.equal(playbackIntent(t), "resume");
  for (const t of [
    "Сейчас пауза?",
    "поставь на паузу и закрой",
    "не ставь на паузу",
    "продолжи",
  ])
    assert.equal(playbackIntent(t), undefined);
  assert.equal(playbackKind("поставь музыку на паузу"), "audio");
  assert.equal(
    inspection(
      "Посмотри, какие видео есть, выбери то, что мне может понравиться",
    ),
    "recommend",
  );
  assert.equal(inspection("Какие видео есть? Открой третье"), undefined);
  assert.equal(inspection("проанализируй видео"), "analysis");
});
test("video cards deduplicate watch links and exclude sensitive destinations", () => {
  const { candidates } = require("../app/media-frames");
  const items = candidates(
    [
      "https://www.youtube.com/watch?v=abc45678901&t=3",
      "https://www.youtube.com/watch?v=abc45678901",
      "https://www.youtube.com/channel/foo",
      "https://example.org/play?secret=1",
      "https://example.org/play?secret=2",
      "https://private.local/a",
      "https://user:password@example.org/",
    ].map((href) => ({ href, title: "video", image: true })),
  );
  assert.equal(items.length, 3);
  assert.equal(items[0].url, "https://www.youtube.com/watch?v=abc45678901");
  assert.equal(items[1].url, undefined);
  assert.doesNotMatch(JSON.stringify(items), /secret|password/);
});
test("caption-only observations do not inflate the frame count", async () => {
  const r = await sample(
    video,
    new AbortController().signal,
    () => ({ caption: "Привет", time: 3, paused: true }),
    noop,
    noop,
  );
  assert.equal(r.captured, 0);
  assert.equal(r.captions, 1);
  assert.match(r.content[0].text, /Привет/);
});
