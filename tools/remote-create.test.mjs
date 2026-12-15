/** Queued creation must survive asynchronous checks without acting on another view. */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";

const mocks = {
  "./cli.js": `
    export const acct = command => globalThis.remoteTest.request(command);
    export const q = JSON.stringify;
    export const log = () => {};
  `,
  "./anchors.js": `
    export const chatControls = () => globalThis.remoteTest.ui;
    export const creationComposer = () => globalThis.remoteTest.creation;
    export const visibleDialog = () => globalThis.remoteTest.modal;
  `,
  "./route.js": `export const fromToolbar = () => ({ ...globalThis.remoteTest.where });`,
  "./router.js": `export const projectWorkspacePath = () => null;`,
  "./controls.js": `
    export const controlCommand = (action, item) =>
      globalThis.remoteTest.request("remote control-" + action + " " + JSON.stringify(item));
    export const applyControl = async (item, current) => {
      globalThis.remoteTest.controls.push({ item, current: current() });
      return false;
    };
  `,
};
const source = await readFile(new URL("../src/panel/remote.ts", import.meta.url), "utf8");
const bundle = await build({
  stdin: {
    contents: source + '\nexport { deliver };\nexport { remoteContext } from "./remote-context.js";',
    resolveDir: fileURLToPath(new URL("../src/panel/", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  plugins: [{
    name: "remote-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^\.\// }, args =>
        mocks[args.path] ? { path: args.path, namespace: "fixture" } : null);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: mocks[args.path] }));
    },
  }],
});
const bundled = "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64");
let serial = 0;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function setup() {
  const item = { id: "request", workspace: "workspace-a", session: "session-a", lease: "lease" };
  const state = {
    where: { workspace: item.workspace, session: item.session },
    ui: { editor: { isConnected: true, innerText: "" }, send: { isConnected: true, disabled: false } },
    creation: null,
    modal: false,
    commands: [],
    clicks: [],
    controls: [],
    keyboard: [],
    button: true,
    taken: { create: item, control: null, message: null },
    check: () => ({ applied: state.clicks.length + state.keyboard.length > 0 }),
    request: async command => {
      state.commands.push(command);
      if (command.startsWith("remote take ")) return JSON.stringify(state.taken);
      if (command.startsWith("remote create-check ")) return JSON.stringify(await state.check());
      return "";
    },
    click: () => state.clicks.push({ ...state.where }),
  };
  globalThis.remoteTest = state;
  globalThis.window = { __CONDUCTOR_DESKTOP_INTERNALS__: {} };
  globalThis.document = {
    querySelectorAll: () => state.button ? [{
      getClientRects: () => [{}],
      hasAttribute: () => false,
      getAttribute: name => name === "aria-label" ? "New chat, same files" : null,
      textContent: "",
      click: () => state.click(),
    }] : [],
    activeElement: null,
    body: { dispatchEvent: event => state.keyboard.push(event) },
  };
  globalThis.KeyboardEvent = class {
    constructor(type, init) { this.type = type; Object.assign(this, init); }
  };
  const api = await import(bundled + "#" + serial++);
  return { ...api, state, item };
}

async function pendingCheck(state) {
  const started = deferred();
  const reply = deferred();
  state.check = () => { started.resolve(); return reply.promise; };
  return { started: started.promise, reply };
}

const changes = [
  ["workspace", state => { state.where.workspace = "workspace-b"; }],
  ["session", state => { state.where.session = "session-b"; }],
  ["new draft", state => { state.ui.editor.innerText = "My laptop draft"; }],
  ["replaced editor", state => { state.ui.editor = { isConnected: true, innerText: "" }; }],
  ["replaced Send", state => { state.ui.send = { isConnected: true, disabled: false }; }],
  ["removed editor", state => { state.ui.editor.isConnected = false; }],
  ["removed Send", state => { state.ui.send.isConnected = false; }],
  ["creation composer", state => { state.creation = {}; }],
  ["modal", state => { state.modal = true; }],
];

for (const [label, change] of changes) {
  test("new chat releases its claim after an awaited check changes " + label, async () => {
    const { deliver, state } = await setup();
    const { started, reply } = await pendingCheck(state);
    const delivery = deliver();
    await started;
    change(state);
    reply.resolve({ applied: false });
    assert.equal(await delivery, false);
    assert.equal(state.clicks.length + state.keyboard.length, 0);
    assert.equal(state.commands.filter(command => command.startsWith("remote create-release ")).length, 1);
    assert.ok(!state.commands.some(command => command.startsWith("remote create-complete ")));
  });
}

test("the context guard retains the originally mounted editor and Send", async () => {
  const { remoteContext, state } = await setup();
  const original = { ...state.ui };
  const current = remoteContext(state.where, original, () => state.ui);
  assert.equal(current(), true);
  state.ui = null;
  assert.equal(current(), false);
});

test("new chat uses the original workspace and acknowledges the resulting navigation", async () => {
  const { deliver, state } = await setup();
  state.click = () => {
    state.clicks.push({ ...state.where });
    state.where.session = "new-session";
  };
  assert.equal(await deliver(), true);
  assert.deepEqual(state.clicks, [{ workspace: "workspace-a", session: "session-a" }]);
  assert.equal(state.commands.filter(command => command.startsWith("remote create-complete ")).length, 1);
  assert.ok(!state.commands.some(command => command.startsWith("remote create-release ")));
});

test("an already recorded chat can be acknowledged after its view changes", async () => {
  const { deliver, state } = await setup();
  const { started, reply } = await pendingCheck(state);
  const delivery = deliver();
  await started;
  state.where.session = "session-b";
  reply.resolve({ applied: true });
  assert.equal(await delivery, true);
  assert.equal(state.clicks.length + state.keyboard.length, 0);
  assert.ok(state.commands.some(command => command.startsWith("remote create-complete ")));
});

for (const field of ["workspace", "session"]) {
  test("a claimed chat for a different " + field + " is released", async () => {
    const { deliver, state, item } = await setup();
    item[field] = "wrong-owner";
    assert.equal(await deliver(), false);
    assert.ok(!state.commands.some(command => command.startsWith("remote create-check ")));
    assert.ok(state.commands.some(command => command.startsWith("remote create-release ")));
  });
}

test("a control for another session is released before invoking its UI action", async () => {
  const { deliver, state } = await setup();
  state.taken = { create: null, message: null, control: { session: "session-b" } };
  assert.equal(await deliver(), false);
  assert.equal(state.controls.length, 0);
  assert.ok(state.commands.some(command => command.startsWith("remote control-release ")));
});

test("new chat can use Command-T when its exact context remains active", async () => {
  const { deliver, state } = await setup();
  state.button = false;
  assert.equal(await deliver(), true);
  assert.equal(state.keyboard.length, 1);
  assert.equal(state.keyboard[0].key, "t");
  assert.equal(state.keyboard[0].metaKey, true);
});

test("focus handlers cannot redirect the new-chat keyboard fallback", async () => {
  const { deliver, state } = await setup();
  state.button = false;
  document.activeElement = { blur: () => { state.where.workspace = "workspace-b"; } };
  assert.equal(await deliver(), false);
  assert.equal(state.keyboard.length, 0);
  assert.ok(state.commands.some(command => command.startsWith("remote create-release ")));
});
