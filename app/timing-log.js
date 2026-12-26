const fs = require("node:fs/promises");

// Persist only bounded counters and fixed categories. Never serialize the
// journal, model IDs, provider errors, window names, tool names or arguments.
const ms = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? value : undefined;
function summary(task, voice) {
  const { timing, steps } = task;
  const first = steps.find((s) => s.checkMs != null);
  return {
    at: ms(task.at),
    voice: !!voice,
    outcome: [
      "Finished",
      "Reply received",
      "Interrupted",
      "Check result",
      "Cancelled",
    ].includes(task.status)
      ? task.status
      : "other",
    elapsedMs: ms(task.elapsed),
    route: [
      "greeting",
      "planner",
      "mimi",
      "player",
      "provider",
      "cards",
      "media",
    ].includes(task.route)
      ? task.route
      : undefined,
    mediaOperation: [
      "pause",
      "resume",
      "analysis",
      "recommend",
      "cards",
    ].includes(task.mediaOperation)
      ? task.mediaOperation
      : undefined,
    wake: ["none", "partial", "final"].includes(task.wake)
      ? task.wake
      : undefined,
    liveStage: [
      "preflight",
      "phi",
      "busy",
      "desktop",
      "focus",
      "worker",
      "warm",
      "capture",
      "infer",
      "wait",
      "answer",
      "validate",
      "verify",
      "marked",
      "dispatch",
      "sent",
    ].includes(task.liveStage)
      ? task.liveStage
      : undefined,
    plannerMs: ms(task.plannerMs),
    plannerCalls: ms(task.plannerCalls),
    warmMs: ms(task.warmMs),
    verifyMs: ms(task.verifyMs),
    liveEngine: ["B", "C", "Omni"].includes(task.liveEngine)
      ? task.liveEngine
      : undefined,
    liveMs: ms(task.liveMs),
    liveCalls: ms(task.liveCalls),
    speechMs: ms(task.speechMs),
    asrMs: ms(task.asrMs),
    asrEngine: [
      "Qwen",
      "Whisper",
      "Nemotron",
      "Parakeet",
      "Zipformer",
      "GigaAM",
    ].includes(task.asrEngine)
      ? task.asrEngine
      : undefined,
    rounds: ms(timing?.rounds) ?? 0,
    prepareMs: ms(timing?.prepareMs),
    modelMs: ms(timing?.modelMs),
    pendingModelMs:
      task.requestAt == null
        ? undefined
        : ms(task.at + task.elapsed - task.requestAt),
    firstDispatchMs: ms(task.firstDispatch),
    firstAction:
      first &&
      (["press", "click", "scroll", "type"].includes(first.action)
        ? first.action
        : "other"),
    checksMs: ms(first?.checkMs),
    steps: steps.length,
    ...(steps.length
      ? {
          clicks: steps.filter((s) => s.action === "click").length,
          replans: steps.filter((s) => s.state === "Replanning").length,
          verified: steps.filter((s) => s.state === "Verified").length,
        }
      : {}),
  };
}

function timingLog(file, limit = 10_000_000) {
  const write = jsonLog(file, limit);
  return (task, voice) => write(summary(task, voice));
}
function jsonLog(file, limit = 10_000_000) {
  let queue = Promise.resolve();
  return (record) => {
    const line = Buffer.from(JSON.stringify(record) + "\n");
    queue = queue
      .then(async () => {
        const flags = fs.constants;
        const handle = await fs.open(
          file,
          flags.O_CREAT | flags.O_RDWR | flags.O_APPEND | flags.O_NOFOLLOW,
          0o600,
        );
        try {
          const { size } = await handle.stat();
          await handle.chmod(0o600);
          if (line.length > limit) return;
          if (size + line.length > limit) {
            // Compact occasionally, retaining complete recent JSONL records.
            const tail = Buffer.alloc(
              Math.min(size, Math.floor(limit * 0.9), limit - line.length),
            );
            const { bytesRead } = await handle.read(
              tail,
              0,
              tail.length,
              size - tail.length,
            );
            const cut = tail.indexOf(10);
            await handle.truncate(0);
            if (cut >= 0)
              await handle.writeFile(tail.subarray(cut + 1, bytesRead));
          }
          await handle.writeFile(line);
        } finally {
          await handle.close();
        }
      })
      .catch(() => console.warn("[OpenDive] Timing log unavailable."));
    return queue;
  };
}
module.exports = { timingLog, jsonLog, summary };
