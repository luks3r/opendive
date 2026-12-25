// Display only. The thread lives in the renderer and never augments model context.
const threadView = (() => {
  const scroll = $("dialogScroll"),
    list = $("dialogMessages"),
    intro = $("dialogIntro");
  let draft,
    reply,
    follow = true;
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
    $("dialogBrand").querySelector("span").textContent = "Dialog";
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
    if (!listening && !intro.hidden) wave();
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
    if (reply) reply.firstChild.append(" · Прервано");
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
        reply ??= article(false);
        renderReply(reply.lastChild, text, true);
        panel.classList.add("dialogAnswered");
        if (name === "dialogReply") reply = null;
        break;
      default:
        return;
    }
    if (follow) bottom();
    paint();
  }
  return {
    start,
    paint,
    receive,
    level(levels) {
      if (!intro.hidden) wave(Math.max(...levels));
    },
  };
})();
