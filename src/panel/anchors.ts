/** Identify a visible creation card without mistaking the normal chat composer for it. */

const EDITORS = '[placeholder],[data-placeholder],[aria-placeholder],[contenteditable=true],textarea,[role=textbox]';
const DIALOG = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[data-slot=dialog]';
const BUTTONS = 'button,[role=button]';

export function visible(node: HTMLElement): boolean {
  return node.getClientRects().length > 0 &&
    !node.closest('[hidden],[aria-hidden=true],[inert]') &&
    (typeof getComputedStyle !== 'function' || getComputedStyle(node).visibility === 'visible');
}

/** A connected element is not necessarily visible or clickable in a clipped row. */
export function reachable(node: HTMLElement): boolean {
  if (!visible(node)) return false;
  const doc = node.ownerDocument;
  const view = doc.defaultView;
  if (!view) return false;
  const rect = node.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(view.innerWidth, rect.right);
  const bottom = Math.min(view.innerHeight, rect.bottom);
  if (right - left < 8 || bottom - top < 8) return false;
  for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent);
    if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) {
      return false;
    }
  }
  const hit = doc.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return !!hit && node.contains(hit);
}

export function visibleDialog(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(DIALOG)).some(visible);
}

function editors(): HTMLElement[] {
  const all = Array.from(document.querySelectorAll<HTMLElement>(EDITORS)).filter(node =>
    visible(node) && !node.closest(".cma-panel,.cma-dialog"));
  const prompts = all.filter(node => ['placeholder', 'data-placeholder', 'aria-placeholder'].some(name =>
    /what do you want to work on/i.test(node.getAttribute(name) || '')));
  const plausible = all.filter(node => prompts.includes(node) ||
    node.matches('[contenteditable=true],textarea,[role=textbox]'));
  return plausible.filter(node => !plausible.some(other => other !== node && node.contains(other)));
}

function createButton(node: HTMLElement): boolean {
  return [node.getAttribute('aria-label'), node.textContent].some(label =>
    /^create(?: workspace)?\s*[\u21b5\u23ce]?$/i.test((label || '').trim()));
}

export interface ComposerAnchor {
  editor: HTMLElement;
  card: HTMLElement;
  footer: HTMLElement;
}

/** Require the actual local Create action, not a placeholder or a sidebar link. */
function actionRow(editor: HTMLElement, create: boolean, all: HTMLElement[]): ComposerAnchor | null {
  const modal = editor.closest(DIALOG);
  let card = editor.parentElement;
  for (let depth = 0; card && depth < 6 && card !== document.body &&
      card.id !== 'root'; depth++, card = card.parentElement) {
    if (!create && modal) return null;
    if (all.some(other => other !== editor && card!.contains(other))) break;
    const rows = Array.from(card.children) as HTMLElement[];
    const footer = rows.reverse().find(row => {
      if (row.contains(editor) || !visible(row) || (row.textContent || '').length >= 400) {
        return false;
      }
      const buttons = Array.from(row.querySelectorAll<HTMLElement>(BUTTONS)).filter(visible);
      return create ? buttons.some(createButton) && (!!modal || buttons.length >= 2) :
        buttons.length > 0 && !buttons.some(createButton);
    });
    if (footer) return { editor, card, footer };
    if (card === modal) break;
  }
  return null;
}

export function creationComposer(): ComposerAnchor | null {
  const all = editors();
  const candidates = all.map(editor => actionRow(editor, true, all))
    .filter((entry): entry is ComposerAnchor => entry !== null);
  const dialogs = candidates.filter(entry => entry.editor.closest(DIALOG));
  const selected = dialogs.length ? dialogs : candidates;
  return selected.length === 1 ? selected[0]! : null;
}

/** Never infer a chat identity from a background or ambiguous editor. */
export function chatEditor(): HTMLElement | null {
  const creation = creationComposer();
  if (creation) return null;
  const candidates = editors();
  if (candidates.some(editor => editor.closest(DIALOG))) return null;
  return candidates.length === 1 ? candidates[0]! : null;
}

export function chatFooter(): HTMLElement | null {
  const editor = chatEditor();
  return editor ? actionRow(editor, false, editors())?.footer || null : null;
}

export function inCreationDialog(node: HTMLElement, creation: ComposerAnchor | null): boolean {
  return !!node.closest(DIALOG) || !!creation?.card.contains(node);
}
