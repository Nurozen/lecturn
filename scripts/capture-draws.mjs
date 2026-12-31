// Capture-only (not for merge), the same file on both sides (F9): counts how often each React component of a debug app is
// drawn. React tells its DevTools hook about each commit; a component was drawn when its fiber is new or carries the
// "performed work" flag (the rule React DevTools uses). Sent to the app over the debugger; the app's files stay as they are.

/** Installs the counter once and sets it to zero. */
export const DRAWS_START = `(() => {
  const g = globalThis, hook = g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (!hook) return "no hook";
  const fresh = () => ({ commits: 0, mount: {}, again: {}, error: null, since: Date.now() });
  if (g.__f9draws) { Object.assign(g.__f9draws, fresh()); return "set to zero"; }
  const s = g.__f9draws = fresh();
  const drawn = new Set([0, 1, 11, 14, 15]);
  const name = (fiber) => { const t = fiber.type; const own = (x) => x && (x.displayName || x.name);
    return own(t) || own(t && t.render) || own(t && t.type) || own(t && t.type && t.type.render) || "(anonymous)"; };
  const add = (into, fiber) => { const n = name(fiber); into[n] = (into[n] || 0) + 1; };
  const count = (root) => {
    const todo = [[root.current, root.current.alternate]];
    while (todo.length > 0) {
      const [next, before] = todo.pop();
      if (next === before) continue;
      if (drawn.has(next.tag)) { if (before === null) add(s.mount, next); else if ((next.flags & 1) === 1) add(s.again, next); }
      if (before !== null && next.child === before.child) continue;
      for (let child = next.child; child !== null; child = child.sibling) todo.push([child, before === null ? null : child.alternate]);
    }
  };
  const real = hook.onCommitFiberRoot;
  hook.onCommitFiberRoot = function (id, root) {
    s.commits += 1;
    try { count(root); } catch (error) { s.error = String(error); }
    return real ? real.apply(this, arguments) : undefined;
  };
  return "installed";
})()`;

/** What was drawn since the start, as JSON. */
export const DRAWS_READ = `JSON.stringify(globalThis.__f9draws ?? null)`;
