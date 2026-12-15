/**
 * Delivers mobile messages through the composer that Conductor owns.
 *
 * The queue is claimed only for the exact chat read from the toolbar fiber. A
 * non-empty composer is somebody's draft and is never overwritten. The item is
 * removed only when hats can read the delivered user row back from Conductor's
 * database, so a reload after the click does not turn into a lost message.
 */

import { acct, log, q } from "./cli.js";
import { chatControls, creationComposer, visibleDialog } from "./anchors.js";
import { applyControl, controlCommand, type Control } from "./controls.js";
import { remoteContext } from "./remote-context.js";
import { createChat, createCommand, type CreateClaim } from "./remote-create.js";
import { fromToolbar } from "./route.js";
import { projectWorkspacePath } from "./router.js";

interface Claim {
  id: string;
  session: string;
  message: string;
  lease: string;
}

interface RemoteRoute {
  session: string;
  workspace_id: string;
  repository_id: string;
  group_kind?: "project" | "repository";
}

let busy = false;
let blockedUntil = 0;
let navigatingUntil = 0;

function parts(): {
  editor: HTMLElement;
  send: HTMLButtonElement;
} | null {
  if (window.__CONDUCTOR_DESKTOP_INTERNALS__) return chatControls();
  const host = document.querySelector<HTMLElement>('[data-testid="composer-input"]');
  const editor = host?.querySelector<HTMLElement>('[contenteditable="true"]');
  const send = document.querySelector<HTMLButtonElement>('[data-testid="composer-send-button"]');
  return host && editor && send ? { editor, send } : null;
}

function empty(editor: HTMLElement): boolean {
  return !(editor.innerText || editor.textContent || "").trim();
}

function insert(editor: HTMLElement, message: string): boolean {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return false;
  const range = document.createRange();
  range.selectNodeContents(editor);
  selection.removeAllRanges();
  selection.addRange(range);
  return document.execCommand("insertText", false, message);
}

function waitFor(test: () => boolean, timeout: number): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = (): void => {
      if (test()) resolve(true);
      else if (Date.now() - started >= timeout) resolve(false);
      else setTimeout(check, 40);
    };
    check();
  });
}

function release(item: Claim): Promise<string> {
  return acct(
    "remote release " + q(item.session) + " " + q(item.id) + " " + q(item.lease)
  ).catch(() => "");
}

async function openQueuedChat(
  ui: ReturnType<typeof parts>,
  scopeWorkspace: string | null
): Promise<void> {
  if (!scopeWorkspace || Date.now() < navigatingUntil || (ui && !empty(ui.editor))) return;
  if (window.__CONDUCTOR_DESKTOP_INTERNALS__ && (creationComposer() || visibleDialog())) return;
  const route = JSON.parse(
    await acct("remote next " + q(scopeWorkspace))
  ) as RemoteRoute | null;
  const current = fromToolbar();
  if (!route || current.workspace !== scopeWorkspace || route.session === current.session) return;
  const live = parts();
  if (live && !empty(live.editor)) return;
  if (window.__CONDUCTOR_DESKTOP_INTERNALS__ && (creationComposer() || visibleDialog())) return;
  if (!route.repository_id || !route.workspace_id) {
    blockedUntil = Date.now() + 5000;
    return;
  }
  const path = route.group_kind === "project"
    ? projectWorkspacePath(route.repository_id, route.workspace_id)
    : "/repository/" + encodeURIComponent(route.repository_id) +
      "/workspace/" + encodeURIComponent(route.workspace_id);
  if (!path) {
    blockedUntil = Date.now() + 5000;
    log("unrecognized project workspace route; leaving remote item pending");
    return;
  }
  const url = path + "?activeTabType=session&sessionId=" + encodeURIComponent(route.session);
  navigatingUntil = Date.now() + 3000;
  history.pushState(history.state, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  log("opening chat for remote message", route.session);
}

/**
 * Conductor usually records the user row within a few hundred milliseconds, so
 * the first attempts are close together and only a genuinely slow write falls
 * back to the slower cadence. A flat half-second poll spent most of its time
 * waiting on a row that had already landed, which the phone saw as the message
 * sitting on "Delivering" long after Conductor had it.
 */
async function confirm(item: Claim): Promise<void> {
  for (let attempt = 0; attempt < 70; attempt += 1) {
    const raw = await acct(
      "remote confirm " + q(item.session) + " " + q(item.id) + " " + q(item.lease)
    );
    const result = JSON.parse(raw) as { delivered?: boolean };
    if (result.delivered) return;
    await new Promise((resolve) => setTimeout(resolve, attempt < 12 ? 90 : 400));
  }
}

/** Resolves true when something was delivered, so the caller can drain the rest. */
async function deliver(): Promise<boolean> {
  if (busy || Date.now() < blockedUntil) return false;
  if (window.__CONDUCTOR_DESKTOP_INTERNALS__ && (creationComposer() || visibleDialog())) return false;
  const where = fromToolbar();
  const ui = parts();
  if ((ui && !empty(ui.editor)) || Date.now() < navigatingUntil) return false;
  if (!where.session || !ui) {
    await openQueuedChat(ui, where.workspace);
    return false;
  }

  const current = remoteContext(where, ui, parts);
  busy = true;
  let item: Claim | null = null;
  let submitted = false;
  try {
    const taken = JSON.parse(await acct("remote take " + q(where.session))) as {
      control: Control | null;
      create: CreateClaim | null;
      message: Claim | null;
    };
    if (!current()) {
      if (taken.control) await controlCommand("release", taken.control);
      if (taken.create) await createCommand("release", taken.create);
      if (taken.message) await release(taken.message);
      return false;
    }
    if (taken.control) {
      if (taken.control.session === where.session &&
          await applyControl(taken.control, current)) return true;
      await controlCommand("release", taken.control);
      blockedUntil = Date.now() + 600;
      return false;
    }
    if (taken.create) {
      if (taken.create.session === where.session && taken.create.workspace === where.workspace &&
          await createChat(taken.create, current)) return true;
      await createCommand("release", taken.create);
      blockedUntil = Date.now() + 5000;
      return false;
    }
    item = taken.message;
    if (!item) {
      await openQueuedChat(ui, where.workspace);
      return false;
    }
    const still = fromToolbar();
    const live = parts();
    if (still.session !== item.session || !live || !empty(live.editor) || !current()) {
      await release(item);
      return false;
    }

    const inserted = insert(live.editor, item.message);
    const ready = inserted && await waitFor(() => live.send.isConnected && !live.send.disabled, 1500);
    const after = fromToolbar();
    const mounted = parts();
    const same = after.session === item.session && after.workspace === where.workspace &&
      mounted?.editor === live.editor && mounted.send === live.send && live.editor.isConnected &&
      !creationComposer() && !visibleDialog();
    const unchanged = (live.editor.innerText || live.editor.textContent || "").trim() ===
      item.message.trim();
    if (!ready || !same || !unchanged) {
      /* Undo only our own unmodified insertion in the still-active editor. */
      if (inserted && same && unchanged && document.activeElement === live.editor) {
        document.execCommand("undo");
      }
      await release(item);
      blockedUntil = Date.now() + 5000;
      return false;
    }

    live.send.click();
    submitted = true;
    log("remote message submitted", item.id, item.session);
    await confirm(item);
    return true;
  } catch (error) {
    log("remote delivery failed", item?.id || "unclaimed", error);
    if (item && !submitted) await release(item);
    blockedUntil = Date.now() + 5000;
    return false;
  } finally {
    busy = false;
  }
}

/**
 * One claim per tick, and one shell call per idle tick.
 *
 * A phone message waited on this interval before anything looked at it, so the
 * interval was most of the delay a phone could see. Halving it twice would have
 * meant four shell round trips a second while idle, so the two claims were
 * merged into one `remote take` first. After a delivery the next tick runs
 * immediately, which drains a burst of messages at the speed Conductor accepts
 * them rather than one per interval.
 */
export function startRemoteDelivery(): void {
  const tick = (): void => {
    deliver()
      .then((did) => {
        if (did) setTimeout(tick, 0);
      })
      .catch((error) => log("remote delivery tick failed", error));
  };
  setInterval(tick, 250);
}
