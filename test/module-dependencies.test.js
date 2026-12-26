const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Include lazy requires without starting Electron or loading native drivers.
// Dynamic locale lookups and external packages are outside this graph.
test("literal local CommonJS imports in app form an acyclic graph", () => {
  const root = path.join(__dirname, "../app");
  const files = new Set(
    fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".js")),
  );
  const done = new Set(),
    stack = [];
  function visit(file) {
    if (done.has(file)) return;
    if (stack.includes(file))
      assert.fail([...stack.slice(stack.indexOf(file)), file].join(" -> "));
    stack.push(file);
    const code = fs.readFileSync(path.join(root, file), "utf8");
    for (const [, name] of code.matchAll(
      /\brequire\(\s*["'](\.[^"'\n]+)["']\s*\)/g,
    )) {
      const target = path.join(path.dirname(file), name);
      const child = [
        target,
        target + ".js",
        path.join(target, "index.js"),
      ].find((f) => files.has(f));
      if (child) visit(child);
    }
    stack.pop();
    done.add(file);
  }
  for (const file of files) visit(file);
});
