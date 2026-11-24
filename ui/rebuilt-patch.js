const idle = Object.freeze({ status: "idle" });
const maxCompletedPatches = 4;

function requestFor(pr, file, { commit } = {}) {
  if (commit || !pr?.id || !pr.updatedSha || !pr.baseRef || !file?.path ||
      file.patch || file.binary || !(file.additions > 0 || file.deletions > 0)) return null;
  return { id: pr.id, path: file.path, headSha: pr.updatedSha, baseRef: pr.baseRef };
}

function requestKey(request) {
  return request && JSON.stringify(request);
}

export function createRebuiltPatch({ engine, onChange }) {
  const entries = new Map();
  let active;
  let pending;

  function state(pr, file, scope) {
    const key = requestKey(requestFor(pr, file, scope));
    return entries.get(key) ?? idle;
  }

  function keepRecent() {
    const completed = [...entries.keys()].filter((key) => entries.get(key).status !== "loading");
    const excess = completed.length - maxCompletedPatches;
    if (excess > 0) {
      for (const key of completed.filter((key) => key !== active).slice(0, excess)) entries.delete(key);
    }
  }

  function cancelPending() {
    if (!pending) return;
    clearTimeout(pending.timer);
    entries.delete(pending.key);
    pending = undefined;
  }

  function select(pr, file, scope, delay = 0) {
    const request = requestFor(pr, file, scope);
    const key = requestKey(request);
    if (active !== key) cancelPending();
    active = key;
    if (pending && pending.key === key && !delay) {
      clearTimeout(pending.timer);
      pending.start();
      return;
    }
    if (!key || entries.has(key)) return;
    const loading = { status: "loading" };
    entries.set(key, loading);

    function finish(result) {
      if (entries.get(key) !== loading) return;
      entries.delete(key);
      entries.set(key, result);
      keepRecent();
      if (active === key) onChange();
    }

    const start = () => {
      pending = undefined;
      Promise.resolve().then(() => engine("rebuiltPatch", request)).then(
        (result) => finish(typeof result?.patch === "string" && result.patch
          ? { status: "ready", patch: result.patch }
          : { status: "unavailable" }),
        (error) => finish({ status: "error", error: String(error) }),
      );
    };
    if (delay) pending = { key, start, timer: setTimeout(start, delay) };
    else start();
  }

  function retry(pr, file, scope) {
    const key = requestKey(requestFor(pr, file, scope));
    if (entries.get(key)?.status === "error") entries.delete(key);
    select(pr, file, scope);
  }

  function clear() {
    cancelPending();
    active = undefined;
    entries.clear();
  }

  return { select, state, retry, clear };
}
