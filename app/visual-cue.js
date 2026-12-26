// The full_duplex server accepts speech, not text. Synthesize a fixed question
// locally, never play it or feed it to the microphone / speech recognizer.
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const exec = require("node:util").promisify(
  require("node:child_process").execFile,
);

async function render(mode) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mimi-cue-"));
  const file = path.join(dir, "question.wav");
  try {
    await exec(
      "/usr/bin/say",
      [
        "-v",
        "Milena",
        "--data-format=LEI16@16000",
        "-o",
        file,
        mode === "video"
          ? "Посмотри отрывок. Опиши события, звуки и слова."
          : mode === "speech"
            ? "Послушай и повтори за мной дословно."
            : "Сравни кадры. Что происходит? Опиши движение и цвета.",
      ],
      { timeout: 4000 },
    );
    const wav = await fs.readFile(file);
    for (let i = 12; i + 8 <= wav.length;) {
      const size = wav.readUInt32LE(i + 4);
      if (
        wav.toString("ascii", i, i + 4) === "data" &&
        size &&
        size <= 32000 * 8 &&
        i + 8 + size <= wav.length
      ) {
        const pcm = Buffer.alloc(Math.ceil(size / 32000) * 64000);
        for (let j = 0; j + 1 < size; j += 2)
          pcm.writeFloatLE(wav.readInt16LE(i + 8 + j) / 32768, j * 2);
        return pcm;
      }
      i += 8 + size + (size % 2);
    }
    throw Error("Invalid speech cue");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const cached = new Map();
module.exports = (media = "screen") => {
  if (!cached.has(media))
    cached.set(
      media,
      render(media).catch((error) => {
        cached.delete(media);
        throw error;
      }),
    );
  return cached.get(media);
};
