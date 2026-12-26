const test = require("node:test");
const assert = require("node:assert/strict");
const {
  NanoGPT,
  nanoModels,
  nanoUsage,
  deviceLogin,
} = require("../app/nanogpt");
const { createAgent } = require("../app/agent");
const {
  saveConfig,
  readKey,
  credentials,
  takeProviderEnvironment,
  availableKey,
} = require("../app/providers");
const key = "sk-nano-example-only";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
const prefs = {
  provider: "nanogpt",
  key,
  model: "deepseek/deepseek-v4.1-flash-1214-uncensored",
  preferences: "",
};

test("NanoGPT has isolated credentials and never inherits custom endpoint or approvals", () => {
  const custom = saveConfig(
    {},
    {
      ...prefs,
      provider: "custom",
      key: "unrelated",
      baseUrl: "https://example.org/v1",
      reviewMode: "automatic",
      autoBrowser: true,
    },
    storage,
    {},
  );
  const config = saveConfig(
    custom,
    { ...prefs, reviewMode: "automatic", autoBrowser: true },
    storage,
    {},
  );
  assert.equal(config.reviewMode, "all");
  assert.equal(config.autoBrowser, false);
  assert.equal(readKey("nanogpt", config, storage, {}), key);
  assert.equal(readKey("custom", config, storage, {}), "unrelated");
  assert.equal(JSON.stringify(credentials(config, {})).includes(key), false);
  const env = { NANOGPT_API_KEY: key };
  const isolated = takeProviderEnvironment(env);
  assert.equal(env.NANOGPT_API_KEY, undefined);
  assert.equal(availableKey({}, isolated), "nanogpt");
  assert.equal(readKey("nanogpt", {}, null, isolated), key);
  assert.throws(() => saveConfig({}, prefs, storage, isolated), /environment/);
  assert.throws(
    () => saveConfig({}, { ...prefs, provider: "deepseek" }, storage, {}),
    /NanoGPT/,
  );
  for (const wrong of ["sk-nano-mgmt-test", "sk-other", "sk-nano-test\nsecret"])
    assert.throws(
      () => saveConfig({}, { ...prefs, key: wrong }, storage, {}),
      /NanoGPT/,
    );
  const removed = saveConfig(
    config,
    { ...prefs, key: "", remove: true },
    storage,
    {},
  );
  assert.equal(readKey("nanogpt", removed, storage, {}), "");
  assert.equal(readKey("custom", removed, storage, {}), "unrelated");
});
test("NanoGPT streams at the fixed API host without forcing paid routing", async () => {
  const agent = createAgent(key, { available: false }, prefs);
  assert.ok(agent instanceof NanoGPT);
  agent.close();
  const answers = [];
  const client = new NanoGPT(
    key,
    {
      ...prefs,
      baseUrl: "https://example.org",
      arm() {},
      status() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,QQ==",
      act: assert.fail,
      error: assert.fail,
      done: (t) => answers.push(t),
    },
    async (url, opts) => {
      assert.equal(url, "https://api.nano-gpt.com/api/v1/chat/completions");
      assert.deepEqual(opts.headers, {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      });
      assert.equal(opts.redirect, "error");
      const body = JSON.parse(opts.body);
      assert.equal(body.model, prefs.model);
      assert.equal(body.stream, true);
      assert.equal(body.parallel_tool_calls, false);
      assert.equal(body.provider, undefined);
      assert.equal(body.messages.at(-1).content.at(-1).type, "image_url");
      assert.ok(body.tools.length);
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"Готово"},"finish_reason":"stop"}]}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  await client.ask("Что на экране?");
  assert.deepEqual(answers, ["Готово"]);
  client.close();
});
test("public catalog selects available vision and tools models, prioritizes included IDs", async () => {
  const model = { capabilities: { vision: true, tool_calling: true } };
  const list = await nanoModels(async (url, options) => {
    assert.equal(url, "https://api.nano-gpt.com/api/v1/models?detailed=true");
    assert.equal(options.headers, undefined);
    return Response.json({
      data: [
        { ...model, id: "a", subscription: { included: false } },
        { ...model, id: "b", subscription: { included: true } },
        { ...model, id: "c", available: false },
        { id: "d", capabilities: { vision: true } },
        { id: "e", capabilities: { tool_calling: true } },
      ],
    });
  });
  assert.deepEqual(list, [
    { id: "b", included: true },
    { id: "a", included: false },
  ]);
});
test("usage ignores degraded counters and never forwards arbitrary fields", async () => {
  const result = await nanoUsage(key, async (url, options) => {
    assert.equal(url, "https://api.nano-gpt.com/api/v1/subscription/usage");
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.equal(options.redirect, "error");
    return Response.json({
      dailyInputTokens: { remaining: 0 },
      weeklyInputTokens: { remaining: 200, degraded: true },
      routing: { recommendedMode: "paygo" },
      secret: key,
    });
  });
  assert.deepEqual(result, { day: 0, week: null, mode: "paygo" });
});
const start = {
  user_code: "1234-ABCD",
  device_code: "secret",
  interval: 1,
  expires_in: 30,
  verification_uri_complete: "https://example.org/bad",
};
test("device flow validates the origin, polls until approval and keeps device secrets out of the browser", async () => {
  let polls = 0;
  const result = await deviceLogin(
    new AbortController().signal,
    (url, code) => {
      assert.equal(url, "https://nano-gpt.com/cli-login/verify?code=1234-ABCD");
      assert.equal(code, start.user_code);
    },
    async (url, opts) => {
      assert.equal(opts.redirect, "error");
      if (url === "https://nano-gpt.com/api/cli-login/start")
        return Response.json(start);
      assert.equal(url, "https://nano-gpt.com/api/cli-login/poll");
      assert.equal(JSON.parse(opts.body).device_code, start.device_code);
      return ++polls === 1
        ? Response.json({ status: "authorization_pending" }, { status: 202 })
        : Response.json({ status: "approved", key });
    },
  );
  assert.equal(result, key);
  assert.equal(polls, 2);
});
test("cancel and malformed device codes cannot deliver credentials", async () => {
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(
    deviceLogin(
      controller.signal,
      () => controller.abort(),
      async () => {
        count++;
        return Response.json(start);
      },
    ),
    { name: "AbortError" },
  );
  assert.equal(count, 1);
  await assert.rejects(
    deviceLogin(new AbortController().signal, assert.fail, async () =>
      Response.json({ ...start, user_code: "?secret" }),
    ),
    /Invalid/,
  );
});

test("an expired device approval never yields a key or repeats polling", async () => {
  let requests = 0;
  await assert.rejects(
    deviceLogin(
      new AbortController().signal,
      () => {},
      async () => {
        if (!requests++) return Response.json(start);
        return Response.json({ status: "expired", key }, { status: 410 });
      },
    ),
    /not approved/,
  );
  assert.equal(requests, 2);
});

test("visual navigation and comments opt out of reasoning on supported DeepSeek", () => {
  const client = new NanoGPT(key, prefs, assert.fail);
  assert.equal(client.options().reasoning_effort, undefined);
  assert.equal(client.options({ navigation: true }).reasoning_effort, "none");
  assert.equal(client.options({ comment: true }).reasoning_effort, "none");
  assert.equal(client.options({ comment: true }).max_tokens, undefined);
  client.model = "other/model";
  assert.equal(
    client.options({ navigation: true }).reasoning_effort,
    undefined,
  );
});
