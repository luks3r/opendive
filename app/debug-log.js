const { randomUUID } = require("node:crypto");
const { jsonLog, summary } = require("./timing-log");

// Log selected application events only. Never pass HTTP headers, raw config,
// screenshots, reasoning tokens or the journal to the writer.
function clean(value, depth = 0) {
  if (depth > 10) return "[depth]";
  if (typeof value === "string") {
    return value
      .replace(
        /data:(?:image|audio|video)\/[^,\s]+,[A-Za-z0-9+\/=]+/gi,
        "[media]",
      )
      .replace(/https?:\/\/[^\s"<>]+/gi, "[url]")
      .replace(
        /(?:bearer\s+|(?:sk|ghp|github_pat)[-_])[\w.\-+/=]+/gi,
        "[secret]",
      )
      .replace(
        /((?:пароль|password|api[_ -]?key|token|secret|код подтверждения)\s*[:=]?\s*)\S+/giu,
        "$1[secret]",
      )
      .slice(0, 32000);
  }
  if (Array.isArray(value))
    return value.slice(-80).map((x) => clean(x, depth + 1));
  if (value && typeof value === "object") {
    if (["image_url", "input_audio"].includes(value.type))
      return { type: value.type };
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k]) =>
            !/^(_?key|.*token|password|authorization|cookie|secret|api_?key|image_url|input_audio|reasoning.*)$/i.test(
              k,
            ),
        )
        .map(([k, v]) => [k, clean(v, depth + 1)]),
    );
  }
  return value;
}
function decision(message) {
  const calls = (
    Array.isArray(message?.tool_calls) ? message.tool_calls : []
  ).map((call) => {
    const name = call?.function?.name;
    let args;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      return { name, invalid: true };
    }
    if (name === "desktop" && Array.isArray(args?.steps))
      return { name, steps: args.steps.map((step) => gesture(step)) };
    if (name === "get_browser_state")
      return {
        name,
        mode: args?.window_id ? "bind" : args?.tab_id ? "read" : "discover",
        pid: args?.pid,
        window: args?.window_id,
        filtered: !!args?.query,
      };
    if (name === "browser_pointer" && args?.action === "scroll")
      return { name, action: "scroll", ref: args.ref, dy: args.delta_y };
    return { name, action: args?.action, ref: args?.ref };
  });
  return { text: message?.content, calls };
}
function gesture(s) {
  if (!s) return;
  return {
    action: s.action,
    x: s.x,
    y: s.y,
    dy: s.dy,
    w: s.w,
    h: s.h,
    keyName: s.action === "press" ? s.text : undefined,
  };
}
function debugLog(file) {
  const write = jsonLog(file);
  const ids = new WeakMap();
  return (task, event, data) => {
    if (!task) return;
    if (!ids.has(task)) ids.set(task, randomUUID());
    const now = Date.now();
    const record = {
      at: new Date(now).toISOString(),
      id: ids.get(task),
      ms: Number.isFinite(task.at) ? now - task.at : 0,
      event,
    };
    try {
      const details = clean(data);
      return write(
        JSON.stringify(details ?? {}).length > 300000
          ? { ...record, truncated: true }
          : { ...record, data: details },
      );
    } catch {
      return write({ ...record, invalid: true });
    }
  };
}
function result(task, voice) {
  return {
    ...summary(task, voice),
    steps: task.steps.map(
      ({ action, state, ms, checkMs, duration, reason }) => ({
        action,
        state,
        ms,
        checkMs,
        duration,
        reason,
      }),
    ),
  };
}
module.exports = { debugLog, decision, gesture, result };
