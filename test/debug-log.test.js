const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { debugLog, decision, result } = require("../app/debug-log");
test("correlate debug events without copying transport, media, typed values or credentials", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mimi-debug-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "debug.jsonl"),
    write = debugLog(file);
  const task = {
    at: Date.now(),
    route: "provider",
    steps: [{ action: "click", state: "Sent", text: "PRIVATE" }],
  };
  await write(task, "start", {
    selected: "B",
    key: "PRIVATE",
    authorization: "PRIVATE",
    provider: "nanogpt",
  });
  await write(task, "provider.request", {
    system: "Task instructions",
    prompt: "четвертый слева sk-PRIVATE",
    observation: [
      { type: "image_url", image_url: { url: "PRIVATE" } },
      { type: "text", text: "https://site.test/?a=PRIVATE" },
    ],
  });
  await write(
    task,
    "provider.response",
    decision({
      reasoning_content: "PRIVATE",
      tool_calls: [
        {
          function: {
            name: "desktop",
            arguments: JSON.stringify({
              steps: [
                { action: "click", x: 701, y: 655 },
                { action: "type", text: "PRIVATE" },
              ],
            }),
          },
        },
      ],
    }),
  );
  await write(task, "end", result(task, true));
  await write({ at: Date.now() }, "start", {});
  const raw = await fs.readFile(file, "utf8");
  assert.doesNotMatch(raw, /PRIVATE/);
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(rows[0].id, rows[3].id);
  assert.notEqual(rows[0].id, rows[4].id);
  assert.equal(rows[0].data.selected, "B");
  assert.match(rows[1].data.prompt, /четвертый/);
  assert.equal(rows[2].data.calls[0].steps[0].x, 701);
  assert.equal(rows[3].data.route, "provider");
});
