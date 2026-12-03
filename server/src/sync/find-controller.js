/**
 * A member finding the controller to follow (docs/REDUNDANCY-PLAN.md,
 * section 7, Fencing). The controller can change: an admin promotes a member,
 * with the old controller's help or without it. Nobody tells the other
 * members, so each asks around.
 *
 * Every instance is in this member's copy of sync_instances with the address
 * the controller knew it by and the fingerprint of its sync certificate. The
 * member asks each `GET /api/sync/hello` over a connection pinned to that
 * fingerprint, with its own credential (the hashes are data of record, so
 * whichever instance took over knows this member), and follows the one that
 * says it is the controller at the highest epoch, when that epoch is no
 * lower than any this member has seen. Saying so proves nothing (SEC-070-08):
 * any listed instance can. So a member leaves a controller that still
 * answers as the controller only for the member that controller named for a
 * handover, which this copy holds as `controller_handover_to` and a frozen
 * controller says in its answer (`handover_to`). One that
 * answers as fenced or as a member has stepped down, and the highest
 * controller is followed. One that does not answer at all is waited for
 * UNPROVEN_FOLLOW_AFTER_MS (longer than an update) before an instance it did
 * not name is followed; then the member checks back on it (checkBack) and
 * returns to it if it is still the controller and does not know of that
 * takeover, or an admin there rejected it. Following is rewriting the pointer in
 * sync_state: the dataset, the cursor and the credential stay, and the next
 * request for changes goes to the new controller, which answers with what is
 * missing or, when this copy holds changes it never had, with everything.
 *
 * Two instances claiming the same epoch means two members were promoted at
 * once. Nothing here can settle that; the lowest instance_id is followed so
 * every member at least picks the same one.
 */
import path from 'path';
import { CONTROLLER, MEMBER, readSyncState, storedMode, writeSyncState } from './log.js';
import {
  answerEpoch,
  callInstance,
  EPOCH_LEAP,
  jsonBody,
  knownEpoch,
  MODE_HEADER,
} from './controller-call.js';
import { readCredential } from './credential.js';
import { IDENTITY_HEADER, identityProof } from './identity-proof.js';
import { controllerOf } from './mode.js';
import {
  controllerSilentSince,
  followedUnproven,
  noteControllerSilent,
  setFollowedUnproven,
} from './promotion-state.js';
import { instancePeer } from '../models/sync-instance.js';
import { readSetting } from '../models/setting.js';

const HELLO_TIMEOUT_MS = 5_000;
// How long a member's controller must stay silent before it follows an
// instance that controller did not name: longer than an update or a reboot.
export const UNPROVEN_FOLLOW_AFTER_MS = 10 * 60_000;

// What an answer says of a takeover its controller contests, or null.
function contestedOf(answer) {
  const contested = answer.contested;
  if (typeof contested?.by_instance_id !== 'string') return null;
  const epoch = Number(contested.epoch);
  return { by_instance_id: contested.by_instance_id.slice(0, 64), epoch };
}

// What an instance says of DHCP as its copy has it, or null when it says nothing usable.
function dhcpOf(answer) {
  const dhcp = answer.dhcp;
  const term = Number(dhcp?.term);
  if (typeof dhcp?.active_instance_id !== 'string' || !Number.isSafeInteger(term) || term < 0) {
    return null;
  }
  const text = (value) => (typeof value === 'string' && value ? value.slice(0, 64) : null);
  return {
    active: dhcp.active_instance_id.slice(0, 64),
    term,
    here: dhcp.here === true,
    handoverFrom: text(dhcp.handover_from),
    handoverSince: text(dhcp.handover_since),
  };
}

/**
 * Ask the instance at `peer` who it is. Resolves the peer with what it
 * answered (`mode`, `epoch`, `name`, and `dhcp`: which instance serves DHCP
 * as its copy has it), or null when it did not answer as the instance the
 * list says it is. One attempt, a few seconds. A box with no credential (a
 * controller that was replaced) proves which instance it is by its sync
 * identity instead (sync/identity-proof.js).
 *
 * An instance that does not know the caller (it took over before this box
 * joined the controller it replaced) refuses, and still says its mode and
 * epoch: that resolves the peer with those and `stranger: true`. Such an
 * instance cannot be followed, only joined, but it is a controller that
 * answers.
 */
export async function hello(db, peer, credential, { asOf = null } = {}) {
  try {
    const response = await callInstance(db, peer, {
      path: '/api/sync/hello',
      asOf,
      credential,
      headers: credential
        ? {}
        : { [IDENTITY_HEADER]: identityProof(path.dirname(db.name), peer.fingerprint) },
      timeoutMs: HELLO_TIMEOUT_MS,
    });
    const tooFar = (epoch) => epoch > knownEpoch(db) + EPOCH_LEAP;
    if (response.status === 401) {
      const mode = response.headers[MODE_HEADER];
      const epoch = answerEpoch(response);
      if (typeof mode !== 'string' || epoch === null || tooFar(epoch)) return null;
      return { ...peer, mode, epoch, name: String(peer.name), dhcp: null, stranger: true };
    }
    if (response.status !== 200) return null;
    const answer = jsonBody(response);
    const epoch = Number(answer.epoch);
    if (typeof answer.instance_id !== 'string' || !Number.isSafeInteger(epoch)) return null;
    // An instance is who the list says it is, or it is not asked again.
    if (peer.instance_id && answer.instance_id !== peer.instance_id) return null;
    // No promotion takes an estate this far in one step.
    if (tooFar(epoch)) return null;
    return {
      ...peer,
      mode: answer.mode,
      epoch,
      name: String(answer.name || peer.name),
      dhcp: dhcpOf(answer),
      contested: contestedOf(answer),
      handoverTo: typeof answer.handover_to === 'string' ? answer.handover_to.slice(0, 64) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Ask every other instance this box can reach who it is: the controller it
 * follows first, when it follows one, then every listed instance with an
 * address. Resolves their answers in that order, null for one that did not
 * answer. Never rejects.
 */
export function askEveryone(db) {
  const current = controllerOf(db);
  const self = readSyncState(db, 'instance_id');
  const peers = db
    .prepare(
      `SELECT instance_id, name, address, port, fingerprint FROM sync_instances
       WHERE instance_id IS NOT ? AND instance_id IS NOT ?
         AND address IS NOT NULL AND fingerprint IS NOT NULL`,
    )
    .all(self, current?.instance_id ?? null);
  const credential = readCredential(db);
  return Promise.all(
    [...(current ? [current] : []), ...peers].map((peer) => hello(db, peer, credential)),
  );
}

const pointerOf = (peer, epoch) => ({
  instance_id: peer.instance_id,
  name: String(peer.name).slice(0, 255),
  address: peer.address,
  port: peer.port,
  fingerprint: peer.fingerprint,
  epoch,
});

/**
 * Ask every other instance who the controller is, and follow a new one when
 * the rules above allow it. Resolves the controller now followed when it
 * changed, else null. Never rejects.
 */
export async function findController(db, now = Date.now()) {
  const current = controllerOf(db);
  if (!current || !readCredential(db)) return null;
  // An instance that does not know this member cannot be followed.
  const [standing, ...answers] = (await askEveryone(db)).map((answer) =>
    answer?.stranger ? null : answer,
  );
  // The pointer may have moved while the answers came in.
  if (controllerOf(db)?.instance_id !== current.instance_id) return null;
  noteControllerSilent(db, !standing, now);

  const known = knownEpoch(db);
  // The controller followed now holds unless another claims a higher epoch.
  // One that is gone, fenced or behind what this box has seen holds nothing.
  const holds = standing?.mode === CONTROLLER && standing.epoch >= known;
  const claims = answers
    .filter((answer) => answer?.mode === CONTROLLER)
    .filter((answer) => (holds ? answer.epoch > standing.epoch : answer.epoch >= known));
  // The one takeover this member can know was given: the controller named
  // it, in this copy or in its own answer just now.
  const named = standing?.handoverTo || readSetting(db, 'controller_handover_to');
  const proven = claims.filter((answer) => answer.instance_id === named);
  const silentFor = now - (controllerSilentSince(db) ?? now);
  let pool = claims;
  if (holds) pool = proven;
  else if (!standing && silentFor < UNPROVEN_FOLLOW_AFTER_MS) pool = proven;
  const best = pool.sort(
    (a, b) => b.epoch - a.epoch || a.instance_id.localeCompare(b.instance_id),
  )[0];
  if (!best) return null;

  const followed = pointerOf(best, best.epoch);
  // Followed because the controller did not answer, not because it named it:
  // remember it, to check back on (checkBack). The first one stays when this
  // happens twice.
  const unproven = !standing && best.instance_id !== named;
  db.transaction(() => {
    writeSyncState(db, 'controller', JSON.stringify(followed));
    if (!unproven) setFollowedUnproven(db, null);
    else if (!followedUnproven(db)) {
      setFollowedUnproven(db, { previous: current, since: new Date(now).toISOString() });
    }
    noteControllerSilent(db, false);
  })();
  console.log(
    `[sync] ${followed.name} is the controller now (epoch ${followed.epoch}), ` +
      `following it instead of ${current.name}`,
  );
  return followed;
}

/**
 * On a member that followed a controller its own did not name, while its own
 * did not answer: ask that one again. Fenced or a member now, it accepted the
 * takeover, and there is nothing more to check. Still the controller and
 * contesting the takeover of the instance followed now, an admin there has
 * not decided: stay. Still the controller and not contesting it (an admin
 * there removed that instance, or it never heard of the takeover): follow it
 * again, from a full copy, since this copy has the other instance's changes.
 * Resolves the controller returned to, or null. Never rejects.
 */
export async function checkBack(db) {
  const held = followedUnproven(db);
  if (!held || storedMode(db) !== MEMBER) return null;
  const current = controllerOf(db);
  const credential = readCredential(db);
  if (!current || !credential || !held.previous?.fingerprint) return null;
  // As of the epoch it left that one at: it claims no takeover to it.
  const previousEpoch = Number(held.previous.epoch);
  const answer = await hello(db, held.previous, credential, {
    asOf: {
      epoch: Number.isSafeInteger(previousEpoch) && previousEpoch > 0 ? previousEpoch : 1,
      controller: held.previous.instance_id,
    },
  });
  if (!answer || answer.stranger) return null;
  if (answer.mode !== CONTROLLER) {
    setFollowedUnproven(db, null);
    return null;
  }
  if (answer.contested?.by_instance_id === current.instance_id) return null;
  if (controllerOf(db)?.instance_id !== current.instance_id) return null;
  const back = pointerOf(answer, answer.epoch);
  db.transaction(() => {
    writeSyncState(db, 'controller', JSON.stringify(back));
    // As a join does: this copy is of another controller's log, and the epoch
    // it knew is above the one it returns to.
    db.prepare("DELETE FROM sync_state WHERE key IN ('cursor', 'copy_from', 'epoch')").run();
    setFollowedUnproven(db, null);
    noteControllerSilent(db, false);
  })();
  console.log(
    `[sync] ${back.name} is the controller again (epoch ${back.epoch}) and does not accept ` +
      `the takeover by ${current.name}: following it again`,
  );
  return back;
}

// A takeover claim is checked once in a while, not on every request that
// makes it: each check is a call to another instance.
const CLAIM_CHECK_MS = 30_000;
const claimChecks = new Map();

/**
 * Does the listed instance `instanceId` answer, over a connection pinned to
 * its certificate, that it is the controller at `epoch` or a newer one?
 * Resolves true or false, never rejects. A controller steps down on this, not
 * on what a caller says (SEC-070-01): any member holds a credential, and a
 * credential is not a takeover. One check per claim at a time, and its answer
 * is kept for CLAIM_CHECK_MS.
 */
export function confirmsTakeover(db, instanceId, epoch) {
  const peer = instancePeer(db, instanceId);
  if (!peer || !Number.isSafeInteger(epoch)) return Promise.resolve(false);
  const key = `${db.name}|${instanceId}|${epoch}`;
  const kept = claimChecks.get(key);
  if (kept && Date.now() - kept.at < CLAIM_CHECK_MS) return kept.result;
  const result = hello(db, peer, readCredential(db)).then(
    (answer) =>
      Boolean(answer) && !answer.stranger && answer.mode === CONTROLLER && answer.epoch >= epoch,
  );
  claimChecks.set(key, { at: Date.now(), result });
  for (const [old, check] of claimChecks) {
    if (Date.now() - check.at >= CLAIM_CHECK_MS) claimChecks.delete(old);
  }
  return result;
}
