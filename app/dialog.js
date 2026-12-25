// Display only. The thread lives in the renderer and never augments model context.
const threadView = (() => {
  const scroll = $("dialogScroll"),
    list = $("dialogMessages"),
    intro = $("dialogIntro");
  let draft,
    reply,
    follow = true;
  const expand = $("dialogExpand"),
    grip = $("dialogGrip");
  let full = false;
  const sizes = [{}, {}];
  function size() {
    const saved = sizes[Number(full)];
    return {
      width: saved.width ?? (full ? 490 : 390),
      height: saved.height ?? (full ? 580 : null),
    };
  }
  function layoutDialog() {
    panel.classList.toggle("mini", !full);
    panel.classList.toggle("autoHeight", size().height === null);
    expand.title = full
      ? "Вернуться к мини-панели"
      : "Открыть переписку и управление";
    expand.setAttribute("aria-label", expand.title);
    expand.setAttribute("aria-expanded", String(full));
    resizeBar();
  }
  expand.onclick = () => {
    full = !full;
    paint();
    layoutDialog();
    follow = true;
    bottom();
  };
  function resize(width, height) {
    sizes[Number(full)] = {
      width: Math.max(full ? 420 : 330, width),
      height: Math.max(full ? 380 : 132, height),
    };
    layoutDialog();
  }
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    const { pointerId } = e;
    const x = window.screenX + e.clientX,
      y = window.screenY + e.clientY;
    const { innerWidth: w, innerHeight: h } = window;
    grip.setPointerCapture(pointerId);
    grip.onpointermove = (move) => {
      if (grip.hasPointerCapture(pointerId))
        resize(
          w + window.screenX + move.clientX - x,
          h + window.screenY + move.clientY - y,
        );
    };
  };
  grip.onlostpointercapture = () => {
    grip.onpointermove = null;
  };
  grip.ondblclick = () => {
    sizes[Number(full)] = {};
    layoutDialog();
  };
  grip.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") return grip.ondblclick();
    const delta = {
      ArrowLeft: [-20, 0],
      ArrowRight: [20, 0],
      ArrowUp: [0, -20],
      ArrowDown: [0, 20],
    }[e.key];
    if (delta) {
      e.preventDefault();
      resize(innerWidth + delta[0], innerHeight + delta[1]);
    }
  };
  const bottom = () => {
    scroll.scrollTop = scroll.scrollHeight;
  };
  scroll.onscroll = () => {
    follow = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 30;
    $("dialogLatest").hidden = follow;
  };
  $("dialogLatest").onclick = bottom;
  $("dialogGear").onclick = $("dialogConnect").onclick = () =>
    $("gear").click();
  $("dialogFold").onclick = () => foldBar(true);
  $("dialogClear").onclick = () => {
    draft = reply = null;
    list.replaceChildren();
    $("dialogLatest").hidden = true;
    intro.hidden = false;
    follow = true;
    paint();
  };
  list.onclick = (event) => {
    const a = event.target.closest("a");
    if (!a) return;
    event.preventDefault();
    if (event.isTrusted) dive.invoke("replyLink", a.href).catch(fail);
  };
  function wave(power = 0) {
    let d = "";
    for (let i = -35; i <= 35; i++) {
      const h =
        2 +
        Math.exp(-(i * i) / 300) *
          (9 + 29 * Math.cos(i * 0.32) ** 2 + 11 * Math.sin(i * 0.62)) *
          (1 + power * 0.33);
      d += "M" + (180 + i * 5) + " " + (56 - h) + "v" + 2 * h;
    }
    $("dialogWave").querySelector("path").setAttribute("d", d);
  }
  function start() {
    panel.classList.add("dialogMode");
    document.title = "OpenDive Dialog";
    layoutDialog();
    intro.querySelector("h1").textContent = prefs.onboarded
      ? "Что посмотрим?"
      : "Проверим голос?";
    intro.querySelector("p").textContent = prefs.onboarded
      ? "Нажмите на микрофон или напишите сообщение. Ответы появятся здесь."
      : "Нажмите на микрофон и скажите пару фраз. До подключения модели работает только локальная расшифровка.";
    $("dialogConnect").hidden = prefs.onboarded;
    input.readOnly = !prefs.onboarded;
    if (input.readOnly) input.value = "";
    preview("");
    wave();
    paint();
    resizeBar();
  }
  function paint() {
    const foot = $("dialogFoot");
    const listening = voice && !muted;
    const state = !$("approval").hidden
      ? "Подтвердите действие"
      : draft
        ? "Слушаю…"
        : reply
          ? "Отвечаю…"
          : busy
            ? progressPhase || "Работаю…"
            : voice
              ? muted
                ? "Микрофон выключен"
                : audioReady
                  ? "Слушаю"
                  : "Подключаю микрофон…"
              : "Микрофон выключен";
    const brand = $("dialogBrand").querySelector("span");
    brand.textContent = full
      ? "Dialog"
      : voice || busy || draft || reply
        ? state
        : prefs.onboarded
          ? $("modeLabel").textContent
          : "Только на этом Mac";
    brand.title = voice ? $("sharingMode").textContent : brand.textContent;
    panel.classList.toggle("listeningNow", listening);
    if (!full && voice && prefs.onboarded)
      brand.textContent = $("sharingMode").textContent;
    if (!full && listening && (draft || listeningMessage))
      brand.textContent = prefs.onboarded
        ? "Слышу · " + $("sharingMode").textContent
        : "Слышу вас…";
    foot.querySelector("span").textContent = state;
    foot.querySelector("small").textContent = !prefs.onboarded
      ? "Только на этом Mac"
      : voice
        ? $("sharingMode").textContent
        : prefs.models?.[prefs.provider] || "";
    foot.classList.toggle("live", listening);
    $("dialogClear").disabled = !list.childElementCount || busy || !!draft;
    $("dialogGear").disabled = busy || !$("approval").hidden;
    $("dialogConnect").disabled = voice;
    if (!listening) $("dialogBrand").style.removeProperty("--micPower");
    if (full && !listening && !intro.hidden) wave();
    if (!prefs.onboarded)
      input.placeholder = listening ? "Говорите…" : "Проверить микрофон";
  }
  function article(user) {
    intro.hidden = true;
    const row = document.createElement("article");
    row.className = user ? "dialogUser" : "dialogAgent";
    const label = document.createElement("div");
    label.className = "dialogBy";
    const time = document.createElement("time");
    time.textContent = new Date().toLocaleTimeString("ru", {
      hour: "2-digit",
      minute: "2-digit",
    });
    label.append(user ? "Вы" : "OpenDive", time);
    const body = document.createElement("div");
    if (!user) body.className = "dialogMarkdown";
    row.append(label, body);
    list.append(row);
    while (list.childElementCount > 80) list.firstChild.remove();
    return row;
  }
  function interrupt() {
    draft?.remove();
    draft = null;
    if (reply) {
      reply.firstChild.append(" · Прервано");
      reply.classList.add("interrupted");
    }
    reply = null;
    intro.hidden = !!list.childElementCount;
  }
  function receive(name, text) {
    switch (name) {
      case "cancel":
      case "reset":
        interrupt();
        break;
      case "partial":
      case "dialogUser":
        if (!text) {
          draft?.remove();
          draft = null;
          intro.hidden = !!list.childElementCount;
          break;
        }
        if (reply) interrupt();
        draft ??= article(true);
        draft.lastChild.textContent = text;
        draft.classList.toggle("provisional", name === "partial");
        if (name === "dialogUser") draft = null;
        break;
      case "previewReply":
      case "dialogReply":
        if (!text) return;
        if (!reply && !full) scroll.scrollTop = 0;
        reply ??= article(false);
        renderReply(reply.lastChild, text, true);
        panel.classList.add("dialogAnswered");
        if (name === "dialogReply") reply = null;
        break;
      default:
        return;
    }
    if (full) {
      if (follow) bottom();
    } else if (name === "partial" || name === "dialogUser") bottom();

    paint();
  }
  return {
    size,
    start,
    paint,
    receive,
    level(levels) {
      const power = Math.max(...levels);
      if (full && !intro.hidden) wave(power);
      else if (!full)
        $("dialogBrand").style.setProperty(
          "--micPower",
          Math.max(0, power - 0.14),
        );
    },
  };
})();
