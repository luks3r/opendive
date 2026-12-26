const { build } = require("../package.json");
const appId = process.env.MIMI_APP_ID || "app.opendive.dialog";
module.exports = {
  ...build,
  productName: "OpenDive Dialog",
  appId,
  extraMetadata: {
    name: "opendive-dialog",
    productName: "OpenDive Dialog",
    dialogBuild: true,
    dialogBuildId: new Date().toISOString(),
    dialogAppId: appId,
  },
  mac: {
    ...build.mac,
    extendInfo: {
      ...build.mac.extendInfo,
      NSAudioCaptureUsageDescription:
        "Мими хранит последние секунды системного звука локально во время наблюдения.",
    },
    type: "development",
    notarize: false,
  },
  extraResources: [
    ...build.extraResources,
    {
      from: "packaging/SMART-TURN-LICENSE.txt",
      to: "ru-voice/SMART-TURN-LICENSE.txt",
    },
    {
      from: "vendor/ru-voice",
      to: "ru-voice",
      filter: ["silero_vad.onnx", "smart-turn-v3.2-cpu.onnx"],
    },
  ],
};
