/** Generate a diagnostic renderer probe for a signed-out CI copy.
 * It uses the vendor's existing bridge, touches only temporary status markers
 * and never requests credentials, a debugger or new permissions.
 */

const marker = process.argv[2];
const mode = process.argv[3] ?? "isolated";
if (mode !== "isolated" && mode !== "shared") throw new Error("invalid data mode");
if (!marker || !marker.startsWith("/") || marker.includes("\n")) {
  throw new Error("expected an absolute marker path");
}

console.log(
  "(" + (async function smoke(marker, mode) {
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    const bridge = window.__CONDUCTOR_DESKTOP_INTERNALS__;
    if (!bridge || typeof bridge.invoke !== "function") {
      throw new Error("Hats Electron smoke: missing desktop invoke bridge");
    }
    const stage = async (name) => {
      const command = "printf '%s\\n' " + quote(name) + " > " + quote(marker);
      const result = await bridge.invoke("execute_shell_command", { shell: "bash", command });
      if (result?.code !== 0) throw new Error("Hats Electron smoke: shell command failed");
      console.info("Hats Electron smoke: " + name);
    };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const until = async (predicate, timeout, description) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = predicate();
        if (value) return value;
        await wait(100);
      }
      throw new Error("Hats Electron smoke: " + description);
    };
    const assertHealthy = () => {
      const text = document.body?.innerText || "";
      const fatal = [
        "Part of Conductor stopped unexpectedly",
        "Failed to start agents",
        "The runner exited during startup",
        "Failed to start authentication",
        "Authentication failed",
        "Couldn't start sign-in",
      ];
      if (fatal.some(message => text.includes(message))) {
        throw new Error("Hats Electron smoke: native startup or authentication error is visible");
      }
    };
    await stage("bridge-ok");
    await until(() => window.__conductorHats &&
      document.querySelector('script[src="/hats-panel.js"]') &&
      document.querySelector('script[src="/hats-guard.js"]') &&
      document.getElementById("cma-style")?.sheet,
      30000, "installed panel or styles not loaded");
    if (!!document.querySelector('meta[name="hats-data-mode"][content="shared"]') !== (mode === "shared")) {
      throw new Error("Hats Electron smoke: wrong data mode marker");
    }
    assertHealthy();
    await stage("panel-loaded");
    const usable = (node) => {
      if (!node?.isConnected || node.hidden || !node.getClientRects().length) return false;
      const rect = node.getBoundingClientRect();
      const left = Math.max(0, rect.left);
      const right = Math.min(window.innerWidth, rect.right);
      const top = Math.max(0, rect.top);
      const bottom = Math.min(window.innerHeight, rect.bottom);
      if (right - left < 8 || bottom - top < 8) return false;
      for (let parent = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.visibility !== "visible" || style.display === "none" || Number(style.opacity) === 0) {
          return false;
        }
      }
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return !!hit && node.contains(hit);
    };
    const findTrigger = () => ["cma-toolbar-btn", "cma-chip"]
      .map(id => document.getElementById(id)).find(usable);
    const trigger = await until(findTrigger, 30000, "account control not visibly clickable");
    await stage("trigger-visible");
    trigger.remove();
    const recovered = await until(findTrigger, 15000, "removed account control did not recover");
    if (recovered === trigger) throw new Error("Hats Electron smoke: detached control reused");
    await stage("trigger-recovered");
    recovered.click();
    const panel = await until(() => {
      const node = document.querySelector(".cma-panel");
      return node && node.querySelectorAll("button.cma-card").length >= 3 &&
        /Claude/i.test(node.textContent || "") && /Codex/i.test(node.textContent || "") && node;
    }, 15000, "provider menu did not load");
    await stage("providers-loaded");
    for (const provider of ["Claude Code", "Codex"]) {
      const card = Array.from(panel.querySelectorAll("button.cma-card"))
        .find(node => node.querySelector(".cma-name")?.textContent === provider);
      if (!card) throw new Error("Hats Electron smoke: missing provider " + provider);
      card.click();
      await until(() => panel.querySelector(".cma-title")?.textContent.includes(provider) &&
        panel.querySelector("button.cma-add") &&
        panel.querySelector(".cma-slot .cma-name")?.textContent === "Smoke-profile",
        10000, "provider view or signed-out account did not load");
      const signin = panel.querySelector("button.cma-signin");
      if (!signin) throw new Error("Hats Electron smoke: signed-out action missing");
      signin.click();
      await until(() => panel.querySelector(".cma-form .cma-name")?.textContent === "Sign in to Smoke-profile",
        10000, "existing-account sign-in form missing");
      panel.querySelector("button.cma-back").click();
      await until(() => panel.querySelectorAll("button.cma-card").length >= 3,
        10000, "provider back navigation failed");
      Array.from(panel.querySelectorAll("button.cma-card"))
        .find(node => node.querySelector(".cma-name")?.textContent === provider).click();
      panel.querySelector("button.cma-add").click();
      const input = panel.querySelector(".cma-form input");
      if (!input) throw new Error("Hats Electron smoke: add-account form missing");
      input.value = "invalid/name";
      panel.querySelector(".cma-form button.cma-go").click();
      await until(() => panel.querySelector(".cma-form .cma-note")?.textContent.includes("Letters, digits"),
        10000, "invalid profile not rejected");
      panel.querySelector("button.cma-back").click();
      await until(() => panel.querySelectorAll("button.cma-card").length >= 3,
        10000, "provider back navigation failed");
    }
    await stage("account-forms-ok");
    const toggle = (label) => Array.from(panel.querySelectorAll("button.cma-card"))
      .find(node => node.querySelector(".cma-name")?.textContent === label);
    toggle("Turn routing off").click();
    await until(() => toggle("Turn routing on"), 15000, "routing was not disabled");
    toggle("Turn routing on").click();
    await until(() => toggle("Turn routing off"), 15000, "routing was not re-enabled");
    await stage("routing-toggle-ok");
    const mobile = await until(() => {
      const node = document.getElementById("cma-mobile-btn");
      return usable(node) && node;
    }, 15000, "mobile access control not visibly clickable");
    mobile.click();
    await until(() => {
      const view = document.querySelector(".cma-panel");
      return view?.querySelector(".cma-title")?.textContent.includes("Mobile access") &&
        view.textContent.includes("Open a workspace");
    }, 10000, "signed-out mobile access view missing");
    assertHealthy();
    mobile.click();
    /* Exercise the production bundle with both authenticated-layout shapes in
     * the real Electron DOM, without authenticating or writing agent data. */
    const fixture = document.createElement("section");
    fixture.style.cssText = "position:fixed;left:25%;right:25%;bottom:80px;z-index:10000;background:Canvas;color:CanvasText;padding:12px";
    const composer = (create) => {
      const card = document.createElement("div");
      if (create) card.setAttribute("role", "dialog");
      const host = document.createElement("div");
      host.setAttribute("data-testid", "composer-input");
      const editor = document.createElement("div");
      editor.contentEditable = "true";
      editor.setAttribute("data-placeholder", "What do you want to work on?");
      editor.style.minHeight = "28px";
      host.appendChild(editor);
      const footer = document.createElement("div");
      footer.style.cssText = "display:flex;align-items:center;gap:4px";
      const model = document.createElement("button");
      model.textContent = "Model";
      const action = document.createElement("button");
      action.textContent = create ? "Create" : "Send";
      if (!create) action.setAttribute("data-testid", "composer-send-button");
      footer.append(model, action);
      card.append(host, footer);
      return { card, footer };
    };
    const normal = composer(false);
    const terminal = document.createElement("textarea");
    fixture.append(normal.card, terminal);
    document.body.appendChild(fixture);
    try {
      await until(() => {
        const button = document.getElementById("cma-toolbar-btn");
        return normal.footer.contains(button) && usable(button) &&
          !document.getElementById("cma-chip");
      }, 10000, "normal chat composer lost its account control");
      await stage("chat-layout-ok");
      const creation = composer(true);
      fixture.appendChild(creation.card);
      const chip = await until(() => {
        const node = document.getElementById("cma-chip");
        return creation.footer.contains(node) && usable(node) && node;
      }, 10000, "creation composer account chip is missing");
      chip.click();
      await until(() => {
        const view = document.querySelector(".cma-panel");
        return view && /New workspace/.test(view.textContent || "") &&
          view.querySelectorAll("button.cma-card").length >= 3;
      }, 10000, "creation preference did not load");
      chip.click();
      creation.card.remove();
      await until(() => {
        const button = document.getElementById("cma-toolbar-btn");
        return normal.footer.contains(button) && usable(button) &&
          !document.getElementById("cma-chip");
      }, 10000, "closing creation composer did not restore chat control");
      await stage("creation-layout-ok");
    } finally {
      fixture.remove();
    }
    await until(findTrigger, 15000, "account controls did not recover after fixture removal");
    if (mode === "isolated") {
      const signup = await until(() => {
        assertHealthy();
        return Array.from(document.querySelectorAll("button")).find(node =>
          !node.disabled && node.getClientRects().length > 0 &&
          node.innerText.trim() === "Sign up"
        );
      }, 30000, "vendor sign-up button unavailable");
      await stage("signup-starting");
      signup.click();
      await until(() => {
        assertHealthy();
        return document.body?.innerText.includes("Finish signing in");
      }, 30000, "vendor authentication did not reach the browser handoff state");
      await stage("signup-start-ok");
      await wait(2000);
      assertHealthy();
    }
    await stage("hats-electron-smoke-ok");
  }).toString() + ")(" + JSON.stringify(marker) + "," + JSON.stringify(mode) + ").catch(error => console.error(error));"
);
