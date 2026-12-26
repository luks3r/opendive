// Exercise a private MiniCPM-o server over SSH. No screen or microphone access.
const { execFileSync } = require("node:child_process");
const { connect, init: sessionInit, packet } = require("../app/duplex");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

function samples(question, recording) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mimi-probe-"));
  const wav = path.join(dir, "question.wav");
  try {
    if (recording) {
      execFileSync("/usr/bin/afconvert", [
        "-f",
        "WAVE",
        "-d",
        "LEI16@16000",
        "-c",
        "1",
        path.resolve(recording),
        wav,
      ]);
    } else
      execFileSync("/usr/bin/say", [
        "-v",
        "Milena",
        "--data-format=LEI16@16000",
        "-o",
        wav,
        question,
      ]);
    const b = fs.readFileSync(wav);
    for (let i = 12; i + 8 <= b.length;) {
      const n = b.readUInt32LE(i + 4);
      if (
        b.toString("ascii", i, i + 4) === "data" &&
        n > 0 &&
        i + 8 + n <= b.length
      ) {
        if (n > 30 * 32000) throw Error("Use a clip up to 30 seconds");
        const pcm = new Float32Array(16000 * Math.ceil(n / 32000));
        for (let j = 0; j < n / 2; j++)
          pcm[j] = b.readInt16LE(i + 8 + 2 * j) / 32768;
        return Buffer.from(pcm.buffer);
      }
      i += 8 + n + (n % 2);
    }
    throw Error("Missing WAV data");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function probe() {
  const voice = process.argv[2] === "--voice";
  const speech = samples(
    voice
      ? "Один, два, три, четыре, пять, шесть, семь, восемь."
      : "Привет! Скажи, что написано на правой кнопке на экране?",
    voice ? process.argv[3] : undefined,
  );
  const soak = !voice && process.argv.includes("--soak");
  const second = soak
    ? samples("Теперь скажи, что написано на левой кнопке?")
    : null;
  const image = fs.readFileSync(
    path.join(__dirname, "../test/fixtures/live-next.png"),
    "base64",
  );
  const start = performance.now();
  const ws = connect(process.env.MIMI_SSH_HOST);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(Error("Timeout")),
    soak ? 180000 : 60000,
  );
  ws.on("error", (e) => controller.abort(e));
  ws.on("close", () => controller.abort(Error("Disconnected")));
  const { signal } = controller;
  const silence = Buffer.alloc(64000);
  const count = soak ? 120 : 1 + speech.length / 64000 + 8;
  let later = "",
    first,
    created,
    spoken = "",
    replies = new Set(),
    vision = false;
  try {
    const send = (data) => ws.send(JSON.stringify(data));
    await once(ws, "open", { signal });
    const ready = once(ws, "message", { signal });
    send(sessionInit);
    const init = JSON.parse((await ready)[0]);
    if (init.type !== "session.created" || init.mode !== "full_duplex")
      throw Error(JSON.stringify(init));
    created = performance.now();
    console.log("Session ready (ms)", Math.round(created - start));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      if (m.type === "session.closed") return controller.abort(Error(m.reason));
      if (!["response.output.delta", "response.done"].includes(m.type)) return;
      if (m.metrics?.vision_tokens > 0) vision = true;
      if (m.kind === "text") {
        first ??= performance.now();
        spoken += m.text;
        if (performance.now() - created >= 106000) later += m.text;
      }
      if (!replies.has(m.response_id)) {
        replies.add(m.response_id);
        if (!soak || m.kind === "text" || replies.size % 10 === 0)
          console.log(
            Math.round(performance.now() - created),
            m.kind ?? m.type,
            m.response_id.split("_").at(-1),
            Math.round(m.metrics?.wall_clock_ms),
            m.metrics?.kv_cache_length,
          );
      }
    });
    for (let i = 0; i < count; i++) {
      await delay(
        Math.max(0, created + i * 1000 - performance.now()),
        undefined,
        { signal },
      );
      const audio =
        second && i >= 106 && i < 106 + second.length / 64000
          ? second.subarray((i - 106) * 64000, (i - 105) * 64000)
          : i > 0 && i <= speech.length / 64000
            ? speech.subarray((i - 1) * 64000, i * 64000)
            : silence;
      send(
        packet(
          voice ? undefined : image,
          audio,
          process.argv.includes("--hd") ? 2 : 1,
        ),
      );
    }
    for (let n = 0; n < 50 && replies.size < count; n++)
      await delay(100, undefined, { signal });
    console.log({
      sent: count,
      replies: replies.size,
      vision,
      spoken,
      missing: Array.from({ length: count }, (_, i) => i + 1).filter(
        (n) => !replies.has(init.session_id + "_resp_" + n),
      ),
      later,
      firstTextMs: first && Math.round(first - created),
    });
    if (voice && replies.size === count) {
      if (!spoken.trim())
        console.log("MiniCPM listened without a text observation.");
      return;
    }
    if (!vision || !spoken.trim() || replies.size !== count)
      throw Error("Incomplete duplex response");
    if (
      !/next/i.test(spoken.slice(0, spoken.length - later.length)) ||
      (soak && !/back/i.test(later))
    )
      throw Error("Unexpected button label");
  } finally {
    clearTimeout(timeout);
    ws.close();
    setTimeout(() => ws.terminate(), 2000).unref();
  }
}
probe().catch((e) => {
  console.error(e.cause || e);
  process.exitCode = 1;
});
