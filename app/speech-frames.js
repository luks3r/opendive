const { setTimeout: delay } = require("node:timers/promises");

// The recognizer owns the lifetime of a preview. No capture backlog, even
// when a new utterance starts while macOS is still returning the previous one.
class SpeechFrames {
  constructor(target, capture) {
    this.target = target;
    this.capture = capture;
  }
  start() {
    this.stop();
    const turn = (this.turn = {});
    const sample = async () => {
      if (turn !== this.turn || turn.finished) return;
      try {
        const at = performance.now();
        const target = this.target();
        if (!target || (turn.target && target !== turn.target)) {
          turn.changed = !!turn.target;
          turn.latest = null;
          return;
        }
        turn.target = target;
        if (this.reading) {
          this.timer = setTimeout(sample, 40);
          return;
        }
        this.reading = true;
        try {
          const pending = this.capture();
          turn.latest = { at, pending };
          await pending;
        } finally {
          this.reading = false;
        }
        if (turn === this.turn && !turn.finished)
          this.timer = setTimeout(
            sample,
            Math.max(20, 160 - (performance.now() - at)),
          );
      } catch (error) {
        turn.error = error;
        turn.latest = null;
      }
    };
    void sample();
  }
  pause() {
    clearTimeout(this.timer);
    if (this.turn) this.turn.finished = true;
  }
  finish() {
    this.pause();
    const turn = this.turn;
    if (!turn) return;

    const matches = () => {
      if (this.turn !== turn) throw new DOMException("Cancelled", "AbortError");
      if (turn.error) throw turn.error;
      return !turn.target || turn.target === this.target();
    };
    let latest = turn.latest;
    turn.latest = null;
    let deadline;
    return {
      check: () => {
        if (matches() && !turn.changed) return true;
        latest = null;
        return false;
      },
      // Never rebind a spoken action to the window on a different Space.
      // Share a single wait budget across recognition and the first request.
      wait: async (signal) => {
        deadline ??= performance.now() + 20000;
        let stable;
        while (performance.now() < deadline) {
          signal.throwIfAborted();
          if (matches()) {
            stable ??= performance.now();
            if (performance.now() - stable >= 250) {
              turn.changed = false;
              return true;
            }
          } else stable = undefined;
          await delay(100, undefined, { signal });
        }
        return false;
      },
      read: () => {
        const current = latest;
        latest = null;
        if (
          turn !== this.turn ||
          !current ||
          performance.now() - current.at >= 180
        )
          return;
        return current.pending;
      },
    };
  }
  stop() {
    clearTimeout(this.timer);
    this.turn = null;
  }
}
module.exports = SpeechFrames;
