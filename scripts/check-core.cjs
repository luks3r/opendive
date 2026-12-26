// Offline semantic probe. No desktop driver, no network and no real input.
const path = require("node:path");
const { LiveWorker } = require("../app/live-executor");
const { AgentCore } = require("../app/agent-core");
const worker = new LiveWorker(
  path.resolve("vendor/live/venv/bin/python"),
  path.resolve("scripts/live-worker.py"),
  "",
);
const signal = new AbortController().signal;
const record = (action) => ({ message: action, verified: true });
async function probe(goal) {
  const core = new AgentCore({
    enabled: () => true,
    singleTurn() {},
    app: () => "Phi",
    scope: () => 1,
    phi: () => true,
    infer: async (data) => (await worker.request("planner", data, signal)).text,
    preferences: () => "",
    media: async (action, s, f, args) =>
      record(action + " " + (args?.index ?? "")),
    visual: async ({ action }) => record(action ?? "gesture"),
  });
  const decisions = [];
  const client = {
    frame: async () =>
      "data:image/png;base64," +
      require("node:fs").readFileSync("test/fixtures/live-next.png", "base64"),
    navigateFeed: async (feed) => record(feed.key),
    trace: (name, d) => {
      if (name === "agent.decision") decisions.push(d.text);
    },
  };
  const start = Date.now();
  const turn = await core.start(client, goal, signal, null, {
    probe: { id: "a" },
  });
  console.log(
    JSON.stringify({
      goal,
      decisions,
      ms: Date.now() - start,
      outcome: turn.result?.message ?? turn.inspection ?? "delegate",
    }),
  );
}
async function run() {
  await worker.warm("planner");
  for (const goal of [
    "А можешь вот на это видео слева сверху кликнуть, на котором девочка-акула?",
    "Так, наведи мышку на видео с этой девочкой-акулой.",
    "Открой видео с девочкой-акулой.",
    "Move the cursor over the green button without clicking.",
    "Мими, наведи мышь на левую картинку.",
    "Мими, кликни по синей кнопке",
    "Сравни цены в двух вкладках и выбери, что выгоднее",
    "А вот тут ты что видишь?",
    "Как думаешь, для чего эта штука может быть нужна?",
    "Я приблизил. Посмотри ещё раз.",
    "наведи мышку на первый шортс",
    "наведись на второй шортс, только не кликай",
    "ключи следующий шортс",
    "включи ка следующий шортс",
    "этот я уже видел давай дальше",
    "не следующий, тот что до него",
    "не переключай ничего",
    "просто скажи как переключить шортс, сам не трогай",
    "что сейчас происходит в видео?",
    "поставь на паузу",
    "листни… а хотя стой, этот оставь",
    "открой предпоследний шортс",
    "включи четвертый шортс слева",
    "покажи где Next",
    "что из этого мне посмотреть",
    "skip this one",
    "найди мне кофейню рядом",
    "Мими, покажи где Next",
    "Мими, нажми Next",
    "Мими, давай что там дальше",
  ])
    await probe(goal);
}
run().finally(() => worker.close());
