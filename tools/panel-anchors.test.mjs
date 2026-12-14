/** Exercise the shared-placeholder regression without vendor credentials. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatEditor, chatFooter, chatControls, creationComposer, inCreationDialog, reachable } from '../src/panel/anchors.ts';

class Element {
  constructor(tag = 'div', attrs = {}, text = '') {
    this.tag = tag;
    this.attrs = attrs;
    this.text = text;
    this.children = [];
    this.parentElement = null;
    this.id = attrs.id || '';
    this.isConnected = true;
  }
  add(...children) {
    for (const child of children) child.parentElement = this;
    this.children.push(...children);
    return this;
  }
  get textContent() {
    return this.text + this.children.map(child => child.textContent).join('');
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getClientRects() {
    return this.attrs.hidden !== undefined ? [] : [{}];
  }
  contains(node) {
    return this === node || this.children.some(child => child.contains(node));
  }
  matches(selector) {
    return selector.split(',').some(part => {
      const match = /^\[([^=\]]+)(?:=([^\]]+))?\]$/.exec(part);
      if (!match) return this.tag === part;
      return match[2] ? this.attrs[match[1]] === match[2] :
        this.attrs[match[1]] !== undefined;
    });
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parentElement?.closest(selector) || null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
}

const prompt = 'What do you want to work on?';
export function composer(create, attrs = {}, placeholder = 'data-placeholder') {
  const editor = new Element('div', { [placeholder]: prompt, contenteditable: 'true' });
  const footer = new Element().add(new Element('button', {}, 'Model'),
    new Element('button', {}, create ? 'Create \u21b5' : 'Send'));
  const card = new Element('div', attrs).add(new Element().add(editor), footer);
  return { card, editor, footer };
}

export function install(...cards) {
  const sidebar = new Element('nav').add(new Element('button', {}, 'Create'));
  const root = new Element('div', { id: 'root' }).add(sidebar, ...cards);
  const body = new Element('body').add(root);
  globalThis.document = {
    body,
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelectorAll(selector)[0] || null,
    getElementById: id => id === "root" ? root : null,
  };
}

test('normal message composer is not a creation card', () => {
  const chat = composer(false);
  install(chat.card);
  assert.equal(creationComposer(), null);
  assert.equal(chatEditor(), chat.editor);
  assert.equal(chatFooter(), chat.footer);
  assert.equal(inCreationDialog(chat.footer, null), false);
});

test('same placeholder in a modal selects its own footer only', () => {
  const chat = composer(false);
  const modal = composer(true, { role: 'dialog' }, 'aria-placeholder');
  install(chat.card, modal.card);
  const creation = creationComposer();
  assert.equal(creation?.editor, modal.editor);
  assert.equal(creation?.footer, modal.footer);
  assert.equal(chatEditor(), null);
  assert.equal(inCreationDialog(modal.footer, creation), true);
  assert.equal(inCreationDialog(chat.footer, creation), false);
});

test('unmarked creation card has its own local Create action', () => {
  const modal = composer(true);
  install(modal.card);
  assert.equal(creationComposer()?.footer, modal.footer);
  assert.equal(chatEditor(), null);
});

test('hidden creation dialogs do not hide a normal chat', () => {
  const chat = composer(false);
  const hidden = composer(true, { role: 'dialog', 'aria-hidden': 'true' });
  install(chat.card, hidden.card);
  assert.equal(creationComposer(), null);
  assert.equal(chatFooter(), chat.footer);
});

test('ambiguous ordinary editors do not establish chat identity', () => {
  install(composer(false).card, composer(false).card);
  assert.equal(creationComposer(), null);
  assert.equal(chatEditor(), null);
  assert.equal(chatFooter(), null);
});

test('typing does not remove the ordinary editor anchor', () => {
  const chat = composer(false);
  delete chat.editor.attrs['data-placeholder'];
  install(chat.card);
  assert.equal(chatEditor(), chat.editor);
});

test('a sidebar Create button cannot turn a chat into a creation composer', () => {
  const chat = composer(false);
  const container = new Element().add(new Element('nav').add(new Element('button', {}, 'Create')), chat.card);
  install(container);
  assert.equal(creationComposer(), null);
});

/** Register the same route reader that the Electron panel calls in production. */
export function registerRouteTests(fromToolbar) {
  const workspace = '11111111-1111-1111-1111-111111111111';
  const first = '22222222-2222-2222-2222-222222222222';
  const second = '33333333-3333-3333-3333-333333333333';

  function router(session) {
    globalThis.window = { __CONDUCTOR_DESKTOP_INTERNALS__: {} };
    globalThis.self = { __TSR_ROUTER__: {
      state: { matches: [{ params: { localWorkspaceId: workspace, sessionId: session } }] },
    } };
  }

  test('workspace route without session uses the actual chat editor fiber', () => {
    const chat = composer(false);
    install(chat.card);
    router();
    chat.editor['__reactFiber$fixture'] = {
      stateNode: chat.editor,
      memoizedProps: { localSessionId: first },
    };
    assert.equal(fromToolbar().workspace, workspace);
    assert.equal(fromToolbar().session, first);
    assert.equal(fromToolbar().attached, true);
  });

  test('conflicting router and editor session identities fail closed', () => {
    const chat = composer(false);
    install(chat.card);
    router(second);
    chat.editor['__reactFiber$fixture'] = { memoizedProps: { sessionId: first } };
    assert.equal(fromToolbar().session, null);
  });

  test('explicit route identifies the session when the editor has no fiber', () => {
    const chat = composer(false);
    install(chat.card);
    router(second);
    assert.equal(fromToolbar().session, second);
  });

  test('a modal blocks background chat identity even with a routed session', () => {
    install(composer(false).card, composer(true, { role: 'dialog' }).card);
    router(first);
    assert.equal(fromToolbar().session, null);
  });

  test('a committed alternate supersedes the stale DOM fiber on a reused editor', () => {
    const chat = composer(false);
    install(chat.card);
    router();
    const owner = {};
    const oldRoot = { stateNode: owner };
    const liveRoot = { stateNode: owner };
    owner.current = liveRoot;
    oldRoot.alternate = liveRoot;
    liveRoot.alternate = oldRoot;
    const stale = { stateNode: chat.editor, memoizedProps: { sessionId: first }, return: oldRoot };
    const live = { stateNode: chat.editor, memoizedProps: { sessionId: second }, return: liveRoot };
    stale.alternate = live;
    live.alternate = stale;
    oldRoot.child = stale;
    liveRoot.child = live;
    document.getElementById('root')['__reactContainer$fixture'] = oldRoot;
    chat.editor['__reactFiber$fixture'] = stale;
    assert.equal(fromToolbar().session, second);
    owner.current = oldRoot;
    assert.equal(fromToolbar().session, first);
  });

  test('conflicting workspace identity prevents a cross-workspace selection', () => {
    const chat = composer(false);
    install(chat.card);
    router();
    chat.editor['__reactFiber$fixture'] = {
      stateNode: chat.editor,
      memoizedProps: { workspaceId: second, sessionId: first },
    };
    assert.equal(fromToolbar().workspace, workspace);
    assert.equal(fromToolbar().session, null);
  });

  test('two ancestor session IDs do not select the first one', () => {
    const chat = composer(false);
    install(chat.card);
    router();
    chat.editor['__reactFiber$fixture'] = {
      stateNode: chat.editor,
      memoizedProps: { sessionId: first },
      return: { memoizedProps: { sessionId: second } },
    };
    assert.equal(fromToolbar().session, null);
  });

  test('unrelated child fibers cannot establish the active session', () => {
    const chat = composer(false);
    install(chat.card);
    router();
    chat.editor['__reactFiber$fixture'] = {
      stateNode: chat.editor,
      child: { memoizedProps: { sessionId: first } },
    };
    assert.equal(fromToolbar().session, null);
  });

  test('two editors never produce a guessed session', () => {
    const chat = composer(false);
    const other = composer(false);
    install(chat.card, other.card);
    router();
    chat.editor['__reactFiber$fixture'] = { memoizedProps: { sessionId: first } };
    other.editor['__reactFiber$fixture'] = { memoizedProps: { sessionId: second } };
    assert.equal(fromToolbar().session, null);
  });
}

/** A DOM node can be mounted but obscured, clipped or transparent. */
test("trigger hit test rejects invisible and obstructed controls", () => {
  const node = new Element("button");
  const child = new Element("span");
  node.add(child);
  let bounds = { left: 12, top: 12, right: 72, bottom: 40 };
  let hit = child;
  let opacity = "1";
  node.getBoundingClientRect = () => bounds;
  node.ownerDocument = {
    defaultView: {
      innerWidth: 100,
      innerHeight: 100,
      getComputedStyle: () => ({ visibility: "visible", display: "flex", opacity }),
    },
    elementFromPoint: () => hit,
  };
  assert.equal(reachable(node), true);
  hit = new Element("div");
  assert.equal(reachable(node), false);
  hit = child;
  bounds = { left: 95, top: 12, right: 155, bottom: 40 };
  assert.equal(reachable(node), false);
  bounds = { left: 12, top: 12, right: 72, bottom: 40 };
  opacity = "0";
  assert.equal(reachable(node), false);
});

test("dedicated composer wins over terminal and source editors", () => {
  const chat = composer(false);
  chat.editor.parentElement.attrs["data-testid"] = "composer-input";
  chat.footer.children[1].attrs["data-testid"] = "composer-send-button";
  install(chat.card, new Element("textarea"), new Element("div", { contenteditable: "true" }));
  assert.equal(chatEditor(), chat.editor);
  assert.equal(chatFooter(), chat.footer);
  assert.equal(chatControls()?.send, chat.footer.children[1]);
});

test("two dedicated composers refuse to guess a send target", () => {
  const one = composer(false);
  const two = composer(false);
  for (const chat of [one, two]) {
    chat.editor.parentElement.attrs["data-testid"] = "composer-input";
    chat.footer.children[1].attrs["data-testid"] = "composer-send-button";
  }
  install(one.card, two.card);
  assert.equal(chatEditor(), null);
  assert.equal(chatControls(), null);
});
