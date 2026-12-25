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
  }
  open(dir) {
    if (!isAbsolute(dir))
      throw Error("OPENDIVE_RU_VOICE must be an absolute path.");
    const bundled = require("../package.json").dialogBuild === true;
    const child = (this.child = spawn(
      join(dir, bundled ? "ru-speech" : "venv/bin/python"),
      bundled
        ? []
        : [
            "-I",
            "-u",
            "-c",
            readFileSync(join(__dirname, "ru-voice.py"), "utf8"),
          ],
      {
        cwd: dir,
        env: { PATH: "/usr/bin:/bin" },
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
  event(generation, event, text) {
    if (event === "ready" && this.ready) {
      clearTimeout(this.timer);
      this.ready.resolve();
      this.ready = null;
      return;
    }
    const client = this.client;
    if (generation !== this.generation || client.closed || !this.child) return;
    if (event === "start") {
      this.active = true;
      this.revision = client.voiceRevision?.();
      client.turn?.abort();
      client.cancel();
      client.partial?.("");
      client.status("Listening…");
      if (!this.releaseFrames) client.speechFrames?.start();
    } else if (this.active && event === "partial") {
      client.partial?.(text);
    } else if (this.active && event === "final") {
      this.active = false;
      this.releaseFrames = 0;
      const revision = this.revision;
      this.revision = null;
      const speechFrame = client.speechFrames?.finish();
      if (!text) {
        client.partial?.("");
        client.done("Не удалось разобрать команду. Повторите ещё раз.");
        return;
      }
      client.prepare?.();
      void client.runTurn(text, { spoken: true, revision, speechFrame });
    }
  }
  push(bytes) {
    if (!this.child || this.ready) return;
    const data = Buffer.from(bytes);
    if (data.length !== 640 || this.child.stdin.writableLength > 64000)
      return this.fail();
    this.child.stdin.write(data.toString("base64") + "\n");
    // Flush behind 120 ms of queued microphone audio, in PCM order.
    if (this.releaseFrames && --this.releaseFrames === 0)
      this.child.stdin.write("!release\n");
  }
  speechControl(control) {
    const interrupted = this.releaseFrames > 0;
    this.releaseFrames = 0;
    if (control === "hold") {
      this.child?.stdin.write("!hold\n");
    } else if (control === "release") {
      this.client.speechFrames?.pause();
      this.releaseFrames = 6;
    } else if (control === "cancel" || interrupted) {
      const active = this.active;
      this.reset();
      if (active) {
        this.client.partial?.("");
        this.client.done("Отменено");
      }
    } else this.client.speechFrames?.stop();
  }
  reset() {
    this.client.speechFrames?.stop();
    this.releaseFrames = 0;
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
        "Распознавание речи остановлено. Проверьте локальный Zipformer и длину команды.",
      );
  }
  close() {
    this.client.speechFrames?.stop();
    clearTimeout(this.timer);
    this.ready?.reject(
      Error(
        "Не удалось запустить локальный Zipformer. Проверьте OPENDIVE_RU_VOICE.",
      ),
    );
    this.ready = null;
    const child = this.child;
    this.child = null;
    child?.kill();
  }
}
module.exports = RussianSpeech;
