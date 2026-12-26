const { shortId } = require("./websites");
const { player } = require("./media-frames");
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

// Ordinals refer to visible cards, not every anchor or every video in the DOM.
function selection(text) {
  if (typeof text !== "string") return;
  const query = text
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[.!]+$/, "")
    .replace(/[,]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^пожалуйста /, "")
    .replace(/ пожалуйста$/, "");
  const words = query.split(" ");
  if (
    ![
      "открой",
      "включи",
      "запусти",
      "выбери",
      "нажми",
      "open",
      "play",
    ].includes(words.shift())
  )
    return;
  let ordinal,
    side,
    short = false;
  const positions = [
    "перв",
    "втор",
    "трет",
    "четверт",
    "пят",
    "шест",
    "седьм",
    "восьм",
    "девят",
    "десят",
  ];
  for (const word of words) {
    if (
      /^(?:шортс?|шорст|шортсы|шортса|шортсов|шортов|шортсик|shorts?)$/.test(
        word,
      )
    ) {
      short = true;
      continue;
    }
    if (
      [
        "на",
        "видео",
        "ролик",
        "the",
        "из",
        "раздела",
        "в",
        "разделе",
        "ряду",
        "секции",
        "мне",
      ].includes(word)
    )
      continue;
    if (["слева", "справа"].includes(word) && !side) {
      side = word;
      continue;
    }
    if (ordinal) return;
    if (/^предпоследн(?:ий|ее|юю)$/.test(word)) ordinal = -2;
    else if (/^последн(?:ий|ее|юю)$/.test(word)) ordinal = -1;
    else if (/^[1-9]\d?(?:-?(?:й|ый|ое))?$/.test(word))
      ordinal = parseInt(word, 10);
    else {
      const index = positions.indexOf(
        word.replace(/(?:ый|ой|ий|ое|ее|ья|ая)$/, ""),
      );
      if (index < 0) return;
      ordinal = index + 1;
    }
  }
  if (!short || (!ordinal && side) || (ordinal < 0 && side)) return;
  return side === "справа" ? -ordinal : ordinal || 1;
}

function visibleCards(links) {
  const seen = new Set(),
    cards = [];
  for (const link of links) {
    const id = shortId(link.href);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cards.push({ ...link, id });
  }
  // Group a horizontal shelf despite small differences in thumbnail heights.
  cards.sort((a, b) => a.y - b.y);
  for (let i = 0; i < cards.length;) {
    let end = i + 1;
    while (end < cards.length && cards[end].y - cards[i].y <= 4) end++;
    cards.splice(i, end - i, ...cards.slice(i, end).sort((a, b) => a.x - b.x));
    i = end;
  }
  return cards;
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
module.exports = {
  selection,
  visibleCards,
  tool,
  valid,
  shortId,
  player,
  worker,
  batch,
};
