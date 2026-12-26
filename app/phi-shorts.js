const { runScript } = require("./phi");

// The planner interprets the user's words in context. Only this bounded
// operation crosses into the local executor; never pass model code or IDs.
const actions = ["pause", "frames", "pause_and_frames"];
function tool(count) {
  return {
    type: "function",
    name: "phi_shorts",
    description:
      "Prefer this single parallel operation for YouTube Shorts in Phi. No window binding needed. Pause up to 12 or inspect actual video frames from up to 3 tabs. Use pause_and_frames only when both pausing and visual inspection are requested. " +
      (count
        ? "Recent group: " +
          count +
          " Shorts opened by the agent. Use recent for references like them or those."
        : "No recent group. Clarify ambiguous references.") +
      " Use all only for an explicit request covering all open Shorts. Never expand a subset to all. Do not pause on a negative instruction. Set finish=true only when this completes the request, false for intermediate steps.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: actions },
        scope: { type: "string", enum: ["recent", "all"] },
        finish: { type: "boolean" },
      },
      required: ["action", "scope", "finish"],
      additionalProperties: false,
    },
  };
}
function valid(args) {
  return (
    args &&
    Object.keys(args).length === 3 &&
    actions.includes(args.action) &&
    ["recent", "all"].includes(args.scope) &&
    typeof args.finish === "boolean"
  );
}

function shortId(url) {
  return /^https:\/\/(?:(?:www|m)\.)?youtube\.com\/shorts\/([\w-]{11})\/?(?:[?#].*)?$/.exec(
    url,
  )?.[1];
}

// Fixed page operation. Ignore preloaded players in the neighbouring reels.
function player(expected, pause) {
  if (location.href !== expected) return;
  const videos = [...document.querySelectorAll("video")].filter((v) => {
    const r = v.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.left < innerWidth &&
      r.right > 0 &&
      r.top < innerHeight &&
      r.bottom > 0
    );
  });
  if (videos.length !== 1) return;
  const v = videos[0];
  if (v.readyState === 0) return;
  if (pause === null) return { paused: v.paused };
  if (pause) {
    if (!v.paused) v.pause();
    return { paused: v.paused };
  }
  if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 512 / Math.max(v.videoWidth, v.videoHeight));
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  try {
    canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
    return {
      time: v.currentTime,
      paused: v.paused,
      image: canvas.toDataURL("image/jpeg", 0.76),
    };
  } catch {
    return;
  }
}

// Each Phi runner has a single attachment cursor. Use independent runners
// for different tab IDs, not Promise.all(switchTab(...)) in one runner.
async function worker(request, identify, probe) {
  const focus = await userFocus();
  const spaces = (await listSpaces()).filter((s) => s.windowIds?.length);
  if (
    spaces.length !== 1 ||
    spaces[0].windowIds.length !== 1 ||
    spaces[0].windowIds[0] !== focus.windowId ||
    spaces[0].spaceId !== focus.spaceId ||
    focus.isIncognito ||
    focus.isAgentSpace ||
    spaces[0].isIncognito ||
    spaces[0].isAgentSpace ||
    !focus.tab?.targetId
  )
    throw Error("Ambiguous Phi window");
  const { spaceId: space, windowId: window } = focus;
  if (request && (request.space !== space || request.window !== window))
    throw Error("Window changed");
  const ctx = await enterContext({
    kind: "user",
    space,
    window,
    create: false,
  });
  if (ctx.windowId !== window || ctx.spaceId !== space)
    throw Error("Binding changed");
  const tabs = ctx.tabs.filter((t) => t.targetId && identify(t.url));
  if (!request)
    return {
      space,
      window,
      tabs: tabs.map((t) => ({ id: t.targetId, video: identify(t.url) })),
    };
  const tab = tabs.find(
    (t) => t.targetId === request.id && identify(t.url) === request.video,
  );
  if (!tab) return {};
  const info = await switchTab(tab.targetId);
  if (info?.url !== tab.url) return {};
  const read = (pause) =>
    js("(" + probe + ")(" + JSON.stringify(tab.url) + "," + pause + ")");
  if (request.pause) {
    if (!(await read(true))?.paused) return {};
    await wait(0.1);
    // Verify without ever toggling or sending a second pause.
    const paused = (await read(null))?.paused === true;
    if (!paused || !request.capture) return { paused };
    const still = await read(false);
    return { paused, frames: still?.paused ? [still] : [] };
  }
  const frames = [];
  for (let i = 0; i < 3; i++) {
    const frame = await read(false);
    if (!frame) break;
    if (!frames.length || frame.time > frames.at(-1).time + 0.15)
      frames.push(frame);
    if (frame.paused || i === 2) break;
    await wait(0.8);
  }
  return { frames };
}
function invoke(request, signal) {
  return runScript(
    `cliLog(JSON.stringify(await (${worker})(${JSON.stringify(request)},${shortId},${JSON.stringify(String(player))})))`,
    signal,
    900000,
  );
}

async function batch(
  action,
  recent,
  signal,
  run = invoke,
  { owner, limit = 12 } = {},
) {
  if (!actions.includes(action)) throw Error("Unknown media action");
  signal.throwIfAborted();
  const { space, window, tabs } = await run(null, signal);
  signal.throwIfAborted();
  if (owner && (owner.space !== space || owner.window !== window))
    throw Error("Окно Phi изменилось.");
  const visual = action !== "pause";
  const pause = action !== "frames";
  const selected = recent
    ? tabs.filter((t) => recent.get(t.id) === t.video)
    : tabs;
  if (!selected.length)
    return {
      partial: true,
      message: "Не нашёл подходящих открытых Shorts в Phi.",
    };
  const targets = selected.slice(0, pause ? 12 : 3);
  if (targets.length > limit)
    return {
      partial: true,
      message:
        "Недостаточно шагов для всей группы Shorts. Действия не отправлены.",
    };
  const output = [];
  for (let i = 0; i < targets.length; i += 3) {
    signal.throwIfAborted();
    const stop = new AbortController();
    const group = AbortSignal.any([signal, stop.signal]);
    let results;
    try {
      results = await Promise.all(
        targets
          .slice(i, i + 3)
          .map((t) =>
            run(
              { ...t, space, window, pause, capture: visual && i === 0 },
              group,
            ),
          ),
      );
    } finally {
      stop.abort();
    }
    signal.throwIfAborted();
    output.push(...results);
  }
  let summary;
  if (pause) {
    const paused = output.filter((r) => r.paused === true).length;
    const total = recent?.size ?? selected.length;
    summary = {
      count: targets.length,
      message:
        `На паузе ${paused} из ${total} Shorts.` +
        (paused < total ? " Остальные не подтверждены." : ""),
      partial: paused !== total,
    };
  }
  if (!visual) return summary;
  const content = [
    {
      type: "text",
      text: `Sampled ${Math.min(3, targets.length)} of ${recent?.size ?? selected.length} requested Shorts. Report coverage.`,
    },
  ];
  for (const [index, result] of output.slice(0, 3).entries()) {
    const frames =
      result.frames?.filter(
        (f) =>
          Number.isFinite(f.time) &&
          /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(f.image),
      ) || [];
    content.push({
      type: "text",
      text: `Short ${index + 1}: https://www.youtube.com/shorts/${targets[index].video} — ${frames.length} frames`,
    });
    for (const frame of frames)
      content.push(
        { type: "text", text: frame.time.toFixed(1) + "s" },
        { type: "image_url", image_url: { url: frame.image } },
      );
  }
  if (!content.some((x) => x.type === "image_url"))
    return {
      partial: true,
      count: targets.length,
      message:
        (summary ? summary.message + " " : "") +
        "Кадры Shorts недоступны. Проверь, загрузились ли ролики.",
    };
  return { ...summary, content, count: targets.length };
}
module.exports = { tool, valid, shortId, player, worker, batch };
