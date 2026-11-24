export function accountBudget(limit) {
  if (!(limit?.limit > 0) || !Number.isFinite(limit.remaining)) return;
  const fraction = limit.remaining / limit.limit;
  const reset = new Date(limit.resetAt * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return { fraction, reset };
}
