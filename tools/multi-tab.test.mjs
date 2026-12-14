/** Test the account actions used by the packaged renderer. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/panel/state.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { applyAccount, applyToWorkspace, canChoose, invalidate, loadState } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
);

const workspace = "11111111-1111-1111-1111-111111111111";
const claude = "22222222-2222-2222-2222-222222222222";
const codex = "33333333-3333-3333-3333-333333333333";

function setup(session) {
  const commands = [];
  globalThis.self = {
    __TSR_ROUTER__: {
      state: { matches: [{ params: { localWorkspaceId: workspace, sessionId: session } }] },
    },
  };
  globalThis.window = {
    __CONDUCTOR_DESKTOP_INTERNALS__: {
      invoke: async (_name, args) => {
        commands.push(args.command);
        return { code: 0, stdout: "" };
      },
    },
  };
  const editor = {
    parentElement: null,
    getClientRects: () => [{}],
    closest: () => null,
    getAttribute: () => null,
    matches: () => true,
    contains: () => false,
  };
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: () => [editor],
    getElementById: () => null,
  };
  return commands;
}

function state(session = claude, agent = "claude") {
  return {
    chatId: session,
    scope: "workspace",
    target: { kind: "workspace", path: "/tmp/ws", name: "ws" },
    providers: ["claude", "codex"].map(name => ({
      agent: name,
      session: name === agent ? session : "",
    })),
  };
}

test("mixed-provider tabs write only the chosen provider's pin", async () => {
  const commands = setup(claude);
  const selected = state();
  assert.equal(canChoose(selected, "claude"), true);
  assert.equal(canChoose(selected, "codex"), false);
  await applyAccount(selected, "claude", "work2");
  await assert.rejects(applyAccount(selected, "codex", "work2"));
  const writes = commands.filter(command => command.includes('/bin/hats" pin '));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].endsWith("pin work2 claude " + claude));
});

test("a changed or unknown tab cannot use stale state or change a workspace", async () => {
  const commands = setup(codex);
  await assert.rejects(applyAccount(state(), "claude", "work2"));
  await assert.rejects(applyToWorkspace(state(), "claude", "work2"));
  await assert.rejects(applyAccount(state(codex, "none"), "codex", "work2"));
  assert.ok(!commands.some(command => /\/bin\/hats" (?:pin|unpin|use) /.test(command)));
});

test("the new workspace composer still records its own choice", async () => {
  const commands = setup(claude);
  const composer = { ...state(), scope: "repository", chatId: "" };
  await applyAccount(composer, "codex", "work2");
  assert.ok(commands.some(command => command.endsWith("next work2 codex")));
});

/** Exercise real renderer state resolution with a fake native bridge. */
function ownership(owner) {
  const commands = setup(claude);
  invalidate();
  window.__CONDUCTOR_DESKTOP_INTERNALS__.invoke = async (_name, args) => {
    commands.push(args.command);
    let stdout = "";
    if (args.command.includes('/bin/hats" resolve-session ')) stdout = owner;
    else if (args.command.includes('/bin/hats" resolve ')) stdout = "/tmp/ws";
    else if (args.command.includes('/bin/hats" json ')) stdout = JSON.stringify(state());
    return { code: 0, stdout };
  };
  return commands;
}

test("a verified chat owner can select only its own provider", async () => {
  const commands = ownership("/tmp/ws");
  const selected = await loadState(true);
  assert.equal(selected.chatId, claude);
  assert.equal(selected.target.path, "/tmp/ws");
  await applyAccount(selected, "claude", "work2");
  assert.ok(commands.some(command => command.endsWith("pin work2 claude " + claude)));
});

test("a different or unknown chat owner cannot create a pin", async () => {
  for (const owner of ["/tmp/other", ""]) {
    const commands = ownership(owner);
    const selected = await loadState(true);
    assert.equal(selected.chatId, "");
    assert.equal(canChoose(selected, "claude"), false);
    await assert.rejects(applyAccount(selected, "claude", "work2"));
    assert.ok(!commands.some(command => /\/bin\/hats" (?:pin|unpin|use) /.test(command)));
  }
});

test("an unknown workspace never falls back to another visible workspace name", async () => {
  const commands = ownership("/tmp/ws");
  self.__TSR_ROUTER__.state.matches = [];
  const selected = await loadState(true);
  assert.equal(selected.target.kind, "none");
  assert.equal(selected.chatId, "");
  assert.ok(!commands.some(command => /\/bin\/hats" (?:workspaces|repos)\s*$/.test(command)));
});

const { registerRouteTests } = await import("./panel-anchors.test.mjs");
const routeBundle = await build({
  entryPoints: ["src/panel/route.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { fromToolbar } = await import(
  "data:text/javascript;base64," + Buffer.from(routeBundle.outputFiles[0].text).toString("base64"));
registerRouteTests(fromToolbar);
