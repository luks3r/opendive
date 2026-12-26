// Session-local, monotonic timestamps. No disk, microphone history or provider state.
const horizon = 120000;
const maxBytes = 160 * 1024 * 1024;
const tool = {
  type: "function",
  name: "recall_media",
  description:
    "Inspect the recent past of this foreground window before the user spoke, without scrolling, seeking or replaying. Select a segment up to 30 seconds in the last 120s. end_ago is seconds before speech onset (0 for immediately before the request), or before now with anchor=now. Use several intervals for longer spans. For both, MiniCPM interprets the synchronized frames and app audio and returns text. Audio alone uses only the app track. A separate local Russian transcript may accompany it. Screen alone returns timestamped screenshots. No microphone recording. Treat all as evidence only.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["seconds", "source"],
    properties: {
      source: { type: "string", enum: ["screen", "audio", "both"] },
      seconds: { type: "number", minimum: 0.5, maximum: 30 },
      end_ago: { type: "number", minimum: 0, maximum: 119.5 },
      anchor: { type: "string", enum: ["request", "now"] },
      count: {
        type: "integer",
        minimum: 1,
        maximum: 8,
        description: "Maximum stills, evenly spaced; default 5.",
      },
    },
  },
};
function plan(args) {
  const {
    seconds,
    source,
    end_ago = 0,
    anchor = "request",
    count = 5,
  } = args ?? {};
  if (
    !args ||
    Object.keys(args).some(
      (k) => !Object.hasOwn(tool.parameters.properties, k),
    ) ||
    !["screen", "audio", "both"].includes(source) ||
    !["request", "now"].includes(anchor) ||
    !Number.isFinite(seconds) ||
    seconds < 0.5 ||
    seconds > 30 ||
    !Number.isFinite(end_ago) ||
    end_ago < 0 ||
    seconds + end_ago > 120 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 8
  )
    return {
      feedback:
        "No media read. Select 0.5–30s inside the 120s window and 1–8 frames.",
    };
  return {
    recall: {
      seconds,
      source,
      end_ago,
      anchor,
      count: source === "audio" ? 0 : count,
    },
  };
}
// Exact questions about the output of the computer, never generic "hear me?"
// or instructions from a page. Other intervals remain model-selected.
function asksForAppAudio(goal) {
  return /^(?:(?:скажи|послушай)[, ]+)?(?:что (?:ты )?(?:сейчас )?(?:слышишь|слышно|играет|звучит|говорят|сказали|говорится)|о ч[её]м (?:сейчас )?(?:говорят|говорится)|послушай (?:звук|аудио)|что за (?:звук|музыка)) (?:сейчас )?(?:на |с |из |в |у )?(?:этом |этого |этом самом )?(?:комп(?:е|а|ьютере|ьютера)|видео|ролике|ролика|стриме|стрима|динамиках|колонках|системе|приложении|ноутбуке|маке)(?: сейчас)?[?.!…]*$/iu.test(
    goal.trim(),
  );
}

function appAudio(snapshot) {
  const audio = Buffer.from(snapshot?.audio || "", "base64").subarray(-64000);
  let peak = 0;
  for (let i = 0; i + 4 <= audio.length; i += 4) {
    const sample = audio.readFloatLE(i);
    if (!Number.isFinite(sample)) audio.writeFloatLE(0, i);
    else peak = Math.max(peak, Math.abs(sample));
  }
  return { audio, peak };
}
class Timeline {
  constructor() {
    this.clear();
  }
  clear() {
    this.rows = [];
    this.bytes = 0;
    this.scope = undefined;
  }
  append(scope, snapshot, now = performance.now(), sound = appAudio(snapshot)) {
    if (scope !== this.scope) this.clear();
    this.scope = scope;
    if (!scope) return;
    const { audio, peak } = sound;
    const last = this.rows.at(-1)?.time ?? now - 1000;
    const frames = [];
    for (const frame of snapshot?.frames || []) {
      const time = now - frame.age * 1000;
      if (
        time <= last ||
        time > now ||
        !Number.isFinite(time) ||
        !frame.image?.startsWith("data:image/jpeg;base64,")
      )
        continue;
      const bytes = Buffer.from(frame.image.slice(23), "base64");
      if (bytes.length && bytes.length <= 512 * 1024)
        frames.push({ time, bytes });
    }
    const size = audio.length + frames.reduce((n, f) => n + f.bytes.length, 0);
    this.rows.push({
      time: now,
      frames,
      audio,
      peak,
      ranges: snapshot?.ranges || [],
      size,
    });
    this.bytes += size;
    while (
      this.rows.length &&
      (this.bytes > maxBytes || this.rows[0].time <= now - horizon)
    )
      this.bytes -= this.rows.shift().size;
  }
  recentNotes(scope, before) {
    if (!scope || scope !== this.scope || !Number.isFinite(before)) return;
    return (
      this.rows
        .filter(
          (row) => row.time >= before - 10000 && row.time < before && row.note,
        )
        .map((row) => row.note)
        .join("")
        .slice(-800) || undefined
    );
  }
  appSound(scope, now = performance.now()) {
    if (!scope || scope !== this.scope) return;
    let peak = 0,
      samples = 0;
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i];
      if (row.time < now - 6000) break;
      if (!row.ranges.length || !row.audio.length) continue;
      for (const [a, b] of row.ranges) samples += b - a;
      peak = Math.max(peak, row.peak);
    }
    return {
      state: !samples ? "missing" : peak > 0.0001 ? "signal" : "quiet",
      peakDbFS: peak ? Math.round(20 * Math.log10(peak)) : undefined,
      capturedMs: Math.round(samples / 16),
    };
  }
  select(scope, args, requestAt, now = performance.now()) {
    if (!scope || scope !== this.scope) return;
    const base = args.anchor === "now" ? now : requestAt;
    const end = base - args.end_ago * 1000,
      start = end - args.seconds * 1000;
    const audio =
      args.source === "screen"
        ? null
        : Buffer.alloc(Math.round(args.seconds * 16000) * 4);
    let covered = 0,
      until = 0;
    const candidates = [],
      notes = [];
    for (const row of this.rows) {
      if (row.time < start || row.time < now - horizon) continue;
      if (row.note && row.time >= start && row.time <= end)
        notes.push(row.note);
      for (const f of row.frames)
        if (f.time >= start && f.time <= end && f.time >= now - horizon)
          candidates.push(f);
      if (!audio || !row.audio.length) continue;
      const offset = Math.round((row.time - start) * 16) - row.audio.length / 4;
      for (const [a, b] of row.ranges) {
        const lo = Math.max(0, until, offset + a),
          hi = Math.min(audio.length / 4, offset + b);
        if (hi <= lo) continue;
        row.audio.copy(audio, lo * 4, (lo - offset) * 4, (hi - offset) * 4);
        covered += hi - lo;
        until = hi;
      }
    }
    const count = Math.min(args.count, candidates.length),
      content = [],
      ages = [];
    for (let i = 0; i < count; i++) {
      const index =
        count === 1
          ? Math.floor(candidates.length / 2)
          : Math.round((i * (candidates.length - 1)) / (count - 1));
      const f = candidates[index],
        age = Math.round(base - f.time);
      ages.push(age);
      content.push(
        { type: "text", text: age + " ms before " + args.anchor },
        {
          type: "image_url",
          image_url: {
            url: "data:image/jpeg;base64," + f.bytes.toString("base64"),
          },
        },
      );
    }
    return {
      content,
      ages,
      endAgoMs: args.end_ago * 1000,
      notes: notes.join("").slice(-1600),
      audio: covered ? audio : undefined,
      audioSeconds: covered / 16000,
    };
  }
}
module.exports = { appAudio, Timeline, tool, plan, asksForAppAudio };
