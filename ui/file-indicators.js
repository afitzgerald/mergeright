const baseReuse = 60_000;
const cacheLimit = 48;

export function createFileIndicators({engine, onChange, now = Date.now}) {
  const cache = new Map();
  let failures;
  let base;

  function load(action, identity, revision, duration) {
    const cached = cache.get(identity);
    if (cached && (cached.loading || cached.until > now())) return;
    const next = {loading: true, value: cached?.value ?? []};
    cache.delete(identity);
    cache.set(identity, next);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
    Promise.resolve().then(() => engine(action, revision)).then(
      value => finish(Array.isArray(value) ? value : []),
      () => finish([]),
    );
    function finish(value) {
      if (cache.get(identity) !== next) return;
      Object.assign(next, {loading: false, value, until: now() + duration});
      if (identity === failures || identity === base) onChange();
    }
  }

  function select(pr, failedChecks = [], checkRevision = 0) {
    if (!pr?.id || !pr.updatedSha || !pr.baseRef) {
      base = failures = undefined;
      return;
    }
    const revision = {id: pr.id, headSha: pr.updatedSha, baseRef: pr.baseRef};
    failures = failedChecks.length ? JSON.stringify(["failures", revision, checkRevision, failedChecks.map(check =>
      [check.id, check.name, check.state, check.jobId, check.externalId, check.startedAt, check.completedAt])]) : undefined;
    base = pr.conflicted ? JSON.stringify(["base", revision]) : undefined;
    if (failures) load("fileFailures", failures, revision, Infinity);
    if (base) load("baseChangedPaths", base, revision, baseReuse);
  }

  function state() {
    return {failures: cache.get(failures)?.value ?? [], basePaths: cache.get(base)?.value ?? []};
  }

  function failureState() {
    return cache.get(failures);
  }

  return {select, state, failureState};
}
