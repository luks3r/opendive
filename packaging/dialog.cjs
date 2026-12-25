const { build } = require("../package.json");
module.exports = {
  ...build,
  productName: "OpenDive Dialog",
  appId: "app.lukser.opendive.dialog",
  extraMetadata: {
    name: "opendive-dialog",
    productName: "OpenDive Dialog",
    dialogBuild: true,
  },
  mac: { ...build.mac, type: "development", notarize: false },
  extraResources: [
    ...build.extraResources,
    {
      from: "packaging/SMART-TURN-LICENSE.txt",
      to: "ru-voice/SMART-TURN-LICENSE.txt",
    },
    { from: "vendor/pyi-dist/ru-speech", to: "ru-voice" },
    {
      from: "vendor/ru-voice",
      to: "ru-voice",
      filter: ["*.onnx", "tokens.txt"],
    },
  ],
};
