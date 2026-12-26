// Helper process only. AX identities are retained locally. No window titles, field
// contents, AXValue attributes or native pointers leave this adapter.
const { randomUUID } = require("node:crypto");
const { cleanName } = require("./map");

const roles = new Map([
  ["AXButton", "button"],
  ["AXLink", "link"],
  ["AXCheckBox", "checkbox"],
  ["AXTab", "tab"],
  ["AXTabButton", "tab"],
  ["AXRadioButton", "radio"],
  ["AXMenuItem", "menuitem"],
  ["AXSwitch", "switch"],
]);
const containers = new Set([
  "AXGroup",
  "AXToolbar",
  "AXWebArea",
  "AXScrollArea",
  "AXSplitGroup",
  "AXTabGroup",
  "AXRadioGroup",
  "AXSheet",
  "AXDrawer",
  "AXPopover",
  "AXList",
  "AXTable",
  "AXOutline",
  "AXRow",
  "AXCell",
  "AXGrid",
  "AXMenu",
]);
const fields = ["id", "role", "name", "x", "y", "width", "height", "selected"];
const same = (a, b) => fields.every((key) => a[key] === b?.[key]);

function createAdapter(lib, ownerPid = process.pid) {
  const bind = (prototype) => lib.func(prototype);
  const trusted = bind("bool AXIsProcessTrusted(void)");
  const system = bind("void *AXUIElementCreateSystemWide(void)");
  const getPid = bind("int AXUIElementGetPid(void *, _Out_ int *)");
  const timeout = bind("int AXUIElementSetMessagingTimeout(void *, float)");
  const attribute = bind(
    "int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)",
  );
  const multiple = bind(
    "int AXUIElementCopyMultipleAttributeValues(void *, void *, uint32_t, _Out_ void **)",
  );
  const children = bind(
    "int AXUIElementCopyAttributeValues(void *, void *, long, long, _Out_ void **)",
  );
  const hit = bind(
    "int AXUIElementCopyElementAtPosition(void *, float, float, _Out_ void **)",
  );
  const actions = bind("int AXUIElementCopyActionNames(void *, _Out_ void **)");
  const unbox = bind("bool AXValueGetValue(void *, uint32_t, void *)");
  const retain = bind("void *CFRetain(void *)");
  const release = bind("void CFRelease(void *)");
  const equal = bind("bool CFEqual(void *, void *)");
  const type = bind("unsigned long CFGetTypeID(void *)");
  const numberType = bind("unsigned long CFNumberGetTypeID(void)")();
  const number = bind("bool CFNumberGetValue(void *, int, _Out_ int *)");
  const bool = bind("bool CFBooleanGetValue(void *)");
  const length = bind("long CFStringGetLength(void *)");
  const makeString = bind(
    "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
  );
  const getString = bind(
    "bool CFStringGetCString(void *, void *, long, uint32_t)",
  );
  const makeArray = bind("void *CFArrayCreate(void *, void **, long, void *)");
  const count = bind("long CFArrayGetCount(void *)");
  const at = bind("void *CFArrayGetValueAtIndex(void *, long)");
  const elementType = bind("unsigned long AXUIElementGetTypeID(void)")();
  const arrayType = bind("unsigned long CFArrayGetTypeID(void)")();
  const stringType = bind("unsigned long CFStringGetTypeID(void)")();
  const booleanType = bind("unsigned long CFBooleanGetTypeID(void)")();
  const valueType = bind("unsigned long AXValueGetTypeID(void)")();
  const urlType = bind("unsigned long CFURLGetTypeID(void)");
  const urlString = bind("void *CFURLGetString(void *)");
  const utf8 = 0x08000100;

  function string(ref, limit = 96) {
    if (!ref || type(ref) !== stringType || length(ref) > limit) return "";
    const buf = Buffer.alloc(limit * 4 + 1);
    if (!getString(ref, buf, buf.length, utf8)) return "";
    const text = buf.toString("utf8", 0, buf.indexOf(0));
    return text.length === length(ref) ? text : "";
  }
  function flag(ref) {
    return ref != null && type(ref) === booleanType ? bool(ref) : null;
  }
  function pid(el) {
    const out = [0];
    return el && type(el) === elementType && !getPid(el, out) ? out[0] : 0;
  }
  function bounds(position, size) {
    // kAXValueTypeCGPoint and kAXValueTypeCGSize both store two CGFloats.
    const point = new Float64Array(2),
      extent = new Float64Array(2);
    if (
      !position ||
      !size ||
      type(position) !== valueType ||
      type(size) !== valueType ||
      !unbox(position, 1, point) ||
      !unbox(size, 2, extent)
    )
      return null;
    const [x, y] = point,
      [width, height] = extent;
    return [x, y, width, height].every(Number.isFinite) &&
      width > 0 &&
      height > 0
      ? { x, y, width, height }
      : null;
  }

  let saved;
  function dispose() {
    if (!saved) return;
    for (const { el } of saved.items) release(el);
    release(saved.win);
    saved = undefined;
  }

  function run(target, signal) {
    const reading = target === null;
    const fail = reading ? null : false;
    const previousSnapshot = saved;
    const deadline = performance.now() + (reading ? 160 : 240);
    const owned = [],
      keys = new Map();
    function check() {
      if (signal?.aborted || performance.now() >= deadline)
        throw Error("AX cancelled");
    }
    function own(ref) {
      if (!ref) throw Error("Missing AX result");
      owned.push(ref);
      return ref;
    }
    function key(name) {
      if (!keys.has(name)) keys.set(name, own(makeString(null, name, utf8)));
      return keys.get(name);
    }
    function copy(fn, el, ...args) {
      check();
      const out = [null];
      if (fn(el, ...args, out)) return null;
      return own(out[0]);
    }
    function read(el, ...names) {
      const id = names.join();
      if (!keys.has(id))
        keys.set(id, own(makeArray(null, names.map(key), names.length, null)));
      const values = copy(multiple, el, keys.get(id), 0);
      if (
        !values ||
        type(values) !== arrayType ||
        count(values) !== names.length
      )
        return [];
      return names.map((_, i) => at(values, i));
    }

    try {
      check();
      if (!trusted()) return fail;
      const desktop = own(system());
      function focus() {
        const app = copy(attribute, desktop, key("AXFocusedApplication"));
        const owner = pid(app);
        // Setting a timeout on the system-wide object changes the entire
        // process. Limit individual application/element calls instead.
        if (
          owner <= 0 ||
          owner === ownerPid ||
          owner === process.pid ||
          timeout(app, 0.04)
        )
          return null;
        const [front, hidden, win] = read(
          app,
          "AXFrontmost",
          "AXHidden",
          "AXFocusedWindow",
        );
        if (
          flag(front) !== true ||
          flag(hidden) !== false ||
          pid(win) !== owner ||
          timeout(win, 0.04)
        )
          return null;
        const [role, minimized, pos, size] = read(
          win,
          "AXRole",
          "AXMinimized",
          "AXPosition",
          "AXSize",
        );
        const rect = bounds(pos, size);
        if (!rect || string(role) !== "AXWindow" || flag(minimized))
          return null;
        return { win, owner, rect, app };
      }
      const active = focus();
      if (!active) return fail;
      const { win, owner, rect } = active;
      const current = saved && saved.owner === owner && equal(saved.win, win);
      function stillFocused() {
        const latest = focus();
        return (
          latest?.owner === owner &&
          equal(latest.win, win) &&
          Object.keys(rect).every((key) => rect[key] === latest.rect[key])
        );
      }
      // Query a proposed point, never infer a link from the containing page.
      function shortAt(el) {
        const url = copy(attribute, el, key("AXURL"));
        if (!url) return null;
        let value = url;
        if (type(url) !== stringType) {
          if (type(url) !== urlType()) return null;
          value = urlString(url);
        }
        const id = require("../phi-shorts").shortId(string(value, 2048));
        return id && stillFocused() ? { owner, id } : null;
      }
      if (target?.shortLink) {
        let { x, y, viewport } = target.shortLink;
        // A browser viewport excludes toolbars and sidebars. Project only
        // through a measured AXWebArea, then hit-test the projected link.
        if (viewport) {
          if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 100))
            return null;
          let node = copy(
            hit,
            desktop,
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          );
          let web;
          for (let depth = 0; depth < 20 && pid(node) === owner; depth++) {
            if (timeout(node, 0.04)) return null;
            const [role, parent] = read(node, "AXRole", "AXParent");
            if (string(role) === "AXWebArea") {
              web = bounds(...read(node, "AXPosition", "AXSize"));
              break;
            }
            node = parent;
          }
          if (!web) return null;
          x = Math.round(web.x + (x * web.width) / 100);
          y = Math.round(web.y + (y * web.height) / 100);
        }
        if (![x, y].every(Number.isFinite)) return null;
        let el = copy(hit, desktop, x, y);
        for (let i = 0; i < 8 && pid(el) === owner; i++) {
          if (timeout(el, 0.04)) return null;
          const [kind, parent, window] = read(
            el,
            "AXRole",
            "AXParent",
            "AXWindow",
          );
          const role = string(kind);
          if (role === "AXLink") {
            const link = window && equal(window, win) ? shortAt(el) : null;
            return viewport && link ? { ...link, x, y } : link;
          }
          if (!["AXImage", "AXGroup", "AXStaticText"].includes(role))
            return null;
          el = parent;
        }
        return null;
      }
      // Inspect only the focus chain. A page URL alone cannot establish
      // keyboard focus (the address bar, comments or a slider can own it).
      if (target === "focusedShort") {
        let el = copy(attribute, active.app, key("AXFocusedUIElement"));
        for (let depth = 0; depth < 16 && pid(el) === owner; depth++) {
          if (timeout(el, 0.04)) return null;
          const [kind, parent, editable, modal] = read(
            el,
            "AXRole",
            "AXParent",
            "AXEditable",
            "AXModal",
          );
          const role = string(kind);
          if (flag(editable) || flag(modal)) return null;
          if (role === "AXWebArea") return shortAt(el);
          if (
            ![
              "AXGroup",
              "AXVideo",
              "AXStaticText",
              "AXScrollArea",
              "AXButton",
              "AXLink",
              "AXImage",
            ].includes(role)
          )
            return null;
          el = parent;
        }
        return null;
      }
      function hitControl(el, x, y) {
        // Some AX providers hit the caption/icon inside a control. Do not
        // follow an interactive child, a different process or an overlay.
        const top = copy(hit, desktop, x, y);
        if (!top) return false;
        if (equal(el, top)) return true;
        if (pid(top) !== owner || timeout(top, 0.04)) return false;
        const [kind, parent] = read(top, "AXRole", "AXParent");
        return (
          ["AXStaticText", "AXImage"].includes(string(kind)) &&
          pid(parent) === owner &&
          equal(el, parent)
        );
      }

      function inspect(el, enqueue) {
        if (pid(el) !== owner || timeout(el, 0.04)) return null;
        const [kind, sub, hidden, enabled] = read(
          el,
          "AXRole",
          "AXSubrole",
          "AXHidden",
          "AXEnabled",
        );
        const role = string(kind),
          subrole = string(sub);
        if (
          flag(hidden) ||
          flag(enabled) === false ||
          subrole === "AXSecureTextField"
        )
          return null;
        if (containers.has(role)) {
          enqueue?.(el);
          return null;
        }
        if (!roles.has(role) || flag(enabled) !== true) return null;
        // Only request labels on known controls. Never visit a field's children.
        const [parent, pos, size, title, description] = read(
          el,
          "AXWindow",
          "AXPosition",
          "AXSize",
          "AXTitle",
          "AXDescription",
        );
        if (pid(parent) !== owner || !equal(win, parent)) return null;
        const box = bounds(pos, size);
        if (!box) return null;
        if (
          box.x < rect.x ||
          box.x + box.width > rect.x + rect.width ||
          box.y < rect.y ||
          box.y + box.height > rect.y + rect.height
        )
          return null;
        const name = cleanName(string(title) || string(description));
        if (!name) return null;
        // System-wide AX hit testing respects z order, including other apps.
        if (!hitControl(el, box.x + box.width / 2, box.y + box.height / 2))
          return null;
        const canonical =
          subrole === "AXSwitch"
            ? "switch"
            : subrole === "AXTabButton"
              ? "tab"
              : roles.get(role);
        const info = { role: canonical, name, ...box };
        // Query only discrete controls. No editable values or raw AX data.
        if (["checkbox", "switch", "radio", "tab"].includes(canonical)) {
          const [value] = read(
            el,
            canonical === "tab" ? "AXSelected" : "AXValue",
          );
          const bit = flag(value);
          if (bit !== null) info.selected = bit;
          else if (value != null && type(value) === numberType) {
            const out = [0];
            if (
              number(value, 3 /* kCFNumberSInt32Type */, out) &&
              [0, 1].includes(out[0])
            )
              info.selected = !!out[0];
          }
        }
        return info;
      }

      if (!reading) {
        if (!current || target?.window !== saved.id) return false;
        const item = saved.items.find(({ control }) =>
          same(control, target.control),
        );
        if (!item) return false;
        const { el, control } = item;
        const action = key("AXPress");
        if (control.role === "button") {
          const list = copy(actions, el);
          if (!list || type(list) !== arrayType || count(list) > 64)
            return false;
          let supported = false;
          for (let i = 0; i < count(list); i++)
            if (equal(at(list, i), action)) supported = true;
          if (!supported) return false;
        }
        const live = inspect(el);
        if (
          !live ||
          !same({ id: control.id, ...live }, control) ||
          !stillFocused()
        )
          return false;
        check();
        return true;
      }

      const queue = [],
        items = [];
      function enqueue(el) {
        const room = 256 - queue.length;
        if (!room) return;
        const list =
          copy(children, el, key("AXVisibleChildren"), 0, room) ||
          copy(children, el, key("AXChildren"), 0, room);
        if (!list || type(list) !== arrayType) return;
        for (let i = 0; i < Math.min(room, count(list)); i++)
          queue.push(at(list, i));
      }
      enqueue(win);
      for (const el of queue) {
        if (items.length >= 64 || performance.now() > deadline - 30) break;
        const data = inspect(el, enqueue);
        if (!data || items.some((item) => equal(item.el, el))) continue;
        const previous =
          current && saved.items.find((item) => equal(item.el, el));
        items.push({
          el,
          control: { id: previous?.control.id ?? randomUUID(), ...data },
        });
      }
      if (!stillFocused()) return null;
      check();
      const id = current ? saved.id : randomUUID();
      dispose();
      saved = { owner, id, win: retain(win), items };
      for (const item of items) retain(item.el);
      return {
        window: id,
        controls: items.map(({ control }) => ({ ...control })),
      };
    } catch {
      return fail;
    } finally {
      if (reading && saved === previousSnapshot) dispose();
      while (owned.length) release(owned.pop());
    }
  }
  return {
    shortLink: ({ x, y, viewport, signal } = {}) =>
      run({ shortLink: { x, y, viewport } }, signal) || null,
    focusedShort: ({ signal } = {}) => run("focusedShort", signal) || null,
    snapshot: ({ signal } = {}) => run(null, signal),
    matches: (target) => run(target ?? {}, target?.signal),
    dispose,
  };
}

module.exports = { createAdapter };
