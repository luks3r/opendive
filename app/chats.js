const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

const { profiles, profileFields } = require("./mimi-prompts");
function createProfile(fields) {
  const first = empty();
  return { ...fields, active: first.id, chats: [first] };
}
function empty() {
  return { id: randomUUID(), messages: [] };
}

const { recent, history } = require("./working-memory");
const defaults = { stored: 500, context: 32000, unit: "chars" };
const maximum = { stored: 2000, context: 200, chars: 100000, tokens: 32000 };
function limits(input = defaults) {
  const { stored, context, unit = "messages" } = input ?? {};
  const length = unit === "chars" || unit === "tokens";
  if (
    !Number.isInteger(stored) ||
    stored < 2 ||
    stored > maximum.stored ||
    !Number.isInteger(context) ||
    context < 0 ||
    (!length && unit !== "messages") ||
    context > (length ? maximum[unit] : Math.min(stored, maximum.context))
  )
    throw Error("Check the chat and context limits in Mimi settings.");
  // Switch the former default to length-based history once. Explicit
  // message limits (including zero) retain their previous meaning.
  if (input.unit === undefined && context === 30)
    return { ...defaults, stored };
  return { stored, context, unit };
}

// One encrypted file per destination. No transcript, title or gateway URL
// appears in the filename. A failed write must leave the last file intact.
class Chats {
  static limits = limits;
  static maximum = maximum;
  constructor(dir, destination, storage, legacyStyle, settings) {
    this.limits = limits(settings);
    this.storage = storage;
    const key = createHash("sha256").update(destination).digest("hex");
    this.file = path.join(dir, "chats-" + key + ".bin");
    this.book = { selected: "mimi", profiles: profiles.map(createProfile) };
    if (legacyStyle) this.state.style = legacyStyle;
    if (fs.existsSync(this.file)) {
      const saved = JSON.parse(
        storage.decryptString(fs.readFileSync(this.file)),
      );
      // Legacy chat files contain just the original assistant's conversations.
      if (saved.profiles) this.book = saved;
      else
        Object.assign(this.state, { active: saved.active, chats: saved.chats });
      if (!this.state || !this.book.profiles.some((p) => p.id === "mimi"))
        throw Error("Invalid profile");
      for (const data of this.book.profiles) {
        if (data.pace === undefined) {
          const preset = profiles.find((p) => p.id === data.id);
          if (data.id === "mimi" && !data.style)
            data.style = legacyStyle || preset.style;
          data.pace = preset?.pace ?? "auto";
        }
        // Upgrade only the original, unedited Mimi description.
        if (
          data.id === "mimi" &&
          "Тебя зовут Мими. " + data.style === profiles[0].style
        )
          data.style = profiles[0].style;
        profileFields(data);
        if (
          !data.chats?.some((c) => c.id === data.active) ||
          !data.chats.every(
            (c) =>
              Array.isArray(c.messages) &&
              c.messages.length <= maximum.stored &&
              c.messages.every(
                (m, i) =>
                  (m.role === "assistant" ||
                    (m.role === "user" &&
                      c.messages[i + 1]?.role === "assistant")) &&
                  typeof m.content === "string" &&
                  Number.isFinite(m.at),
              ),
          )
        )
          throw Error("Invalid chat history");
      }
    }
  }
  get state() {
    return this.book.profiles.find((p) => p.id === this.book.selected);
  }
  save(changes) {
    this.write({
      ...this.book,
      profiles: this.book.profiles.map((p) =>
        p === this.state ? { ...p, ...changes } : p,
      ),
    });
  }
  write(state) {
    const bytes = this.storage.encryptString(JSON.stringify(state));
    const temp = this.file + "." + randomUUID();
    try {
      fs.writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    this.book = state;
  }
  get current() {
    return this.state.chats.find((c) => c.id === this.state.active);
  }
  view() {
    return {
      profile: this.state.id,
      profiles: this.book.profiles.map(({ id, name, initiative }) => ({
        id,
        name,
        initiative,
      })),
      fields: profileFields(this.state),
      preset: profiles.find((p) => p.id === this.state.id),
      active: this.state.active,
      chats: this.state.chats.map((c) => ({
        id: c.id,
        title:
          c.messages[0]?.content.replace(/\s+/gu, " ").trim().slice(0, 55) ||
          "",
      })),
      messages: recent(this.current.messages, this.limits.stored),
    };
  }
  history(memory, query) {
    return history(this.current.messages, this.limits, memory, query);
  }
  append(id, text, answer) {
    if (
      id !== this.state.active ||
      typeof text !== "string" ||
      !text.trim() ||
      typeof answer !== "string" ||
      !answer.trim()
    )
      return;
    const at = Date.now();
    this.addMessages([
      { role: "user", content: text.slice(0, 8000), at },
      { role: "assistant", content: answer.slice(0, 16000), at },
    ]);
    return true;
  }
  comment(id, content) {
    if (
      id !== this.current.id ||
      typeof content !== "string" ||
      !content.trim()
    )
      return false;
    this.addMessages([
      { role: "assistant", content, at: Date.now(), proactive: true },
    ]);
    return true;
  }
  addMessages(entries) {
    const id = this.current.id;
    const messages = recent(
      [...this.current.messages, ...entries],
      this.limits.stored,
    );
    this.save({
      active: id,
      chats: this.state.chats.map((c) =>
        c.id === id ? { ...c, messages } : c,
      ),
    });
  }
  change(op, expected, id) {
    let { active, chats } = this.state;
    if (expected !== active) throw Error("This chat has changed.");
    const list = this.book.profiles;
    if (op === "profile" && list.some((p) => p.id === id))
      return this.write({ ...this.book, selected: id });
    if (op === "createProfile" || op === "editProfile") {
      const fields = profileFields(id);
      const edit = op === "editProfile";
      const preset = profiles.find((p) => p.id === this.state.id);
      if (edit && preset && fields.name !== preset.name)
        throw Error("Built-in profiles cannot be renamed.");
      if (
        list.some(
          (p) =>
            (!edit || p !== this.state) &&
            p.name.toLowerCase() === fields.name.toLowerCase(),
        )
      )
        throw Error("A profile with that name already exists.");
      if (edit) return this.save(fields);
      const added = createProfile({ id: randomUUID(), ...fields });
      return this.write({ selected: added.id, profiles: [...list, added] });
    }
    if (op === "deleteProfile" && !profiles.some((p) => p.id === this.state.id))
      return this.write({
        selected: "mimi",
        profiles: list.filter((p) => p !== this.state),
      });
    if (op === "new") {
      const chat = empty();
      chats = [...chats, chat];
      active = chat.id;
    } else if (op === "select" && chats.some((c) => c.id === id)) {
      active = id;
    } else if (op === "clear") {
      chats = chats.map((c) =>
        c.id === active ? { id: active, messages: [] } : c,
      );
    } else if (op === "delete") {
      chats = chats.filter((c) => c.id !== active);
      if (!chats.length) chats = [empty()];
      active = chats.at(-1).id;
    } else throw Error("Unknown chat.");
    this.save({ active, chats });
  }
}
module.exports = Chats;
