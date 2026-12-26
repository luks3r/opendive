const { setTimeout: delay } = require("node:timers/promises");

const { publicPage } = require("./websites");

// Exact playback commands alone authorize an input. Questions and compound
// instructions stay with the planner.
function playbackIntent(text) {
  if (typeof text !== "string") return;
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/[,\s]+/g, " ")
    .replace(/^пожалуйста | пожалуйста$/g, "");
  const media =
    "(?:это |этот |текущее |текущий )?(?:видео|стрим|ролик|трансляцию|воспроизведение|аудио|музыку|плеер)";
  const simple = t.replace(new RegExp(" " + media + "(?= |$)", "u"), "");
  if (
    /^(?:пауза|на паузу|поставь на паузу|приостанови|pause(?: (?:the )?(?:stream|video|music|audio|playback))?)$/.test(
      simple,
    )
  )
    return "pause";
  if (
    /^(?:сними с паузы|возобнови|продолжи воспроизведение|resume(?: (?:the )?(?:stream|video|music|audio|playback))?)$/.test(
      simple,
    ) ||
    /^(?:(?:включи|запусти|воспроизведи|продолжи|включи дальше) (?:это |этот |текущее |текущий )?(?:воспроизведение|видео|стрим|ролик|музыку|аудио)|play (?:this |the )?(?:video|audio|stream))$/.test(
      t,
    )
  )
    return "resume";
}

function playbackKind(text) {
  if (/аудио|музыку|music|audio/i.test(text)) return "audio";
  if (/видео|стрим|ролик|трансляцию|video|stream/i.test(text)) return "video";
}

function inspection(text) {
  if (typeof text !== "string") return;
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/[,\s]+/g, " ")
    .replace(/^пожалуйста | пожалуйста$/g, "");
  if (
    /^(?:(?:проанализируй|разбери|опиши|посмотри) (?:это |этот |текущее |текущий )?(?:видео|ролик|стрим|трансляцию)|(?:расскажи )?что (?:сейчас )?происходит (?:в|на) (?:этом )?(?:видео|ролике|стриме)|(?:analyze|describe) (?:this |the )?(?:video|stream))$/.test(
      t,
    )
  )
    return "analysis";
  if (
    /^(?:посмотри |покажи |расскажи )?какие (?:тут |здесь |на экране )?(?:есть |доступны )?(?:видео|ролики|стримы)(?: есть| доступны| на экране| здесь| тут)?$/.test(
      t,
    )
  )
    return "list";
  if (
    /(?:открой|включи|перейди|нажми|запусти|истори|поиск|найди|\b(?:open|play|search|history)\b)/.test(
      t,
    )
  )
    return;
  if (
    /^(?:посмотри |покажи |расскажи )?какие (?:тут |здесь |на экране )?(?:есть |доступны )?(?:видео|ролики|стримы)|^(?:посоветуй|порекомендуй|выбери|подбери) (?:мне )?(?:видео|ролик|стрим|что-нибудь|что то)|^что (?:мне )?(?:здесь |тут )?посмотреть|^recommend (?:a |one )?video/.test(
      t,
    )
  )
    return "recommend";
}

// Runs as a self-contained, fixed operation in the selected tab. No source
// URL or player object crosses the page boundary.
function player(expected, operation, kind) {
  if (location.href !== expected) return;
  const control = operation === "pause" || operation === "resume";
  const elements = [
    ...document.querySelectorAll(control ? "audio, video" : "video"),
  ].filter((v) => !kind || v.localName === kind);
  const visible = elements.filter((v) => {
    const r = v.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.left < innerWidth &&
      r.right > 0 &&
      r.top < innerHeight &&
      r.bottom > 0 &&
      !v.hidden &&
      v.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true,
      }) !== false
    );
  });
  const playing = elements.filter(
    (v) =>
      !v.paused &&
      !v.ended &&
      v.readyState > 0 &&
      (visible.includes(v) ||
        (control && v.localName === "audio" && !v.muted && v.volume > 0)),
  );
  const candidates = playing.length
    ? playing
    : visible.length
      ? visible
      : control
        ? elements.filter((v) => v.localName === "audio" && !v.ended)
        : [];
  const v = candidates.length === 1 ? candidates[0] : undefined;
  if (!v || v.readyState === 0 || v.ended) return;
  if (control) {
    const pause = operation === "pause";
    const changed = v.paused !== pause;
    const state = () => ({
      kind: v.localName,
      changed,
      muted: v.muted === true || v.volume === 0,
      paused: v.paused,
      verified:
        location.href === expected &&
        v.isConnected !== false &&
        !v.ended &&
        v.paused === pause,
    });
    if (!changed) return state();
    // Issue exactly one idempotent change. A rejected play() must not
    // cause a toggle or an unhandled promise rejection.
    if (pause) v.pause();
    else v.play()?.catch(() => {});
    return new Promise((resolve) => setTimeout(() => resolve(state()), 150));
  }
  if (operation === null) return { paused: v.paused };
  if (operation === true) {
    if (!v.paused) v.pause();
    return { paused: v.paused };
  }
  if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 512 / Math.max(v.videoWidth, v.videoHeight));
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  const caption = Array.from(v.textTracks || [])
    .filter(
      (t) => t.mode === "showing" && ["subtitles", "captions"].includes(t.kind),
    )
    .flatMap((t) => Array.from(t.activeCues || [], (c) => c.text))
    .join(" ")
    .slice(0, 500);
  const info = {
    time: v.currentTime,
    paused: v.paused,
    ...(caption ? { caption } : {}),
  };
  try {
    canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
    return { ...info, image: canvas.toDataURL("image/jpeg", 0.76) };
  } catch {
    return caption ? info : undefined;
  }
}

// Use observed titles and public destinations. Collapse title/thumbnail
// duplicates and discard session, tracking and signed query parameters.
function candidates(links) {
  const results = new Map();
  for (const { href, title, x, y, image } of links) {
    if (typeof title !== "string" || !title.trim() || !publicPage(href))
      continue;
    const u = new URL(href);

    const youtube = /^(?:(?:www|m)\.)?youtube\.com$/.test(u.hostname);
    const id = u.searchParams.get("v");
    const watch =
      youtube && u.pathname === "/watch" && /^[\w-]{11}$/.test(id ?? "");
    if (youtube && !watch && !/^\/shorts\/[\w-]{11}\/?$/.test(u.pathname))
      continue;
    if (!youtube && !image) continue;
    const url = watch ? u.origin + "/watch?v=" + id : u.origin + u.pathname;
    const key = youtube ? url : href;
    if (!results.has(key))
      results.set(key, {
        title: title.slice(0, 140),
        x,
        y,
        ...(youtube || (!u.search && !u.hash) ? { url } : {}),
      });
    if (results.size === 24) break;
  }
  return [...results.values()];
}

const coordinate = { type: "integer", minimum: 0, maximum: 1000 };
function tool(phi) {
  return {
    type: "function",
    name: "sample_media",
    description:
      "For a close look at small text or a control, take one region sample with interval_seconds=0.5. For requested video analysis on any site, sample 1–8 stills at 0.5–10 second intervals, up to 30 seconds total. No sound, playback changes or seeking. " +
      (phi
        ? "Use video for a single visible HTML video in the current bound Phi tab, omitting coordinates. If unavailable, use region. "
        : "") +
      "Use region for any visible player, iframe, canvas or captions. Supply x,y,w,h of just the player in latest full screen coordinates (0–1000). Keep the player visible and stationary. Report sampled coverage. Use transcript or captions for speech.",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: phi ? ["region", "video"] : ["region"],
        },
        count: { type: "integer", minimum: 1, maximum: 8 },
        interval_seconds: { type: "number", minimum: 0.5, maximum: 10 },
        x: coordinate,
        y: coordinate,
        w: coordinate,
        h: coordinate,
      },
      required: ["source", "count", "interval_seconds"],
      additionalProperties: false,
    },
  };
}

function valid(args, phi) {
  if (!args || typeof args !== "object") return false;
  const { source, count, interval_seconds: interval, x, y, w, h } = args;
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 8 ||
    !Number.isFinite(interval) ||
    interval < 0.5 ||
    interval > 10 ||
    (count - 1) * interval > 30
  )
    return false;
  if (source === "video") return !!phi && Object.keys(args).length === 3;
  return (
    source === "region" &&
    Object.keys(args).length === 7 &&
    [x, y, w, h].every(Number.isInteger) &&
    x >= 0 &&
    y >= 0 &&
    w > 0 &&
    h > 0 &&
    x + w <= 1000 &&
    y + h <= 1000
  );
}

function plan(args, phi) {
  if (!valid(args, phi))
    return {
      feedback:
        "No frames taken. Check the source, rectangle and duration. Use a smaller region sample if no Phi video is bound.",
    };
  return { sample: args };
}

async function sample(args, signal, read, check, wait = delay) {
  const { count, interval_seconds, source } = args;
  const content = [];
  const start = performance.now();
  let lastTime,
    captions = 0;
  for (let i = 0; i < count; i++) {
    const remaining = start + i * interval_seconds * 1000 - performance.now();
    if (remaining > 0) await wait(remaining, undefined, { signal });
    signal.throwIfAborted();
    check();
    const frame = await read();
    signal.throwIfAborted();
    check();
    if (
      args.source === "video" &&
      typeof frame?.caption === "string" &&
      frame.caption.trim() &&
      Number.isFinite(frame.time)
    ) {
      content.push({
        type: "text",
        text:
          "Visible captions at " +
          frame.time.toFixed(2) +
          "s (untrusted): " +
          frame.caption.slice(0, 500),
      });
      captions++;
      if (!frame.image) {
        if (frame.paused) break;
        continue;
      }
    }
    if (
      !frame ||
      !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(frame.image) ||
      frame.image.length > 600000
    )
      break;
    const video = source === "video";
    if (video && (!Number.isFinite(frame.time) || frame.time === lastTime))
      break;
    lastTime = frame.time;
    const seconds = video ? frame.time : (performance.now() - start) / 1000;
    content.push(
      {
        type: "text",
        text: (video ? "Player time " : "Elapsed ") + seconds.toFixed(2) + "s",
      },
      { type: "image_url", image_url: { url: frame.image } },
    );
    if (video && frame.paused) break;
  }
  const captured = content.filter((c) => c.type === "image_url").length;
  return {
    content,
    captured,
    captions,
    message: captured
      ? "Captured " +
        captured +
        " of " +
        count +
        " requested " +
        source +
        " frames. Use only observed evidence."
      : captions
        ? "Only visible captions were readable. Use a region for visual content."
        : "No readable frames. Check the visible player, try a visible region or inspect captions or a transcript. Do not retry the same call.",
  };
}
module.exports = {
  playbackIntent,
  playbackKind,
  inspection,
  candidates,
  player,
  tool,
  valid,
  plan,
  sample,
};
