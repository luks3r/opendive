const digits =
  "ноль один два три четыре пять шесть семь восемь девять десять".split(" ");
const targets =
  "нуля одного двух трёх четырёх пяти шести семи восьми девяти десяти".split(
    " ",
  );
const english = "zero one two three four five six seven eight nine ten".split(
  " ",
);
function number(word, forms) {
  if (/^\d{1,3}$/u.test(word)) return Number(word);
  return Math.max(forms.indexOf(word), english.indexOf(word));
}

// Only a completed user request can establish a target. Never infer one
// from screen notes, a speech draft or a model-generated plan.
function unfinished(request, answer) {
  const text = request.trim().toLowerCase();
  if (
    /(?:не продолжай|не считай|стоп|погоди|подожди|жди|пауза|помолчи|по очереди|stop|wait|pause|take turns|don't)/u.test(
      text,
    )
  )
    return;
  const goal = text.match(
    /^(?:(?:мими|mimi|пожалуйста|please)[, ]+)*(?:(?:по|до|про)?считай|count)(?: (?:от|from) [а-яёa-z0-9]+)? (?:до|to) ([а-яёa-z0-9]+)[!.?, ]*$/u,
  );
  if (goal) {
    const target = number(
      goal[1].replace("трех", "трёх").replace("четырех", "четырёх"),
      targets,
    );
    const sequence = answer.toLowerCase().match(/[а-яёa-z0-9]+/gu) || [];
    const current = number(sequence.at(-1), digits);
    if (target >= 0 && current >= 0) {
      if (
        current >= target ||
        sequence.some((word) => number(word, digits) < 0)
      )
        return;
      return { current, target };
    }
  }
  if (/(?:…|\.{3})[»"’”)]*\s*$/u.test(answer)) return {};
}
// Driven by observer ticks and new speech drafts. A quiet screen does not
// generate periodic requests. Compare small RGB previews, ignoring alpha.
function changed(a, b) {
  if (!a || a.length !== b.length) return true;
  let sum = 0;
  for (let i = 0; i < b.length; i += 4)
    for (let k = i; k < i + 3; k++) sum += Math.abs(a[k] - b[k]);
  return sum > b.length * 0.75 * 9;
}
class Initiative {
  constructor({ scope, ready, preview, ask, publish, log, speaking }) {
    Object.assign(this, { scope, ready, preview, ask, publish, log, speaking });
    this.next = this.nextSpeech = this.retryAt = 0;
    this.requests = [];
    this.first = true;
  }
  replied(text, now = performance.now(), request = "") {
    const progress = this.speaking && unfinished(request, text);
    this.followUp = progress ? { at: now + 2000, progress } : undefined;
  }
  pause() {
    this.followUp = undefined;
    this.pending?.abort();
    this.since = undefined;
  }
  observe(timeline) {
    // A delayed failure must only pause the session that launched this tick.
    void this.tick(timeline).catch(() => this.pause());
  }
  async tick(timeline, now = performance.now()) {
    const turn = this.speaking?.();
    const valid = () =>
      this.scope &&
      timeline.scope === this.scope &&
      turn === this.speaking?.() &&
      this.ready(turn);
    if (!valid()) return this.pause();
    if (turn) this.since = this.followUp = undefined;
    else this.since ??= now;
    if (this.followUp !== undefined && now > this.followUp.at + 8000)
      this.followUp = undefined;
    const continuing = this.followUp !== undefined;
    if (continuing && now < this.followUp.at) return;
    this.requests = this.requests.filter((at) => now - at < 60000);
    if (this.pending || now < this.retryAt || this.requests.length >= 4) return;
    if (turn) {
      // A new utterance may preempt the idle cooldown. Never pile up
      // interjections or send the same unfinished thought repeatedly.
      if (
        turn.interjected ||
        now < this.nextSpeech ||
        (!turn.text?.trim() && !/\S+\s+\S+/u.test(turn.partial || ""))
      )
        return;
    } else if (
      !continuing &&
      (now < this.next ||
        (!this.speaking && now - this.since < 3000) ||
        (this.speaking && this.requests.length >= 3))
    )
      return;
    let clip;
    if (continuing) {
      clip = {
        content: [],
        ages: [],
        continuing: true,
        progress: this.followUp.progress,
      };
      this.followUp = undefined;
    } else if (turn) {
      clip = {
        content: [],
        ages: [],
        notes: turn.text,
        micPeakDbFS: turn.peakDb,
        partial: turn.partial || "",
      };
    } else {
      clip = timeline.select(
        this.scope,
        {
          source: "screen",
          count: 2,
          anchor: "now",
          end_ago: 0,
          seconds: this.speaking ? 5 : Math.min(5, (now - this.since) / 1000),
        },
        now,
        now,
      );
      if (!clip) return;
      clip.appSound = timeline.appSound(this.scope, now);
      if (!clip.ages.length || clip.ages.at(-1) > 1400) {
        if (!clip.notes || clip.notes === this.notes) return;
        // A static display can stop producing frames while sound continues.
        clip.content = [];
        clip.ages = [];
      } else {
        const frame = this.preview(clip.content.at(-1).image_url.url);
        if (
          !frame?.length ||
          (!changed(this.frame, frame) &&
            (!clip.notes || clip.notes === this.notes))
        )
          return;
        this.frame = frame;
      }
      this.notes = clip.notes;
    }
    if (!valid()) return;
    const task = { at: Date.now() };
    const controller = (this.pending = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(turn ? 4000 : 12000),
    ]);
    this.requests.push(now);
    if (turn) {
      turn.interjected = true;
      this.nextSpeech = now + 8000;
    }
    this.next = now + 15000;
    this.log(task, "initiative.request", {
      first: this.first,
      duringSpeech: !!turn,
      continuing,
      ages: clip.ages,
      notes: !!clip.notes,
    });
    try {
      const answer = await this.ask(clip, this.first, signal);
      if (signal.aborted || !valid()) return;
      this.first = false;
      const posted =
        !!answer && answer !== this.last && this.publish(answer) === true;
      if (posted) {
        this.last = answer;
        if (!continuing && !turn) this.replied(answer);
      }
      this.log(task, "initiative.result", { posted });
    } catch (error) {
      if (!controller.signal.aborted && !signal.aborted) {
        this.retryAt = now + 60000;
        this.log(task, "initiative.error", {
          name: error.name,
          status: error.status,
        });
      }
    } finally {
      if (controller.signal.aborted) this.log(task, "initiative.cancel", {});
      this.pending = undefined;
    }
  }
}
module.exports = Initiative;
