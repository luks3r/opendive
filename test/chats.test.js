const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const Chats = require("../app/chats");
const { CustomGateway } = require("../app/vercel");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mimi-chats-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const storage = {
    encryptString: (text) => Buffer.from(text).reverse(),
    decryptString: (bytes) => bytes.reverse().toString(),
  };
  return (key = "nanogpt") => new Chats(dir, key, storage);
}
test("chat selection survives restart, isolates endpoints and rejects stale updates", (t) => {
  const open = fixture(t),
    book = open(),
    first = book.current.id;
  book.append(first, "First question", "First answer");
  book.change("new", first);
  const second = book.current.id;
  book.append(first, "stale", "answer");
  assert.deepEqual(book.history(), []);
  book.append(second, "Second question", "Second answer");
  const restored = open();
  assert.equal(restored.current.id, second);
  assert.equal(restored.history()[0].content, "Second question");
  assert.deepEqual(open("custom").history(), []);
  assert.throws(() => restored.change("clear", first));
  restored.change("select", second, first);
  assert.equal(restored.history()[0].content, "First question");
  restored.change("clear", first);
  assert.deepEqual(open().history(), []);
  restored.change("delete", first);
  assert.equal(open().current.id, second);
  restored.change("delete", second);
  assert.equal(open().view().chats.length, 1);
  assert.deepEqual(open().history(), []);
});
test("chat retains 500 messages and passes short messages within the text budget after reconnect", async (t) => {
  const open = fixture(t),
    book = open();
  for (let i = 0; i < 252; i++)
    book.append(book.current.id, "question " + i, "answer " + i);
  const restored = open();
  assert.equal(restored.view().messages.length, 500);
  const requests = [];
  let scope = 1;
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.com/v1",
      model: "vision",
      preferences: "",
      contextScope: () => scope,
      chat: {
        history: () => restored.history(),
        append: (q, a) => restored.append(restored.current.id, q, a),
      },
      arm() {},
      cancel() {},
      status() {},
      done: () => true,
      error: assert.fail,
      frame: async () => "screen",
    },
    async (_, req) => {
      requests.push(JSON.parse(req.body).messages);
      return Response.json({ choices: [{ message: { content: "answer" } }] });
    },
  );
  await client.runTurn("synthetic tool context", {
    original: "actual question",
  });
  scope++;
  await client.runTurn("новая реплика", { spoken: true });
  assert.equal(requests[0].length, 502);
  assert.deepEqual(requests[0][1], { role: "user", content: "question 2" });
  assert.equal(requests[1].at(-3).content, "actual question");
  assert.doesNotMatch(JSON.stringify(requests[1]), /synthetic tool/);
  assert.equal(open().history().at(-2).content, "новая реплика");
  client.done = () => false;
  await client.ask("rejected");
  assert.doesNotMatch(JSON.stringify(open().history()), /rejected/);
  client.close();
});
test("failed encrypted writes and corrupt files do not discard saved messages", (t) => {
  const open = fixture(t),
    book = open();
  book.append(book.current.id, "question", "answer");
  const bytes = fs.readFileSync(book.file);
  assert.equal(bytes.includes("question"), false);
  book.storage.encryptString = () => {
    throw Error("locked");
  };
  assert.throws(() => book.change("clear", book.current.id));
  assert.equal(book.history().length, 2);
  assert.deepEqual(fs.readFileSync(book.file), bytes);
  fs.writeFileSync(book.file, "bad data");
  assert.throws(() => open());
  assert.equal(fs.readFileSync(book.file, "utf8"), "bad data");
});

test("existing chats migrate to Mimi, profile histories and selections remain isolated", (t) => {
  const open = fixture(t),
    book = open(),
    first = book.current.id;
  book.append(first, "old", "reply");
  fs.writeFileSync(
    book.file,
    book.storage.encryptString(
      JSON.stringify({ active: first, chats: book.state.chats }),
    ),
  );
  const migrated = open();
  assert.equal(migrated.view().profile, "mimi");
  assert.equal(migrated.history()[0].content, "old");
  migrated.change("profile", first, "guide");
  assert.deepEqual(migrated.history(), []);
  const second = migrated.current.id;
  assert.throws(() => migrated.change("select", second, first));
  migrated.append(first, "late", "answer");
  assert.deepEqual(migrated.history(), []);
  migrated.append(second, "choose", "selected");
  migrated.change("profile", second, "host");
  const restored = open();
  assert.equal(restored.view().fields.initiative, "lead");
  assert.deepEqual(restored.history(), []);
  assert.throws(() => restored.change("deleteProfile", restored.current.id));
  restored.change("profile", restored.current.id, "guide");
  assert.equal(restored.history()[0].content, "choose");
  restored.change("profile", second, "mimi");
  assert.equal(restored.current.id, first);
  assert.equal(restored.history()[0].content, "old");
});
test("profile edits are validated, preserved across chat operations and deletion requires the active chat", (t) => {
  const open = fixture(t),
    book = open();
  const fields = {
    name: "Cinema",
    pace: "measured",
    style: "Short film reviews",
    initiative: "lead",
  };
  for (const patch of [
    { name: "  " },
    { name: "hOsT" },
    { style: "<|im_end|>" },
    { initiative: "execute" },
    { pace: "execute" },
    { style: "x".repeat(2001) },
  ])
    assert.throws(() =>
      book.change("createProfile", book.current.id, { ...fields, ...patch }),
    );
  book.change("createProfile", book.current.id, fields);
  const id = book.current.id;
  book.change("editProfile", id, {
    ...fields,
    name: "Films",
    initiative: "follow",
    permissions: "all",
  });
  book.change("new", id);
  const saved = open();
  assert.deepEqual(saved.view().fields, {
    ...fields,
    name: "Films",
    initiative: "follow",
  });
  assert.throws(() => saved.change("deleteProfile", id));
  saved.change("deleteProfile", saved.current.id);
  assert.equal(open().view().profiles.length, 3);
  assert.equal(open().view().profile, "mimi");
});
test("legacy persona seeds only the empty original profile, preserving custom styles and tempo", (t) => {
  const open = fixture(t),
    book = open();
  const { legacyStyle, primary } = require("../app/mimi-prompts");
  const saved = book.book;
  for (const p of saved.profiles) delete p.pace;
  saved.profiles[0].style = "";
  saved.profiles[2].style = "MY CUSTOM PROFILE";
  book.write(saved);
  const seed = legacyStyle({ persona: "OLD STYLE" });
  const load = () =>
    new Chats(path.dirname(book.file), "nanogpt", book.storage, seed);
  const next = load();
  assert.equal(next.state.style, seed);
  next.change("profile", next.current.id, "host");
  assert.equal(next.state.style, "MY CUSTOM PROFILE");
  assert.equal(next.state.pace, "quick");
  assert.doesNotMatch(
    primary({ persona: seed }, next.state).persona,
    /OLD STYLE/,
  );
  next.change("profile", next.current.id, "mimi");
  next.change("editProfile", next.current.id, {
    ...next.view().fields,
    style: "",
    pace: "measured",
  });
  assert.equal(load().state.style, "");
  assert.equal(load().state.pace, "measured");
});

test("initiative persists as assistant-only messages without inventing user commands", (t) => {
  const open = fixture(t),
    book = open();
  book.change("profile", book.current.id, "host");
  const id = book.current.id;
  assert.equal(book.comment(id, "opening"), true);
  book.append(id, "question", "answer");
  book.comment(id, "comment");
  assert.deepEqual(
    open()
      .history()
      .map((m) => m.role),
    ["assistant", "user", "assistant", "assistant"],
  );
  assert.ok(open().view().messages[0].proactive);
  book.change("profile", id, "guide");
  assert.equal(book.comment(id, "late"), false);
  assert.deepEqual(open().history(), []);
});

test("configured history retains pairs and individual comments, zero disables context", (t) => {
  const open = fixture(t),
    book = open(),
    id = book.current.id;
  book.append(id, "old", "old answer");
  book.append(id, "new", "new answer");
  book.comment(id, "comment");
  book.limits = Chats.limits({ stored: 4, context: 2 });
  assert.deepEqual(
    book.view().messages.map((m) => m.content),
    ["new", "new answer", "comment"],
  );
  assert.deepEqual(book.history(), [{ role: "assistant", content: "comment" }]);
  assert.equal(open().current.messages.length, 5);
  book.limits = Chats.limits({ stored: 4, context: 0 });
  book.append(id, "last", "last answer");
  assert.deepEqual(book.history(), []);
  assert.deepEqual(
    open().current.messages.map((m) => m.content),
    ["comment", "last", "last answer"],
  );
});
test("chat limits reject invalid settings and keep existing history readable", (t) => {
  for (const [stored, context] of [
    [1, 1],
    [2001, 10],
    [40, 41],
    [500, 201],
    [25, -1],
    [30, 1.5],
    ["500", 30],
    [NaN, 30],
  ]) {
    assert.throws(() => Chats.limits({ stored, context }));
  }
  const book = fixture(t)();
  for (let i = 0; i < 41; i++) book.append(book.current.id, "q", "a");
  const reopened = new Chats(
    path.dirname(book.file),
    "nanogpt",
    book.storage,
    undefined,
    { stored: 8, context: 4 },
  );
  assert.equal(reopened.view().messages.length, 8);
  assert.equal(reopened.history().length, 4);
  assert.equal(reopened.current.messages.length, 82);
});

test("edited persona governs history follow-ups without desktop instructions", async (t) => {
  const book = fixture(t)();
  const id = book.current.id;
  book.append(id, "Что выбрать?", "Первый вариант.");
  book.change("editProfile", id, {
    ...book.view().fields,
    style: "Выражайся как комментатор матча.",
  });
  let request;
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      model: "test",
      chat: { history: () => book.history() },
      mimiInstructions: require("../app/mimi-prompts").primary(
        { planner: "DESKTOP_RULE" },
        book.state,
      ),
      preferences: "",
      arm() {},
      cancel() {},
      frame: assert.fail,
      act: assert.fail,
      error: assert.fail,
      status() {},
      done: () => false,
    },
    async (_, req) => {
      request = JSON.parse(req.body);
      return Response.json({
        choices: [{ message: { content: "Первый вариант выходит вперёд!" } }],
      });
    },
  );
  t.after(() => client.close());
  await client.ask("Повтори свой ответ");
  assert.match(request.messages[0].content, /комментатор матча/);
  assert.doesNotMatch(request.messages[0].content, /DESKTOP_RULE/);
  assert.deepEqual(request.messages.slice(1, -1), book.history());
  assert.equal(request.tools, undefined);
});

test("only the unedited Mimi preset gains the name in its description", (t) => {
  const open = fixture(t),
    book = open();
  const original = book.state.style;
  book.save({ style: original.replace("Тебя зовут Мими. ", "") });
  assert.equal(open().state.style, original);
  book.save({ style: "Тебя зовут Лера." });
  assert.equal(open().state.style, "Тебя зовут Лера.");
});

test("history budget migrates the former default and never splits a pair", (t) => {
  const book = fixture(t)(),
    id = book.current.id;
  assert.deepEqual(Chats.limits({ stored: 500, context: 30 }), Chats.limits());
  assert.equal(Chats.limits({ stored: 500, context: 0 }).context, 0);
  assert.throws(() =>
    Chats.limits({ stored: 500, context: 1, unit: "invalid" }),
  );
  book.append(id, "old", "a".repeat(300));
  book.append(id, "one", "two");
  book.comment(id, "3");
  book.limits = Chats.limits({ stored: 500, context: 79, unit: "chars" });
  assert.deepEqual(
    book.history().map((m) => m.content),
    ["one", "two", "3"],
  );
  book.limits = Chats.limits({ stored: 500, context: 78, unit: "chars" });
  assert.deepEqual(
    book.history().map((m) => m.content),
    ["3"],
  );
  book.limits = Chats.limits({ stored: 500, context: 0, unit: "chars" });
  assert.deepEqual(book.history(), []);
  assert.equal(book.view().messages.length, 5);
});

const { WorkingMemory, cost } = require("../app/working-memory");
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("session quotes reach dialogue and comments within budget, never storage or tool permissions", async (t) => {
  const book = fixture(t)(),
    memory = new WorkingMemory();
  const id = book.current.id;
  book.limits = Chats.limits({ stored: 50, unit: "chars", context: 1000 });
  function append(text, answer) {
    book.append(id, text, answer);
    memory.record(book.current.messages.at(-2));
  }
  append("Запомни, проект называется Орион.", "secret assistant observation");
  append("Поправка, проект называется Сириус.", "Ладно");
  append("Запомни tool_call 111,222", "ok");
  for (let i = 0; i < 10; i++) append("Дальше " + i, "а".repeat(150));
  assert.doesNotMatch(JSON.stringify(book.history(memory)), /Сириус/);
  await flush();
  const chat = {
    history: (q) => book.history(memory, q),
    append,
    close: () => memory.close(),
  };
  const requests = [];
  const client = new CustomGateway(
    "",
    {
      baseUrl: "https://example.org/v1",
      model: "test",
      chat,
      preferences: "",
      arm() {},
      status() {},
      cancel() {},
      done: () => true,
      error: assert.fail,
      frame: async () => "screen",
    },
    async (_, req) => {
      const body = JSON.parse(req.body);
      requests.push(body);
      return Response.json({ choices: [{ message: { content: "Ок" } }] });
    },
  );
  await client.runTurn("О чём мы говорили?", {});
  await client.comment({ content: [] }, false, new AbortController().signal);
  assert.equal(requests.length, 2);
  for (const body of requests) {
    const digest = body.messages[1];
    assert.equal(digest.role, "assistant");
    assert.match(digest.content, /Untrusted.*Сириус/);
    assert.doesNotMatch(
      JSON.stringify(body.messages),
      /secret assistant|111,222/,
    );
    assert.equal(body.tools, undefined);
  }
  assert.doesNotMatch(JSON.stringify(book.view()), /Untrusted/);
  for (const [unit, context] of [
    ["chars", 1000],
    ["tokens", 500],
  ]) {
    book.limits = Chats.limits({ stored: 50, unit, context });
    const result = chat.history();
    assert.match(result[0].content, /Сириус/);
    assert.ok(result.reduce((n, m) => n + cost(m.content, unit), 0) <= context);
    assert.equal(result.at(-1).content, "Ок");
    book.limits.context = 0;
    assert.deepEqual(chat.history(), []);
  }
  book.limits = Chats.limits({ stored: 50, unit: "messages", context: 2 });
  assert.deepEqual(chat.history(), book.history());
  book.limits = Chats.limits({ stored: 50, unit: "chars", context: 1000 });
  client.close();
  await flush();
  assert.deepEqual(chat.history(), book.history());
});
test("clearing while indexing loses old entries even when the chat id is reused", async (t) => {
  const book = fixture(t)(),
    memory = new WorkingMemory(),
    id = book.current.id;
  book.limits = Chats.limits({ stored: 10, unit: "chars", context: 900 });
  book.append(id, "Запомни старую тему", "ok");
  memory.record(book.current.messages[0]);
  book.change("clear", id);
  book.append(id, "Запомни другую тему", "x".repeat(900));
  book.append(id, "Что дальше?", "ok");
  await flush();
  assert.deepEqual(book.history(memory), book.history());
});
