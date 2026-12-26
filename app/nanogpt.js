const { setTimeout: delay } = require("node:timers/promises");
const { CustomGateway } = require("./vercel");
const { usableModel, nanoKey } = require("./providers");

const base = "https://api.nano-gpt.com/api/v1";
const site = "https://nano-gpt.com";

class NanoGPT extends CustomGateway {
  static label = "NanoGPT";
  static stream = true;
  constructor(key, options, request) {
    if (!nanoKey(key)) throw Error("Add your NanoGPT API key in Settings.");
    super(key, { ...options, baseUrl: base }, request);
  }
  options({ navigation, comment } = {}) {
    return {
      ...((navigation || comment) &&
      this.model === "deepseek/deepseek-v4.1-flash-1214-uncensored"
        ? { reasoning_effort: "none", ...(navigation && { max_tokens: 256 }) }
        : {}),
      parallel_tool_calls: false,
      stream_options: { include_usage: true },
    };
  }
}

async function nanoModels(request = fetch) {
  const res = await request(base + "/models?detailed=true", {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!res.ok) throw Error("NanoGPT model list unavailable.");
  const { data } = await res.json();
  return data
    .filter(
      (m) =>
        usableModel(m?.id) &&
        m.available !== false &&
        m.capabilities?.vision === true &&
        m.capabilities.tool_calling === true,
    )
    .map((m) => ({ id: m.id, included: m.subscription?.included === true }))
    .sort(
      (a, b) =>
        Number(b.included) - Number(a.included) || a.id.localeCompare(b.id),
    );
}

async function nanoUsage(key, request = fetch) {
  if (!nanoKey(key)) throw Error("No NanoGPT key.");
  const res = await request(base + "/subscription/usage", {
    headers: { Authorization: "Bearer " + key },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!res.ok) throw Error("NanoGPT usage unavailable.");
  const { dailyInputTokens, weeklyInputTokens, routing } = await res.json();
  const remaining = (q) =>
    !q?.degraded && Number.isSafeInteger(q?.remaining)
      ? Math.max(0, q.remaining)
      : null;
  const mode = routing?.recommendedMode;
  return {
    day: remaining(dailyInputTokens),
    week: remaining(weeklyInputTokens),
    mode: ["subscription", "paygo", "unavailable"].includes(mode) ? mode : null,
  };
}

// The public code alone goes to the renderer. Neither the device credential
// nor the resulting inference key belongs in a browser URL or IPC response.
async function deviceLogin(signal, show, request = fetch) {
  const post = async (path, body, abort) =>
    request(site + "/api/cli-login/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([abort, AbortSignal.timeout(12000)]),
    });
  const start = await post("start", { client_name: "OpenDive" }, signal);
  if (!start.ok) throw Error("NanoGPT login unavailable.");
  const { device_code, user_code, expires_in, interval } = await start.json();
  if (
    typeof device_code !== "string" ||
    !device_code ||
    typeof user_code !== "string" ||
    !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(user_code) ||
    !Number.isSafeInteger(expires_in) ||
    expires_in < 1 ||
    !Number.isSafeInteger(interval) ||
    interval < 1
  )
    throw Error("Invalid NanoGPT device response.");
  const active = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.min(600, expires_in) * 1000),
  ]);
  active.throwIfAborted();
  await show(site + "/cli-login/verify?code=" + user_code, user_code);
  for (;;) {
    await delay(Math.min(interval, 600) * 1000, undefined, { signal: active });
    const res = await post("poll", { device_code }, active);
    const data = await res.json();
    active.throwIfAborted();
    if (res.status === 202 && data?.status === "authorization_pending")
      continue;
    if (res.status === 200 && data?.status === "approved" && nanoKey(data.key))
      return data.key;
    throw Error("NanoGPT login not approved.");
  }
}

module.exports = { NanoGPT, nanoModels, nanoUsage, deviceLogin };
