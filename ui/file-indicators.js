const baseReuse = 60_000;
// A failed read (a check moved mid-read, a network error, a log GitHub could not serve) is
// asked again after this. So is an unrecognised log from a check that only just finished,
// which GitHub may not have finished writing; an older one stays unrecognised.
const failureRetry = 30_000;
const logSettle = 120_000;
const cacheLimit = 48;
// Shared, so state() returns the same arrays until a load lands and callers can compare them.
const none = Object.freeze([]);

export function createFileIndicators({engine, onChange, now = Date.now}) {
  const cache = new Map();
  let failures;
  let base;

  function load(action, identity, revision, duration, retry = () => false) {
    const cached = cache.get(identity);
    if (cached && (cached.loading || cached.until > now())) return;
    const next = {loading: true, value: cached?.value ?? []};
    cache.delete(identity);
    cache.set(identity, next);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
    Promise.resolve().then(() => engine(action, revision)).then(
      value => {
        const rows = Array.isArray(value) ? value : [];
        finish(rows, rows.some(retry) ? failureRetry : duration);
      },
      () => finish(next.value, failureRetry),
    );
    function finish(value, reuse) {
      if (cache.get(identity) !== next) return;
      Object.assign(next, {loading: false, value, until: now() + reuse});
      if (identity === failures || identity === base) onChange();
    }
  }

  function select(pr, failedChecks = []) {
    if (!pr?.id || !pr.updatedSha || !pr.baseRef) {
      base = failures = undefined;
      return;
    }
    const revision = {id: pr.id, headSha: pr.updatedSha, baseRef: pr.baseRef};
    // Not keyed by checkRevision: it moves on any check change, and the failing checks'
    // ids, states and completion times already say whether these logs changed.
    failures = failedChecks.length ? JSON.stringify(["failures", revision, failedChecks.map(check =>
      [check.id, check.name, check.state, check.jobId, check.externalId, check.startedAt, check.completedAt])]) : undefined;
    base = pr.conflicted ? JSON.stringify(["base", revision]) : undefined;
    const finished = new Map(failedChecks.map(check => [check.id, Date.parse(check.completedAt)]));
    const retry = row => row?.retry === true || (row?.category === "unknown"
      && now() - finished.get(row.checkId) < logSettle);
    if (failures) load("fileFailures", failures, revision, Infinity, retry);
    if (base) load("baseChangedPaths", base, revision, baseReuse);
  }

  function state() {
    return {failures: cache.get(failures)?.value ?? none, basePaths: cache.get(base)?.value ?? none};
  }

  function failureState() {
    return cache.get(failures);
  }

  return {select, state, failureState};
}
