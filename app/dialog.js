// A proactive comment can arrive before the current draft is committed.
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
      ? tr("Return to compact view")
      : tr("Open conversation and controls");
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
  let active,
    changing = false,
    confirmOp;
  const selector = $("chatSelect");
  const profiles = $("profileSelect"),
    editor = $("profileEditor");
  let selected, fields, preset, creating, renderedLimit, renderedLocale;
  function setFields(value) {
    $("profileName").value =
      !creating && selected === "mimi" ? tr("Mimi") : value.name;
    $("profileStyle").value = value.style;
    $("profileStyle").setSelectionRange(0, 0);
    $("profileStyle").scrollTop = 0;
    $("profileInitiative").value = value.initiative;
    $("profilePace").value = value.pace ?? "auto";
  }
  function editProfile(create) {
    if (voice) dive.send("stop");
    creating = create;
    $("profileHeading").textContent = create
      ? tr("New profile")
      : tr("Edit profile");
    $("profileName").readOnly = !create && !!preset;
    $("profileSave").textContent = create ? tr("Create") : tr("Save");
    $("profileReset").hidden = create || !preset;
    $("profileDelete").hidden = create || !!preset;
    $("profileError").hidden = true;
    $("profileButtons").hidden = false;
    $("profileWarning").hidden = true;
    setFields(create ? { name: "", style: "", initiative: "auto" } : fields);
    editor.showModal();
    editor.scrollTop = 0;
    $(create ? "profileName" : "profileStyle").focus({ preventScroll: true });
    $("profileStyle").scrollTop = 0;
  }
  profiles.onchange = () => changeChat("profile", profiles.value);
  $("profileEdit").onclick = () => editProfile(false);
  $("profileNew").onclick = () => editProfile(true);
  editor.onkeydown = (e) => e.stopPropagation();
  $("profileReset").onclick = () => setFields(preset);
  $("profileCancel").onclick = () => editor.close();
  $("profileDelete").onclick = () => {
    $("profileButtons").hidden = true;
    $("profileWarning").hidden = false;
    $("profileKeep").focus();
  };
  $("profileKeep").onclick = () => {
    $("profileButtons").hidden = false;
    $("profileWarning").hidden = true;
    $("profileDelete").focus();
  };
  $("profileRemove").onclick = () => changeChat("deleteProfile");
  $("profileForm").onsubmit = (e) => {
    e.preventDefault();
    if (!$("profileWarning").hidden || $("profileSave").disabled) return;
    changeChat(creating ? "createProfile" : "editProfile", {
      name: !creating && preset ? preset.name : $("profileName").value,
      style: $("profileStyle").value,
      initiative: $("profileInitiative").value,
      pace: $("profilePace").value,
    });
  };
  function resetList() {
    draft = reply = null;
    list.replaceChildren();
    $("dialogLatest").hidden = true;
    intro.hidden = false;
    follow = true;
    panel.classList.remove("dialogAnswered");
  }
  function titles(chats) {
    selector.replaceChildren(
      ...chats.map(
        (c, i) =>
          new Option(
            c.title || tr("New chat {number}", { number: i + 1 }),
            c.id,
          ),
      ),
    );
    selector.value = active;
  }
  function confirmChat(op) {
    confirmOp = op;
    $("chatConfirm").hidden = !op;
    $("chatActions").hidden = !!op;
    if (op) {
      $("chatQuestion").textContent =
        op === "clear" ? tr("Clear this chat?") : tr("Delete this chat?");
      $("chatYes").textContent = op === "clear" ? tr("Clear") : tr("Delete");
      $("chatCancel").focus();
    }
  }
  async function changeChat(op, id) {
    if (changing) return;
    changing = true;
    paint();
    try {
      const data = await dive.invoke("chats", op, active, id);
      const previous = active;
      active = data?.active;
      $("chatBar").hidden = !active;
      const label = active
        ? tr("Clear chat history")
        : tr("Clear visible messages");
      $("dialogClear").title = label;
      $("dialogClear").setAttribute("aria-label", label);
      confirmChat();
      selected = data?.profile;
      fields = data?.fields;
      preset = data?.preset;
      if (data) {
        const labels = {
          auto: tr("It depends"),
          follow: tr("You lead"),
          lead: tr("Mimi leads"),
        };
        profiles.replaceChildren(
          ...data.profiles.map(
            (p) =>
              new Option(
                (p.id === "mimi" ? tr("Mimi") : p.name) +
                  " · " +
                  labels[p.initiative],
                p.id,
              ),
          ),
        );
        profiles.value = selected;
        titles(data.chats);
      }
      if (editor.open) editor.close();
      if (
        op === "list" &&
        active === previous &&
        renderedLocale === uiLanguage &&
        renderedLimit === prefs.chatLimits?.stored
      )
        return;
      renderedLocale = uiLanguage;
      renderedLimit = prefs.chatLimits?.stored;
      resetList();
      for (const m of data?.messages || []) {
        const user = m.role === "user";
        const body = article(user, m.at, m.proactive).lastChild;
        if (user) body.textContent = m.content;
        else renderReply(body, m.content, false);
      }
      if (list.childElementCount) panel.classList.add("dialogAnswered");
      if (full) bottom();
      if (op !== "list") input.focus();
    } catch (error) {
      selector.value = active;
      profiles.value = selected;
      if (editor.open) {
        $("profileError").hidden = false;
        $("profileError").textContent = tr(
          error.message.split("Error: ").at(-1),
        );
        $("profileError").scrollIntoView({ block: "nearest" });
      } else fail(error);
    } finally {
      changing = false;
      paint();
      resizeBar();
    }
  }
  selector.onchange = () => changeChat("select", selector.value);
  $("chatNew").onclick = () => changeChat("new");
  $("chatDelete").onclick = () => confirmChat("delete");
  $("chatCancel").onclick = () => confirmChat();
  $("chatYes").onclick = () => changeChat(confirmOp);
  $("dialogClear").onclick = () => {
    if (active) return confirmChat("clear");
    resetList();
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
      ? tr("What shall we watch?")
      : tr("Test your microphone?");
    intro.querySelector("p").textContent = prefs.onboarded
      ? tr("Press the microphone or type a message.")
      : tr(
          "Press the microphone and say a few words. Until a model is connected, only local transcription is available.",
        );
    $("dialogConnect").hidden = prefs.onboarded;
    input.readOnly = !prefs.onboarded;
    if (input.readOnly) input.value = "";
    preview("");
    wave();
    paint();
    resizeBar();
    changeChat("list");
  }
  function paint() {
    const foot = $("dialogFoot");
    const listening = voice && !muted;
    const state = !$("approval").hidden
      ? tr("Approve action")
      : draft
        ? tr("Listening…")
        : reply
          ? tr("Replying…")
          : busy
            ? progressPhase || tr("Working…")
            : voice
              ? muted
                ? tr("Microphone off")
                : audioReady
                  ? tr("Listening")
                  : tr("Connecting microphone…")
              : tr("Microphone off");
    const brand = $("dialogBrand").querySelector("span");
    brand.textContent = full
      ? "Dialog"
      : voice || busy || draft || reply
        ? state
        : prefs.onboarded
          ? $("modeLabel").textContent
          : tr("Only on this Mac");
    brand.title = voice ? $("sharingMode").textContent : brand.textContent;
    panel.classList.toggle("listeningNow", listening);
    if (!full && !voice && !busy && fields && selected !== "mimi")
      brand.textContent = fields.name + " · " + brand.textContent;
    if (!full && voice && prefs.onboarded)
      brand.textContent = $("sharingMode").textContent;
    if (!full && listening && (draft || listeningMessage))
      brand.textContent = prefs.onboarded
        ? tr("Listening · ") + $("sharingMode").textContent
        : tr("I can hear you…");
    foot.querySelector("span").textContent = state;
    foot.querySelector("small").textContent = !prefs.onboarded
      ? tr("Only on this Mac")
      : voice
        ? $("sharingMode").textContent
        : prefs.models?.[prefs.provider] || "";
    foot.classList.toggle("live", listening);
    const locked =
      changing || busy || !!draft || !!reply || !$("approval").hidden;
    for (const element of [
      selector,
      profiles,
      $("profileNew"),
      $("profileEdit"),
      $("profileSave"),
      $("profileRemove"),
      $("chatNew"),
      $("chatDelete"),
      $("chatYes"),
    ])
      element.disabled = locked;
    $("dialogClear").disabled = !list.childElementCount || locked;
    $("chatHint").textContent = commentsActive
      ? fields?.initiative === "lead"
        ? tr("Mimi may interrupt · Original window only")
        : tr("Mimi may speak during pauses · Original window only")
      : voice
        ? tr("Changing chats or editing a profile ends the voice session.")
        : active
          ? tr("On Mac {stored} · Context {limit} {unit}", {
              stored: prefs.chatLimits.stored,
              limit: prefs.chatLimits.context,
              unit:
                prefs.chatLimits.unit === "tokens"
                  ? tr("tokens (est.)")
                  : prefs.chatLimits.unit === "chars"
                    ? tr("chars")
                    : tr("msgs"),
            })
          : "";
    if (voice && duplexActive && appSoundState) {
      const sound = {
        signal: tr("signal detected"),
        quiet: tr("quiet"),
        missing: tr("no data"),
      }[appSoundState];
      foot.querySelector("small").textContent = tr("App audio · ") + sound;
      brand.title += tr(" · App audio — ") + sound;
    }
    $("dialogGear").disabled = busy || !$("approval").hidden;
    $("dialogConnect").disabled = voice;
    if (!listening) $("dialogBrand").style.removeProperty("--micPower");
    if (full && !listening && !intro.hidden) wave();
    if (!prefs.onboarded)
      input.placeholder = listening ? tr("Speak…") : tr("Test microphone");
  }
  function article(user, at = Date.now(), proactive = false) {
    intro.hidden = true;
    const row = document.createElement("article");
    row.className = user ? "dialogUser" : "dialogAgent";
    const label = document.createElement("div");
    label.className = "dialogBy";
    const time = document.createElement("time");
    time.dateTime = new Date(at).toISOString();
    time.textContent = new Date(at).toLocaleTimeString(uiLanguage, {
      hour: "2-digit",
      minute: "2-digit",
    });
    label.append(
      user
        ? tr("You")
        : (selected === "mimi" ? tr("Mimi") : fields?.name || "OpenDive") +
            (proactive ? tr(" · Comment") : ""),
      time,
    );
    const body = document.createElement("div");
    if (!user) body.className = "dialogMarkdown";
    row.append(label, body);
    list.append(row);
    while (list.childElementCount > (prefs.chatLimits?.stored ?? 500))
      list.firstChild.remove();
    return row;
  }
  function interrupt() {
    draft?.remove();
    draft = null;
    if (reply) {
      reply.firstChild.append(tr(" · Interrupted"));
      reply.classList.add("interrupted");
    }
    reply = null;
    intro.hidden = !!list.childElementCount;
  }
  function receive(name, text) {
    switch (name) {
      case "chatTitles":
        titles(text);
        return;
      case "chatError":
        status(text);
        return;
      case "cancel":
      case "reset":
        interrupt();
        break;
      case "partial":
      case "dialogUser":
        if (confirmOp) confirmChat();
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
      case "dialogComment":
        if (!text || reply) return;
        {
          const comment = article(false, Date.now(), true);
          if (draft) draft.before(comment);
          renderReply(comment.lastChild, text, false);
        }
        panel.classList.add("dialogAnswered");
        if (!full) scroll.scrollTop = 0;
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
