const { runScript } = require("./phi");

// Only standalone requests are eligible. Pronouns refer to the last group
// actually opened by the agent, never to every tab in the user's browser.
function intent(text) {
  const cmd = text
    ?.trim()
    .toLowerCase()
    .replace(/[.,!?]+$/, "")
    .replace(/,/g, "")
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ");
  if (!cmd) return;
  const pause =
    /^(?:поставь|поставить|поставьте) (?:на паузу (.+)|(.+) на паузу)$/.exec(
      cmd,
    );
  if (pause) {
    const target = pause[1] || pause[2];
    if (
      /^(?:их(?: всех| все)?|все их|все|все (?:эти )?(?:ролики|видео)|все эти шортс?ы)$/.test(
        target,
      )
    )
      return "recent";
    if (
      /^все (?:открытые )?(?:ютуб )?(?:шортс?[ыи]?|shorts)(?: (?:ютуба|youtube|во всех вкладках))?$/.test(
        target,
      )
    )
      return "pause";
  }
  if (
    /^(?:сравни|опиши|посмотри|проанализируй|(?:(?:посмотри|расскажи|опиши) )?что (?:происходит|видно|изображено) в) (?:визуально )?(?:(?:все|три|открытые|эти|этих|трех|открытых) )*(?:шортс?(?:ах|ы|и|а)?|shorts)(?: (?:визуально|по кадрам|во вкладках|на экране))?$/.test(
      cmd,
    )
  )
    return "frames";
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
    return { paused: (await read(null))?.paused === true };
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

async function batch(action, recent, signal, run = invoke) {
  signal.throwIfAborted();
  const { space, window, tabs } = await run(null, signal);
  signal.throwIfAborted();
  const visual = action === "frames";
  const selected =
    action === "recent"
      ? tabs.filter((t) => recent?.get(t.id) === t.video)
      : tabs;
  if (!selected.length)
    return {
      partial: true,
      message: "Не нашёл подходящих открытых Shorts в Phi.",
    };
  const targets = selected.slice(0, visual ? 3 : 12);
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
          .map((t) => run({ ...t, space, window, pause: !visual }, group)),
      );
    } finally {
      stop.abort();
    }
    signal.throwIfAborted();
    output.push(...results);
  }
  if (!visual) {
    const paused = output.filter((r) => r.paused === true).length;
    const total = action === "recent" ? recent.size : selected.length;
    return {
      message:
        `На паузе ${paused} из ${total} Shorts.` +
        (paused < total ? " Остальные не подтверждены." : ""),
      partial: paused !== total,
    };
  }
  const content = [
    {
      type: "text",
      text: `Sampled ${targets.length} of ${selected.length} open Shorts. Report coverage.`,
    },
  ];
  for (const [index, result] of output.entries()) {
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
      message: "Кадры Shorts недоступны. Проверь, загрузились ли ролики.",
    };
  return { content };
}
module.exports = { intent, shortId, player, worker, batch };
