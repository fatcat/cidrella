/**
 * What a change of controller leaves on a box (docs/REDUNDANCY-PLAN.md,
 * section 7). All of it is about this box alone, so it survives a restart
 * and never travels. In sync_state:
 *
 *   fenced           this box was the controller and another instance took
 *                    over at a higher epoch: { epoch, by_instance_id,
 *                    by_name, told_by_instance_id, told_by, since, snapshot }.
 *                    `by` is the instance the request named as the controller,
 *                    `told_by` the one that made the request, `snapshot` the
 *                    copy of the database saved then. A fenced box runs as a
 *                    member with no controller (sync/mode.js) until it joins
 *                    the new one or takes the role back.
 *   handover         this controller is handing over to a member and takes
 *                    no changes meanwhile: { to_instance_id, to_name, since }.
 *   handover_cancelled  the handover this controller called off last:
 *                    { to_instance_id, epoch }, `epoch` the one that member
 *                    would have taken. That member may have acted on it
 *                    already, so its takeover at that epoch still counts as
 *                    given (sync/require-member.js, SEC-070-08).
 *   contested        this box is the controller and an instance on its list
 *                    says it took over without being handed the role:
 *                    { epoch, by_instance_id, by_name, told_by_instance_id,
 *                    told_by, since }. The box stays the controller until an
 *                    admin steps it down or removes that instance (SEC-070-08).
 *   notice_contested this box took over without a handover and the controller
 *                    it replaced is back and contests it: { to_name, since }.
 *   followed_unproven this member follows a controller that took over without
 *                    a handover, while the one it followed before did not
 *                    answer: { previous, since }, `previous` that controller's
 *                    pointer. It checks back on it (sync/find-controller.js).
 *   controller_silent_since  when the controller this member follows first
 *                    failed to answer, cleared by the next round that works.
 *   epoch_base       where this controller's log carries on from another:
 *                    { head, from, epoch }. `head` is the head of the change
 *                    log when this box became the controller, `from` the
 *                    instance whose log it copied until then and `epoch` the
 *                    epoch of that log. A copy of that log at that epoch can
 *                    carry on from a cursor up to `head`, and no further.
 *
 * And in a 0600 file beside the credential (DATA_DIR/sync/), because it
 * holds credentials and a backup carries the database but not that
 * directory:
 *
 *   takeover notice  this box took over and still has to tell the controller
 *                    it replaced: { kind, to, credential, grant, epoch, base,
 *                    since }. Kept until that controller has heard. It is
 *                    written before the transaction that makes this box the
 *                    controller, so it counts only at the epoch it names.
 *
 * A leaf: it imports sync/log.js and sync/credential.js, nothing else of ours.
 */
import fs from 'fs';
import path from 'path';
import { syncDirOf } from './credential.js';
import { readSyncState, writeSyncState } from './log.js';

const FENCED = 'fenced';
const HANDOVER = 'handover';
const CONTESTED = 'contested';
const HANDOVER_CANCELLED = 'handover_cancelled';
// The answer's code (sync/controller-call.js names it CONTESTED too).
export const CONTESTED_CODE = 'contested';
const NOTICE_CONTESTED = 'notice_contested';
const FOLLOWED_UNPROVEN = 'followed_unproven';
const SILENT_SINCE = 'controller_silent_since';
const NOTICE_FILE = 'takeover-notice.json';
const EPOCH_BASE = 'epoch_base';

function readJson(db, key) {
  try {
    const value = JSON.parse(readSyncState(db, key));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

const forget = (db, key) => db.prepare('DELETE FROM sync_state WHERE key = ?').run(key);
const store = (db, key, value) =>
  value === null ? forget(db, key) : writeSyncState(db, key, JSON.stringify(value));

/** Why this box is fenced, or null when it is not. */
export const fencedState = (db) => readJson(db, FENCED);
export const setFenced = (db, value) => store(db, FENCED, value);

/** The handover this controller is frozen for, or null. */
export const handoverFreeze = (db) => readJson(db, HANDOVER);
export const setHandoverFreeze = (db, value) => store(db, HANDOVER, value);

/** The handover this controller called off last, or null. */
export const cancelledHandover = (db) => readJson(db, HANDOVER_CANCELLED);
export const setCancelledHandover = (db, value) => store(db, HANDOVER_CANCELLED, value);

/**
 * Whether this controller gave the role to `instanceId` at `epoch`: it is the
 * member it froze for, or the one it called a handover off from, at the
 * epoch that one would have taken (SEC-070-08).
 */
export function handedOverTo(db, instanceId, epoch, own) {
  if (!instanceId) return false;
  if (handoverFreeze(db)?.to_instance_id === instanceId) return true;
  const cancelled = cancelledHandover(db);
  return cancelled?.to_instance_id === instanceId && epoch === cancelled.epoch && own < epoch;
}

/** The takeover this controller contests, or null. */
export const contestedState = (db) => readJson(db, CONTESTED);
export const setContested = (db, value) => store(db, CONTESTED, value);

/** What a controller answers an instance whose takeover it contests. */
export function contestedAnswer(db) {
  const held = contestedState(db);
  return {
    error:
      `This controller did not hand over to ${held?.by_name || 'that instance'} and stays the ` +
      'controller until an admin there decides.',
    code: CONTESTED_CODE,
  };
}

/** The controller this box replaced and that contests it, or null. */
export const noticeContested = (db) => readJson(db, NOTICE_CONTESTED);
export const setNoticeContested = (db, value) => store(db, NOTICE_CONTESTED, value);

/** The controller this member left for one that took over unproven, or null. */
export const followedUnproven = (db) => readJson(db, FOLLOWED_UNPROVEN);
export const setFollowedUnproven = (db, value) => store(db, FOLLOWED_UNPROVEN, value);

/** When the controller this member follows stopped answering (ms), or null. */
export function controllerSilentSince(db) {
  const at = Number(readSyncState(db, SILENT_SINCE));
  return Number.isSafeInteger(at) && at > 0 ? at : null;
}
export function noteControllerSilent(db, silent, now = Date.now()) {
  if (!silent) return forget(db, SILENT_SINCE);
  if (controllerSilentSince(db) === null) writeSyncState(db, SILENT_SINCE, String(now));
}

const noticeFile = (db) => path.join(syncDirOf(db), NOTICE_FILE);

/** What this box still owes the controller it replaced, or null. */
export function takeoverNotice(db) {
  let notice;
  try {
    notice = JSON.parse(fs.readFileSync(noticeFile(db), 'utf8'));
  } catch {
    return null;
  }
  // One left by a takeover that never committed, or from an epoch since passed.
  return notice && notice.epoch === Number(readSyncState(db, 'epoch')) ? notice : null;
}

export function setTakeoverNotice(db, value) {
  if (value === null) return fs.rmSync(noticeFile(db), { force: true });
  fs.mkdirSync(syncDirOf(db), { recursive: true, mode: 0o700 });
  fs.writeFileSync(noticeFile(db), `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

/**
 * `{ head, from, epoch }` as described above, or null when this box never
 * took over. `from` and `epoch` are null in a database that stored the head
 * alone.
 */
export function epochBase(db) {
  let value;
  try {
    value = JSON.parse(readSyncState(db, EPOCH_BASE));
  } catch {
    return null;
  }
  if (typeof value === 'number') value = { head: value };
  if (!value || !Number.isSafeInteger(value.head)) return null;
  return {
    head: value.head,
    from: typeof value.from === 'string' ? value.from : null,
    epoch: Number.isSafeInteger(value.epoch) ? value.epoch : null,
  };
}
export const setEpochBase = (db, base) => store(db, EPOCH_BASE, base);
