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

    const check = () => {
      if (this.turn !== turn) throw new DOMException("Cancelled", "AbortError");
      if (turn.error) throw turn.error;
      if (turn.changed || (turn.target && turn.target !== this.target()))
        throw Error(
          "Активное окно или доступ к экрану изменились. Повторите команду.",
        );
    };
    let latest = turn.latest;
    turn.latest = null;
    return {
      check,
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
