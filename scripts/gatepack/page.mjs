// The app's own window, seen and clicked through Chromium's debugging port. Nothing is attached to the
// main process, so the app quits as it does for a user.
import { writeFileSync } from "node:fs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs inside the page: the first button on top whose name fits, with the middle of it. */
const findButton = (source, flags) => {
  const pattern = new RegExp(source, flags);
  const names = [];
  let hidden;
  for (const node of document.querySelectorAll("button, [role=button]")) {
    const name = (node.getAttribute("aria-label") ?? node.innerText ?? "").replace(/\s+/g, " ").trim();
    const first = node.getBoundingClientRect();
    if (first.width === 0 || first.height === 0) continue;
    names.push(name);
    if (!pattern.test(name)) continue;
    node.scrollIntoView({ block: "nearest" });
    const box = node.getBoundingClientRect();
    const at = { name, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const top = document.elementFromPoint(at.x, at.y);
    if (node.disabled || node.getAttribute("aria-disabled") === "true") hidden = `${name}: switched off`;
    else if (!node.contains(top)) hidden = `${name}: covered by ${top?.tagName}`;
    else return at;
  }
  return { problem: hidden ?? "not there", names: names.slice(0, 40) };
};

export const openPage = async (port, { address = "lecturn://", seconds = 90 } = {}) => {
  const end = Date.now() + seconds * 1000;
  let target;
  let seen = "nothing answers on the port";
  while (!target && Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
      seen = list.map(({ type, url }) => `${type} ${url.slice(0, 60)}`).join(", ") || "no window";
      target = list.find(({ type, url }) => type === "page" && url.startsWith(address));
    } catch {}
    if (!target) await wait(300);
  }
  if (!target) throw new Error(`no window of the app within ${seconds} s: ${seen}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("the window refused the connection")); });
  const waiting = new Map();
  let next = 1;
  let open = true;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    const done = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) done?.reject(new Error(message.error.message)); else done?.resolve(message.result);
  };
  socket.onclose = () => { open = false; for (const { reject } of waiting.values()) reject(new Error("the window is gone")); waiting.clear(); };
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    if (!open) return reject(new Error("the window is gone"));
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${method}: no answer in 60 s`)); }, 60_000);
    const over = (then) => (value) => { clearTimeout(timer); then(value); };
    waiting.set(id, { resolve: over(resolve), reject: over(reject) });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (action, ...args) => {
    const { result, exceptionDetails } = await command("Runtime.evaluate", {
      expression: `(${action})(${args.map((arg) => JSON.stringify(arg)).join(",")})`, awaitPromise: true, returnByValue: true, userGesture: false,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** One mouse click in the middle of a button, as the window gets it from a mouse. */
  const click = async (pattern, limit = 30) => {
    const last = Date.now() + limit * 1000;
    let found;
    while (Date.now() < last) {
      found = await run(findButton, pattern.source, pattern.flags);
      if (!found.problem) {
        // The button may still move while its dialog opens.
        await wait(400);
        const again = await run(findButton, pattern.source, pattern.flags);
        if (!again.problem && Math.abs(again.x - found.x) < 1 && Math.abs(again.y - found.y) < 1) {
          const at = { x: again.x, y: again.y };
          await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
          await command("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
          await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
          return again.name;
        }
      }
      await wait(300);
    }
    throw new Error(`no click on ${pattern} within ${limit} s: ${JSON.stringify(found)}`);
  };
  const text = () => run(() => document.body.innerText);
  return {
    run, click, text,
    waitForText: async (words, limit = 30) => {
      const last = Date.now() + limit * 1000;
      while (Date.now() < last) { if ((await text()).includes(words)) return; await wait(300); }
      throw new Error(`"${words}" not shown within ${limit} s; shown: ${JSON.stringify((await text()).slice(0, 400))}`);
    },
    picture: async (file) => writeFileSync(file, Buffer.from((await command("Page.captureScreenshot", { format: "jpeg", quality: 45 })).data, "base64")),
    close: () => socket.close(),
  };
};
