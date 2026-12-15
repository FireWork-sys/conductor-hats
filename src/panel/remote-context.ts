/** Keep a claimed mobile action attached to its original visible, empty composer. */

import { creationComposer, visibleDialog } from "./anchors.js";
import { fromToolbar } from "./route.js";

export interface RemoteComposer {
  editor: HTMLElement;
  send: HTMLButtonElement;
}

export function remoteContext(
  where: { workspace: string | null; session: string | null },
  ui: RemoteComposer,
  parts: () => RemoteComposer | null
): () => boolean {
  const { workspace, session } = where;
  const { editor, send } = ui;
  return () => {
    if (!workspace || !session || !editor.isConnected || !send.isConnected ||
        creationComposer() || visibleDialog()) return false;
    const current = fromToolbar();
    const live = parts();
    return current.workspace === workspace && current.session === session &&
      live?.editor === editor && live.send === send &&
      !(editor.innerText || editor.textContent || "").trim();
  };
}
