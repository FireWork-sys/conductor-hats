/** Exercise actual phone control actions across asynchronous tab changes. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/panel/controls.ts"], bundle: true,
  format: "esm", platform: "node", write: false,
});
const { applyControl } = await import("data:text/javascript;base64," +
  Buffer.from(bundle.outputFiles[0].text).toString("base64"));

class Element {
  constructor(tag = "div", attrs = {}, text = "") {
    Object.assign(this, { tag, attrs, text, children: [], parentElement: null,
      isConnected: true, id: attrs.id || "", clicks: 0 });
  }
  add(...children) {
    for (const child of children) child.parentElement = this;
    this.children.push(...children);
    return this;
  }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(""); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return this.attrs[name] !== undefined; }
  getClientRects() { return this.closest("[hidden]") ? [] : [{}]; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  matches(selector) {
    return selector.split(",").some(raw => {
      const part = raw.trim();
      const attr = /^\[([^=\]]+)(?:=["']?([^\]"']+)["']?)?\]$/.exec(part);
      return attr ? attr[2] ? this.attrs[attr[1]] === attr[2] : this.hasAttribute(attr[1]) :
        part.startsWith(".") ? (this.attrs.class || "").split(" ").includes(part.slice(1)) : this.tag === part;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() { this.clicks += 1; this.onclick?.(); }
  dispatchEvent(event) { this.onevent?.(event); }
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function composer(hidden = false) {
  const editor = new Element("div", { contenteditable: "true" });
  const host = new Element("div", { "data-testid": "composer-input" }).add(editor);
  const model = new Element("button", { "aria-label": "Change agent (Claude)" }, "Model");
  const fast = new Element("button", { "aria-label": "Fast mode" }, "Fast");
  const send = new Element("button", { "data-testid": "composer-send-button" }, "Send");
  const card = new Element("div", hidden ? { hidden: "" } : {}).add(host,
    new Element().add(model, fast, send));
  return { card, model, fast };
}

function setup() {
  const active = composer();
  const hidden = composer(true);
  const root = new Element("div", { id: "root" }).add(hidden.card, active.card);
  const body = new Element("body").add(root);
  const state = { current: true, applied: false, commands: [], escapes: 0, root, body, active, hidden };
  state.check = async () => state.applied;
  globalThis.document = {
    body, getElementById: id => id === "root" ? root : null,
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelector(selector),
    dispatchEvent: () => { state.escapes += 1; },
  };
  globalThis.KeyboardEvent = class { constructor(type, options) { Object.assign(this, { type }, options); } };
  globalThis.MouseEvent = KeyboardEvent;
  globalThis.window = { __CONDUCTOR_DESKTOP_INTERNALS__: {
    invoke: async (_name, args) => {
      state.commands.push(args.command);
      const stdout = args.command.includes("remote control-check ")
        ? JSON.stringify({ applied: await state.check() }) : "";
      return { code: 0, stdout };
    },
  } };
  return state;
}

function item(setting = "fast") {
  return { id: "request", session: "chat-a", setting, value: setting === "model" ? "sonnet" : "on",
    before: "opus", lease: "lease" };
}

test("a tab switch while control-check is pending cannot toggle the new chat", async () => {
  const state = setup();
  const started = deferred();
  const reply = deferred();
  state.check = () => { started.resolve(); return reply.promise; };
  const task = applyControl(item(), () => state.current);
  await started.promise;
  state.current = false;
  reply.resolve(false);
  assert.equal(await task, false);
  assert.equal(state.active.fast.clicks, 0);
  assert.equal(state.hidden.fast.clicks, 0);
  assert.equal(state.commands.some(command => command.includes("control-complete")), false);
});

test("same-target fast mode uses the visible composer and acknowledges the change", async () => {
  const state = setup();
  state.active.fast.onclick = () => { state.applied = true; };
  assert.equal(await applyControl(item(), () => state.current), true);
  assert.equal(state.active.fast.clicks, 1);
  assert.equal(state.hidden.fast.clicks, 0);
  assert.equal(state.commands.filter(command => command.includes("control-complete")).length, 1);
});

test("an already applied setting is acknowledged after leaving its chat", async () => {
  const state = setup();
  state.current = false;
  state.applied = true;
  assert.equal(await applyControl(item(), () => state.current), true);
  assert.equal(state.active.fast.clicks, 0);
  assert.equal(state.commands.filter(command => command.includes("control-complete")).length, 1);
});

test("switching tabs while awaiting a menu option neither clicks nor dismisses the new view", async () => {
  const state = setup();
  const opened = deferred();
  state.active.model.onclick = () => { opened.resolve(); };
  const task = applyControl(item("model"), () => state.current);
  await opened.promise;
  state.current = false;
  const choice = new Element("button", { role: "option" }, "Sonnet 4.6");
  state.body.add(choice);
  assert.equal(await task, false);
  assert.equal(choice.clicks, 0);
  assert.equal(state.escapes, 0);
});

test("a rejected model handler cannot fall back to controls after a tab switch", async () => {
  const state = setup();
  state.root.__reactContainer$test = { memoizedProps: {
    sessionId: "chat-a", visibleBuiltInModelIds: { claude: ["sonnet"] }, selectedModel: "opus",
    onSelect: async () => { state.current = false; throw new Error("detached chat"); },
  } };
  assert.equal(await applyControl(item("model"), () => state.current), false);
  assert.equal(state.active.model.clicks, 0);
  assert.equal(state.escapes, 0);
});

test("same-target model fallback selects its option and completes once", async () => {
  const state = setup();
  const choice = new Element("button", { role: "option" }, "Sonnet 4.6");
  choice.onclick = () => { state.applied = true; };
  state.active.model.onclick = () => { state.body.add(choice); };
  assert.equal(await applyControl(item("model"), () => state.current), true);
  assert.equal(state.active.model.clicks, 1);
  assert.equal(choice.clicks, 1);
  assert.equal(state.commands.filter(command => command.includes("control-complete")).length, 1);
});

test("effort submenu events stop immediately if hovering switches the active chat", async () => {
  const state = setup();
  const submenu = new Element("button", { role: "menuitem" }, "Effort");
  let events = 0;
  submenu.onevent = () => { events += 1; state.current = false; };
  state.active.model.onclick = () => { state.body.add(submenu); };
  assert.equal(await applyControl({ ...item("effort"), value: "high" }, () => state.current), false);
  assert.equal(events, 1);
  assert.equal(submenu.clicks, 0);
  assert.equal(state.escapes, 0);
});

test("a model applied before switching tabs is still acknowledged", async () => {
  const state = setup();
  state.root.__reactContainer$test = { memoizedProps: {
    sessionId: "chat-a", visibleBuiltInModelIds: { claude: ["sonnet"] }, selectedModel: "opus",
    onSelect: async () => { state.applied = true; state.current = false; },
  } };
  assert.equal(await applyControl(item("model"), () => state.current), true);
  assert.equal(state.active.model.clicks, 0);
  assert.equal(state.commands.filter(command => command.includes("control-complete")).length, 1);
});
