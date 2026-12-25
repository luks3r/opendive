const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(app.getPath("temp"), "dialog-test-"));
app.setPath("userData", dir);
const nanoModel = require("../app/providers").defaults.nanogpt;
const prefs = {
  dialogBuild: true,
  locale: "en",
  messages: {},
  credentials: { custom: {}, nanogpt: {} },
  defaults: { custom: "", nanogpt: nanoModel },
  memories: {},
  readers: {},
  replyVoices: {},
  permissions: {},
  language: "ru",
  languages: [{ id: "ru", name: "Russian" }],
  provider: "custom",
  customBaseUrl: "https://example.org/v1",
  models: { custom: "DeepSeek", nanogpt: nanoModel },
  liveModels: {},
  onboarded: false,
  ruVoice: true,
};
ipcMain.handle("settings", () => prefs);
ipcMain.handle("activity", () => []);
ipcMain.handle("getKey", () => "");
ipcMain.handle("gatewayModels", () => ({
  models: [
    { id: nanoModel, included: true },
    { id: "other", included: false },
  ],
  speech: true,
}));
ipcMain.handle("nanoLogin", (event, start) => {
  if (start) event.sender.send("ui", "nanoCode", "1234-ABCD");
  return start;
});
ipcMain.handle("nanoUsage", () => ({
  day: 500,
  week: null,
  mode: "subscription",
}));
app
  .whenReady()
  .then(async () => {
    const w = new BrowserWindow({
      width: 390,
      height: 132,
      resizable: false,
      show: false,
      frame: false,
      transparent: true,
      webPreferences: {
        backgroundThrottling: false,
        preload: path.resolve(__dirname, "../app/preload.js"),
        sandbox: true,
      },
    });
    const c = w.webContents;
    ipcMain.on("resize", (_, h, settings, folded, wide, size) => {
      if (!settings && !folded && size)
        w.setSize(size.width, size.height ?? Math.max(104, h));
    });
    const errors = [];
    c.on("console-message", (d) => {
      if (d.level === "error") {
        errors.push(d.message);
        console.error(d.message);
      }
    });
    const js = (code) => c.executeJavaScript(code);
    const shot = async (name) => {
      if (process.env.DIALOG_SCREENSHOTS) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        const file = path.join(dir, name + ".png");
        fs.writeFileSync(
          file,
          (await c.capturePage()).resize({ width: w.getSize()[0] }).toPNG(),
        );
        console.log(file);
      }
    };
    const send = (name, data) => c.send("ui", name, data);
    await w.loadFile(path.resolve(__dirname, "../app/bar.html"));
    await js(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
    );
    assert(
      await js(
        'input.readOnly && $("go").offsetWidth>0 && $("dialogHead").offsetWidth>0',
      ),
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
    await settle();
    console.log("initial", w.getSize());
    await shot("intro");
    assert(w.getSize()[1] < 150);
    w.show();
    w.focus();
    const grip = await js(
      '(()=>{const r=$("dialogGrip").getBoundingClientRect();return {x:Math.round(r.x+10),y:Math.round(r.y+10)}})()',
    );
    await settle();
    c.debugger.attach();
    const mouse = (type, x, y, buttons) =>
      c.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", grip.x, grip.y, 1);
    await mouse("mouseMoved", grip.x - 34, grip.y + 70, 1);
    await settle();
    await mouse("mouseReleased", grip.x - 34, grip.y + 70, 0);
    c.debugger.detach();
    console.log("dragged", w.getSize());
    assert.deepEqual(w.getSize(), [356, 188]);
    await js('$("dialogGrip").ondblclick()');
    await settle();
    send("partial", "полистай");
    send("partial", "полистай ленту");
    send("dialogUser", "Полистай ленту и найди посты про архитектуру.");
    await settle();
    assert.equal(await js('$("dialogMessages").childElementCount'), 1);
    await js("openSettings()");
    assert(await js('!$("settings").hidden && $("provider").value==="custom"'));
    await js('$("provider").value="nanogpt"; loadProvider()');
    assert(
      await js(
        '!$("nanoLogin").hidden && $("baseUrl").closest("#customBase").hidden && canSpeak() && !usesWhisper()',
      ),
    );
    assert.equal(await js("modelId()"), nanoModel);
    assert(
      await js(
        '$("modelList").selectedOptions[0].textContent.includes("Подписка")',
      ),
    );
    await js('$("nanoLogin").onclick()');
    assert(
      await js(
        'nanoSignedIn && !$("nanoUsage").hidden && $("key").value==="" && !$("save").disabled',
      ),
    );
    await js('$("nanoUsage").onclick()');
    assert(
      await js(
        '$("nanoStatus").textContent.includes("500") && $("nanoStatus").textContent.includes("нет данных")',
      ),
    );
    await js('$("provider").value="custom"; loadProvider()');
    assert(
      await js('!nanoSignedIn && $("nanoPanel").hidden && !$("key").disabled'),
    );
    await js("closeSettings()");
    prefs.onboarded = true;
    c.reload();
    await new Promise((resolve) => c.once("did-finish-load", resolve));
    await js(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
    );
    assert(await js('!input.readOnly && $("dialogHead").offsetWidth>0'));
    send("dialogUser", "Полистай ленту и найди посты про архитектуру.");
    send("busy", true);
    send("previewReply", "Нашёл");
    const answer =
      "Нашёл две публикации про **деревянную архитектуру**.\n\n1. Библиотека у озера в Финляндии.\n2. Как восстановили дом XIX века в Вологде.\n\nОткрыть обе в соседних вкладках?";
    send("status", answer);
    send("dialogReply", answer);
    send("busy", false);
    await settle();
    console.log("answer", w.getSize());
    await shot("answer");
    assert(await js('document.querySelector(".dialogUser").offsetHeight===0'));
    send("partial", "открой вторую и покажи");
    await settle();
    await shot("speech");
    await js('$("dialogExpand").click()');
    await settle();
    assert.deepEqual(w.getSize(), [490, 580]);
    await js(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
    );
    await shot("thread");
    assert.equal(
      await js('document.querySelectorAll(".dialogAgent li").length'),
      2,
    );
    send("cancel");
    await settle();
    assert.equal(await js('$("dialogMessages").childElementCount'), 2);
    await js('$("dialogExpand").click()');
    send("dialogReply", "Длинный ответ. ".repeat(120));
    await settle();
    assert(w.getSize()[1] <= 300);
    assert(
      await js('$("dialogScroll").scrollHeight>$("dialogScroll").clientHeight'),
    );

    await js('$("dialogExpand").click()');
    await js(
      '$("dialogFold").click();$("expandBar").click();$("dialogClear").click()',
    );
    assert(
      await js('!$("dialogIntro").hidden && $("dialogHead").offsetWidth>0'),
    );
    assert.deepEqual(errors, []);
    console.log("Dialog OK");
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
