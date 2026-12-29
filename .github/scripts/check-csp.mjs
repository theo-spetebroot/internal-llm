// Uses the web client in Chrome and fails on any violation of its Content-Security-Policy,
// whether the policy is enforced or only reported. No dependency: Chrome is driven through its
// DevTools protocol.
//
//   BASE_URL=http://localhost:8080 CSP_EMAIL=… CSP_PASSWORD=… node .github/scripts/check-csp.mjs
//
// The account must be an administrator (the "Instance" view), and the API must use the mock
// provider (its answer contains a code block). CHROME_PATH is the browser, `google-chrome` by
// default.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  BASE_URL = "http://localhost:8080",
  CSP_EMAIL,
  CSP_PASSWORD,
} = process.env;
if (!CSP_EMAIL || !CSP_PASSWORD)
  throw new Error("Set CSP_EMAIL and CSP_PASSWORD");

const WIDTHS = [1440, 390];
const WAIT_MS = 20_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chrome = spawn(process.env.CHROME_PATH ?? "google-chrome", [
  "--headless=new",
  "--remote-debugging-port=0",
  "--no-first-run",
  `--user-data-dir=${mkdtempSync(join(tmpdir(), "check-csp-"))}`,
  "about:blank",
]);

/** Opens the DevTools connection; returns the function that sends a command. */
async function connect() {
  const url = await new Promise((resolve, reject) => {
    let output = "";
    chrome.on("error", reject);
    chrome.on("exit", () => reject(new Error(`Chrome stopped:\n${output}`)));
    chrome.stderr.on("data", (data) => {
      output += data;
      const match = /ws:\/\/\S+/.exec(output);
      if (match) resolve(match[0]);
    });
  });
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("No connection to Chrome"));
  });
  const pending = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const { id, error, result } = JSON.parse(data);
    const command = pending.get(id);
    if (!command) return;
    pending.delete(id);
    if (error) command.reject(new Error(error.message));
    else command.resolve(result);
  };
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      lastId += 1;
      pending.set(lastId, { resolve, reject });
      socket.send(JSON.stringify({ id: lastId, method, params, sessionId }));
    });
}

// Runs in every page before its own scripts. Kept in the session storage across page loads.
const RECORD_VIOLATIONS = `document.addEventListener('securitypolicyviolation', (event) => {
  const seen = JSON.parse(sessionStorage.getItem('csp-violations') ?? '[]');
  seen.push([location.pathname, event.effectiveDirective, event.blockedURI,
    event.sourceFile + ':' + event.lineNumber].join(' | '));
  sessionStorage.setItem('csp-violations', JSON.stringify(seen));
});`;

/** The journey of a user at one window width, in a fresh session. Returns the violations. */
async function checkWidth(send, width) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", {
    url: "about:blank",
    browserContextId,
  });
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const page = (method, params) => send(method, params, sessionId);

  const run = async (expression) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (exceptionDetails) {
      throw new Error(
        `${expression}: ${exceptionDetails.exception?.description}`,
      );
    }
    return result.value;
  };
  const until = async (condition) => {
    for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(100)) {
      // The page may be loading.
      if (await run(condition).catch(() => false)) return;
    }
    const text = await run("document.body.innerText.slice(0, 300)").catch(
      () => "",
    );
    throw new Error(
      `Never true at ${width} px: ${condition}\nThe page shows: ${text}`,
    );
  };
  const open = async (path, ready) => {
    await page("Page.navigate", { url: BASE_URL + path });
    await until(
      `location.pathname + location.search === ${JSON.stringify(path)} && ${ready}`,
    );
  };
  const type = async (selector, text) => {
    await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await page("Input.insertText", { text });
  };
  /** Clicks the element whose accessible name, or text, starts with `name`. */
  const click = async (name) => {
    const element = `[...document.querySelectorAll('button, [role=radio]')].find((button) =>
      (button.ariaLabel ?? button.innerText).trim().startsWith(${JSON.stringify(name)}))`;
    await until(`!!${element}`);
    await run(`${element}.click()`);
  };
  const has = (selector) =>
    `!!document.querySelector(${JSON.stringify(selector)})`;

  await page("Page.enable");
  await page("Page.addScriptToEvaluateOnNewDocument", {
    source: RECORD_VIOLATIONS,
  });
  await page("Emulation.setDeviceMetricsOverride", {
    width,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await open("/login", has("input[type=password]"));
  await type("input[type=email]", CSP_EMAIL);
  await type("input[type=password]", CSP_PASSWORD);
  await run(`document.querySelector('form').requestSubmit()`);
  await until(has("main textarea"));

  // An answer, with its code highlighted.
  await type("main textarea", "Hello");
  await click("Envoyer");
  await until(has(".code-block code span[style]"));
  await until(
    `!${has(".is-streaming")} && !document.querySelector('[aria-label^="Arrêter"]')`,
  );
  await click("Copier");

  await click("Supprimer");
  await until(has("[role=alertdialog]"));
  await click("Annuler");
  await until(`!${has("[role=alertdialog]")}`);

  if (width < 768) {
    await click("Ouvrir la navigation");
    await until(has("[role=dialog]"));
  }
  for (const theme of ["Sombre", "Clair", "Système"]) await click(theme);

  for (const path of ["/usage", "/usage?vue=instance"]) {
    await open(
      path,
      `document.querySelectorAll('figure details').length === 2`,
    );
    await run(
      `document.querySelectorAll('details').forEach((table) => { table.open = true; })`,
    );
  }
  await open("/unknown/page", has("main h1, main p"));
  // The events are sent asynchronously.
  await sleep(500);

  // The recorder works: a script the policy forbids is seen.
  const violations = await run(
    `JSON.parse(sessionStorage.getItem('csp-violations') ?? '[]')`,
  );
  await run(`document.head.append(Object.assign(document.createElement('script'), {
    textContent: 'void 0' }))`);
  await until(
    `(sessionStorage.getItem('csp-violations') ?? '').includes('script-src-elem | inline')`,
  );
  return violations;
}

let failed = false;
try {
  const send = await connect();
  for (const width of WIDTHS) {
    const violations = [...new Set(await checkWidth(send, width))];
    console.log(`${width} px: ${violations.length} violation(s)`);
    for (const violation of violations) console.log(`  ${violation}`);
    failed ||= violations.length > 0;
  }
} catch (error) {
  console.error(error);
  failed = true;
}
chrome.kill();
process.exit(failed ? 1 : 0);
