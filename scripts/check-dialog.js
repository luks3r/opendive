const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(app.getPath("temp"), "dialog-test-"));
app.setPath("userData", dir);
const prefs = {
  dialogBuild: true,
  locale: "en",
  messages: {},
  credentials: { custom: {} },
  defaults: { custom: "" },
  memories: {},
  readers: {},
  replyVoices: {},
  permissions: {},
  language: "ru",
  languages: [{ id: "ru", name: "Russian" }],
  provider: "custom",
  models: { custom: "DeepSeek" },
  liveModels: {},
  onboarded: false,
  ruVoice: true,
};
ipcMain.handle("settings", () => prefs);
ipcMain.handle("activity", () => []);
ipcMain.handle("getKey", () => "");
app
  .whenReady()
  .then(async () => {
    const w = new BrowserWindow({
      width: 560,
      height: 766,
      show: false,
      frame: false,
      transparent: true,
      webPreferences: {
        preload: path.resolve(__dirname, "../app/preload.js"),
        sandbox: true,
      },
    });
    const c = w.webContents;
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
          (await c.capturePage()).resize({ width: 560 }).toPNG(),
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
    await shot("intro");
    send("partial", "полистай");
    send("partial", "полистай ленту");
    send("dialogUser", "Полистай ленту и найди посты про архитектуру.");
    assert.equal(await js('$("dialogMessages").childElementCount'), 1);
    await js("openSettings()");
    assert(await js('!$("settings").hidden && $("provider").value==="custom"'));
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
    send("partial", "открой вторую и покажи");
    await js(
      "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
    );
    await shot("thread");
    assert.equal(
      await js('document.querySelectorAll(".dialogAgent li").length'),
      2,
    );
    send("cancel");
    assert.equal(await js('$("dialogMessages").childElementCount'), 2);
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
