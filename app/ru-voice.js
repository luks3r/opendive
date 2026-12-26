const { livePrefix } = require("./live-executor");
const { feedNavigation, isStop } = require("./shortcuts");
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join, isAbsolute } = require("node:path");
const { createInterface } = require("node:readline");

// One private worker per microphone session. A reset marker travels in order
// with PCM so a result queued before Stop, review or typed input cannot act.
class RussianSpeech {
  recognize = true;
  generation = 0;
  active = false;
  constructor(client) {
    this.client = client;
    this.engine =
      require("../package.json").dialogBuild || client.asrModel === "GigaAM"
        ? "GigaAM"
        : "Zipformer";
  }
  open(dir) {
    if (!isAbsolute(dir))
      throw Error("OPENDIVE_RU_VOICE must be an absolute path.");
    const bundled = require("../package.json").dialogBuild === true;
    const giga = this.engine === "GigaAM";
    const executable = giga
      ? process.env.MIMI_PYTHON ||
        (bundled
          ? join(
              require("node:os").homedir(),
              "Library/Application Support/OpenDive Dialog/live/venv/bin/python",
            )
          : join(__dirname, "../vendor/live/venv/bin/python"))
      : join(dir, bundled ? "ru-speech" : "venv/bin/python");
    if (!isAbsolute(executable))
      throw Error("MIMI_PYTHON must be an absolute path.");
    this.executable = executable;
    this.warm();
    const child = (this.child = spawn(
      executable,
      bundled && !giga
        ? []
        : [
            "-I",
            "-u",
            "-c",
            readFileSync(join(__dirname, "ru-voice.py"), "utf8"),
          ],
      {
        cwd: dir,
        env: {
          PATH: "/usr/bin:/bin",
          HOME: require("node:os").homedir(),
          HF_HUB_OFFLINE: "1",
          MIMI_LOCAL_ASR: giga ? "GigaAM" : this.client.asrWorker ? "1" : "0",
        },
        stdio: ["pipe", "pipe", "ignore"],
      },
    ));
    const ready = Promise.withResolvers();
    this.ready = ready;
    this.timer = setTimeout(() => this.fail(), 15000);
    child.once("error", () => this.fail());
    child.once("exit", () => this.fail());
    child.stdin.on("error", () => this.fail());
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (!this.child) return;
      try {
        this.event(...JSON.parse(line));
      } catch {
        this.fail();
      }
    });
    return ready.promise;
  }
  warm() {
    const { asrWorker, asrModel } = this.client;
    if (asrWorker) asrWorker.warm(asrModel).catch(() => {});
  }
  event(generation, event, text, pcm, flushMs) {
    if (event === "ready" && this.ready) {
      clearTimeout(this.timer);
      this.ready.resolve();
      this.ready = null;
      return;
    }
    const client = this.client;
    if (generation !== this.generation || client.closed || !this.child) return;
    if (event === "start") {
      this.refining?.abort();
      this.warm();
      this.feedPreview = undefined;
      this.started = performance.now();
      this.wake = false;
      this.active = true;
      client.duplex?.begin();
      this.revision = client.voiceRevision?.();
      client.turn?.abort();
      client.cancel();
      if (client.core?.io.enabled()) client.warmPlanner?.();
      client.partial?.("");
      client.status("Listening…");
      if (!this.releaseFrames) client.speechFrames?.start();
    } else if (this.active && event === "partial") {
      client.partial?.(text);
      if (!this.wake && livePrefix.test(text.trimStart())) {
        this.wake = true;
        if (client.core) client.warmPlanner?.();
        else client.warmLive?.();
      }
      // Desktop preparation stays local. Opted-in comments cannot use tools.
      if (
        !client.core?.io.omni?.() &&
        !client.core?.io.cpm?.() &&
        client.prepareFeed &&
        !this.feedPreview &&
        (client.core || feedNavigation(text))
      )
        this.feedPreview = client.prepareFeed();
    } else if (this.active && event === "final") {
      this.active = false;
      if (client.duplex) client.duplex.speaking = false;
      this.releaseFrames = 0;
      const feedPreview = this.feedPreview;
      this.feedPreview = undefined;
      const revision = this.revision;
      this.revision = null;
      const speechFrame = client.speechFrames?.finish();
      void this.finish(
        text,
        pcm,
        { revision, speechFrame, feedPreview },
        flushMs,
      ).catch(() => {
        if (this.child && !client.closed) this.fail();
      });
    }
  }
  async finish(draft, pcm, options, flushMs) {
    const client = this.client;
    const wake = this.wake || livePrefix.test(draft.trimStart());
    const controller = (this.refining = new AbortController());
    const start = performance.now();
    let text = draft,
      engine = this.engine;
    // Preserve the immediate stop path. Never send interim audio to a provider.
    if (client.asrWorker && pcm && !isStop(draft)) {
      client.status("Распознаю речь · " + client.asrModel);
      try {
        await client.asrWorker.warm(client.asrModel);
        controller.signal.throwIfAborted();
        const reply = await client.asrWorker.request(
          client.asrModel,
          { pcm },
          controller.signal,
        );
        if (typeof reply.text === "string") {
          text = reply.text.trim();
          engine = client.asrModel;
        }
      } catch {
        // The streaming recognizer still owns a complete, local transcript.
      }
    }
    if (controller.signal.aborted || client.closed || !this.child) return;
    this.refining = null;
    if (!text) {
      client.partial?.("");
      client.done("Не удалось разобрать команду. Повторите ещё раз.");
      return;
    }
    const finalWake = livePrefix.test(text.trimStart());
    const asrMs = flushMs ?? Math.round(performance.now() - start);
    client.speechTiming?.(
      Math.round(performance.now() - this.started),
      finalWake ? "final" : wake ? "partial" : "none",
      engine,
      asrMs,
    );
    client.trace?.("speech.final", { engine, asrMs, draft, text });
    client.prepare?.();
    await client.runTurn(text, {
      ...options,
      spoken: true,
      privateSpeech:
        !!client.core && !client.core.io.cpm?.() && (wake || finalWake),
    });
  }
  async transcribeClip(audio, signal) {
    signal.throwIfAborted();
    if (
      !this.child ||
      this.engine !== "GigaAM" ||
      !audio?.length ||
      audio.length > 30 * 64000
    )
      return;
    const { execFile } = require("node:child_process");
    return new Promise((resolve) => {
      const job = execFile(
        this.executable,
        [
          "-I",
          "-u",
          "-c",
          readFileSync(join(__dirname, "ru-voice.py"), "utf8"),
          "--clip",
        ],
        {
          signal,
          timeout: 15000,
          maxBuffer: 64000,
          env: {
            PATH: "/usr/bin:/bin",
            HOME: require("node:os").homedir(),
            HF_HUB_OFFLINE: "1",
            MIMI_LOCAL_ASR: "GigaAM",
          },
        },
        (error, stdout) => {
          if (error) return resolve();
          try {
            resolve(JSON.parse(stdout));
          } catch {
            resolve();
          }
        },
      );
      job.stdin.on("error", () => {});
      job.stdin.end(audio);
    });
  }
  push(bytes) {
    if (!this.child || this.ready) return;
    const data = Buffer.from(bytes);
    if (data.length !== 640 || this.child.stdin.writableLength > 64000)
      return this.fail();
    this.client.duplex?.push(data);
    this.child.stdin.write(data.toString("base64") + "\n");
    // Flush behind 120 ms of queued microphone audio, in PCM order.
    if (this.releaseFrames && --this.releaseFrames === 0)
      this.child.stdin.write("!release\n");
  }
  speechControl(control) {
    const interrupted = this.releaseFrames > 0;
    this.releaseFrames = 0;
    if (control === "hold") {
      this.refining?.abort();
      this.child?.stdin.write("!hold\n");
    } else if (control === "release") {
      this.client.speechFrames?.pause();
      this.releaseFrames = 6;
    } else if (control === "cancel" || interrupted) {
      const active = this.active || !!this.refining;
      this.reset();
      if (active) {
        this.client.partial?.("");
        this.client.done("Отменено");
      }
    } else this.client.speechFrames?.stop();
  }
  reset() {
    this.client.duplex?.reset();
    this.refining?.abort();
    this.refining = null;
    this.client.speechFrames?.stop();
    this.releaseFrames = 0;
    this.feedPreview = undefined;
    this.generation++;
    this.active = false;
    this.revision = null;
    this.child?.stdin.write("\n");
  }
  fail() {
    if (!this.child) return;
    const starting = !!this.ready;
    this.close();
    if (!starting)
      this.client.fail(
        "Распознавание речи остановлено. Проверьте модель " +
          this.engine +
          " и длину команды.",
      );
  }
  close() {
    this.refining?.abort();
    this.client.speechFrames?.stop();
    clearTimeout(this.timer);
    this.ready?.reject(
      Error(
        this.engine === "GigaAM"
          ? "Не удалось запустить GigaAM. Проверьте локальные веса и установку MLX."
          : "Не удалось запустить локальный Zipformer. Проверьте OPENDIVE_RU_VOICE.",
      ),
    );
    this.ready = null;
    const child = this.child;
    this.child = null;
    child?.kill();
  }
}
module.exports = RussianSpeech;
