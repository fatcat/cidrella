/**
 * The last two-factor step each user signed in with, which is what stops a
 * code being used twice (auth/totp.js, `afterStep`).
 *
 * The owner of the data keeps it on the user row. A member never writes that
 * row, so it keeps its own copy in sync_state, about this box alone, and
 * believes whichever is later: the row the controller sent, or what it saw.
 * Both lag the other boxes by a sync, so before a member takes a code it asks
 * the controller to claim the step (claimTotpStep): a code used on one box
 * is refused on every other one as long as the controller answers
 * (SEC-070-07). When it does not, the member goes by what it knows, so a
 * sign-in still works with the controller gone.
 */
import * as User from '../models/user.js';
import { MEMBER, storedMode } from '../sync/mode.js';
import { readSyncState, writeSyncState } from '../sync/log.js';
import { callController, jsonBody } from '../sync/controller-call.js';

// How long a sign-in waits for the controller before going by itself.
const CLAIM_TIMEOUT_MS = 3000;
export const TOTP_STEP_USED = 'totp_step_used';

const stateKey = (userId) => `totp_step:${userId}`;

/** The step a new code must come after, or null when any step will do. */
export function lastTotpStep(db, user) {
  const stored = user.totp_last_step ?? null;
  if (storedMode(db) !== MEMBER) return stored;
  const seen = Number(readSyncState(db, stateKey(user.id)));
  if (!Number.isInteger(seen) || seen <= 0) return stored;
  return stored == null ? seen : Math.max(stored, seen);
}

export function rememberTotpStep(db, userId, step) {
  if (storedMode(db) === MEMBER) writeSyncState(db, stateKey(userId), step);
  else User.recordTotpStep(db, userId, step);
}

/**
 * Take `step` for a sign-in: true when no box has used it or a later one. On
 * a member the controller is asked first; it refuses a step used anywhere.
 */
export async function claimTotpStep(db, userId, step) {
  if (storedMode(db) !== MEMBER) return User.claimTotpStep(db, userId, step);
  try {
    const response = await callController(db, {
      method: 'POST',
      path: '/api/sync/totp-step',
      body: { user_id: userId, step },
      timeoutMs: CLAIM_TIMEOUT_MS,
    });
    if (response.status === 409 && jsonBody(response).code === TOTP_STEP_USED) return false;
  } catch {
    /* the controller is away: this box's own record decides */
  }
  rememberTotpStep(db, userId, step);
  return true;
}
