/** Open queued chats through Conductor only while the claimed view still owns the action. */

import { acct, log, q } from "./cli.js";

export interface CreateClaim {
  id: string;
  session: string;
  workspace: string;
  lease: string;
}

export function createCommand(action: "complete" | "release", item: CreateClaim): Promise<string> {
  return acct("remote create-" + action + " " + q(JSON.stringify(item))).catch(() => "");
}

function newChatButton(): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>("button,[role=button]"))
    .filter((node) => node.getClientRects().length > 0 && !node.hasAttribute("disabled"))
    .find((node) => {
      const hint = [
        node.getAttribute("aria-label"),
        node.getAttribute("title"),
        node.getAttribute("data-tooltip"),
        node.textContent,
      ].filter(Boolean).join(" ");
      return /new chat(?:, same files)?/i.test(hint);
    }) || null;
}

async function chatCreated(item: CreateClaim): Promise<boolean> {
  const raw = await acct("remote create-check " + q(JSON.stringify(item)));
  const result = JSON.parse(raw) as { applied?: boolean };
  return !!result.applied;
}

/** A recorded result may be acknowledged after navigation; creating another chat may not. */
export async function createChat(item: CreateClaim, current: () => boolean): Promise<boolean> {
  if (await chatCreated(item)) {
    await createCommand("complete", item);
    return true;
  }
  if (!current()) return false;
  const button = newChatButton();
  if (button) {
    button.click();
  } else {
    const active = document.activeElement as HTMLElement | null;
    active?.blur();
    if (!current()) return false;
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "t",
      code: "KeyT",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }));
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await chatCreated(item)) {
      await createCommand("complete", item);
      log("remote new chat created", item.workspace);
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
