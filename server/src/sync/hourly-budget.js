/**
 * An allowance per member per hour, for what a member sends that becomes
 * rows on the controller: new address rows from its sightings
 * (sync/member-facts.js), audit rows from its outbox (sync/outbox-intake.js).
 * Kept in memory: a restart starts every member over, which is the most it
 * can gain.
 */
const HOUR_MS = 3_600_000;

/**
 * A budget of `limit` per key per hour. `take(key)` is true and counts one
 * while the key has some left; past it, false, with one log line an hour
 * saying `what` is held back. `reset()` is for tests.
 */
export function hourlyBudget(limit, what) {
  const budgets = new Map();
  return {
    take(key, now = Date.now()) {
      let budget = budgets.get(key);
      if (!budget || now - budget.since >= HOUR_MS) {
        budget = { since: now, used: 0 };
        budgets.set(key, budget);
      }
      if (budget.used >= limit) {
        if (!budget.warned) {
          console.warn(`[sync] ${key} sent more ${what} than an hour allows; the rest wait`);
          budget.warned = true;
        }
        return false;
      }
      budget.used++;
      return true;
    },
    reset: () => budgets.clear(),
  };
}
