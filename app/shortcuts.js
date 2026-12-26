// Each phrase maps to one action. Keep unrecognized clauses intact for the model.
const keys = {
  "следующая вкладка": "ctrl+tab",
  "предыдущая вкладка": "ctrl+shift+tab",
  "новая вкладка": "primary+t",
  "new tab": "primary+t",
  "open a new tab": "primary+t",
  "open new tab": "primary+t",
  "next tab": "ctrl+tab",
  "previous tab": "ctrl+shift+tab",
  "last tab": "primary+9",
  "reopen closed tab": "primary+shift+t",
  "reopen the last tab": "primary+shift+t",
  "address bar": "primary+l",
  "select the address bar": "primary+l",
  "focus the address bar": "primary+l",
  "find on page": "primary+f",
  "find on this page": "primary+f",
  "zoom in": "primary+=",
  "zoom out": "primary+-",
  "reset zoom": "primary+0",
  "actual size": "primary+0",
  "page down": "pagedown",
  "page up": "pageup",
  "select all": "primary+a",
  "copy selection": "primary+c",
  "copy the selection": "primary+c",
  "copy selected text": "primary+c",
  "bold the selection": "primary+b",
  "bold selected text": "primary+b",
  "italicize the selection": "primary+i",
  "italicize selected text": "primary+i",
  "underline the selection": "primary+u",
  "underline selected text": "primary+u",
};
const navigation = {
  "go back": ["primary+[", "alt+left"],
  "go forward": ["primary+]", "alt+right"],
  "switch apps": ["primary+tab", "alt+tab"],
  "scroll to the top": ["primary+up", "ctrl+home"],
  "scroll to the bottom": ["primary+down", "ctrl+end"],
  "start of line": ["primary+left", "home"],
  "end of line": ["primary+right", "end"],
  "select to the start of the line": ["primary+shift+left", "shift+home"],
  "select to the end of the line": ["primary+shift+right", "shift+end"],
  "select previous word": ["alt+shift+left", "ctrl+shift+left"],
  "select next word": ["alt+shift+right", "ctrl+shift+right"],
};
const press = (text) => ({ action: "press", text });
function shortcut(text, platform) {
  if (Object.hasOwn(navigation, text))
    return press(navigation[text][platform === "darwin" ? 0 : 1]);
  if (Object.hasOwn(keys, text)) return press(keys[text]);
  const relative =
    /^(?:go|switch) to (?:the )?((?:next|previous|last) tab)$/.exec(text);
  if (relative) return press(keys[relative[1]]);
  const tab = /^(?:go to |switch to )?tab ([1-9])$/.exec(text);
  if (tab) return press("primary+" + tab[1]);
  const ruArrow = /^нажми (?:клавишу )?стрелку (вверх|вниз|влево|вправо)$/.exec(
    text,
  );
  if (ruArrow)
    return press(
      { вверх: "up", вниз: "down", влево: "left", вправо: "right" }[ruArrow[1]],
    );
  const ruScroll =
    /^(?:прокрути|пролистай|скролль)(?: страницу)? (вверх|вниз)$/.exec(text);
  if (ruScroll)
    return { action: "scroll", dy: ruScroll[1] === "вверх" ? -600 : 600 };
  const arrow = /^press (?:the )?(left|right|up|down) arrow(?: key)?$/.exec(
    text,
  );
  if (arrow) return press(arrow[1]);
  const scroll =
    /^scroll (up|down)(?: (a (?:little(?: bit)?|bit)(?: more)?|more|again|\d+))?$/.exec(
      text,
    );
  if (scroll) {
    const [, direction, amount] = scroll;
    const dy = amount?.startsWith("a ")
      ? 200
      : !amount || amount === "more" || amount === "again"
        ? 600
        : Number(amount);
    return { action: "scroll", dy: direction === "up" ? -dy : dy };
  }
  if (/^(?:right|double)[ -]click$/.test(text))
    return {
      action: text.startsWith("right") ? "right_click" : "double_click",
    };
  if (/^(?:take a |copy a )?screenshot$/.test(text))
    return { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 };
}
const isStop = (text) =>
  /^(?:стоп|остановись|останови выполнение)[.!]?$/iu.test(text.trim());
const livePrefix =
  /^(?:ми[ -]?ми|mimi|локально)(?=\s|[,:.!?…—-]|$)[,:.!?…—-]*\s*/iu;
// This identifies relative navigation, not a global key binding. Only a
// focused player with known keyboard behavior may skip the visual decision.
function feedNavigation(text) {
  if (typeof text !== "string") return;
  const request = text
    .toLowerCase()
    .trim()
    .replace(livePrefix, "")
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "")
    .replace(/^пожалуйста,? /, "")
    .replace(/,? пожалуйста$/, "")
    .replace(
      /^(включи|ключи|покажи|открой|листни|переключи|перелистни|пролистай)(?:-| )ка,? /,
      "$1 ",
    )
    .replace(/^ключи /, "включи ")
    .replace(/шорст$/, "шортс");
  const ru =
    /^(?:(?:включи|покажи|открой|листни|перелистни|пролистай|перейди на|переключи(?: на)?|переключись на|можешь (?:включить|показать|открыть|переключить на)) )?(следующий|следующее|предыдущий|предыдущее) (?:шортс?|shorts?|рилс|reels?|ролик|видео|клип)$/.exec(
      request,
    );

  const en =
    /^(?:(?:play|show|open|go to|switch to) )?(?:the )?(next|previous) (?:shorts?|reel|clip|video)$/.exec(
      request,
    );
  if (!ru && !en) return;
  return {
    key: (ru ? ru[1].startsWith("след") : en[1] === "next") ? "down" : "up",
    kind: /(?:рилс|reels?)$/.test(request)
      ? "reel"
      : /(?:шортс?|shorts?)$/.test(request)
        ? "short"
        : "video",
  };
}
// An explicit relative command authorizes one gesture, never a sequence.
function feedStep(step, { key, kind }) {
  if (step?.action === "press") return step.text === key ? step : undefined;
  if (step?.x == null || step.y == null) return;
  if (step.action === "click" && kind !== "short") return step;
  const direction = key === "down" ? 1 : -1;
  // Cua translates 120 units into one wheel notch.
  if (step.action === "scroll" && Math.sign(step.dy) === direction)
    return { ...step, dy: direction * 120 };
}
module.exports = { isStop, shortcut, feedNavigation, feedStep, livePrefix };
