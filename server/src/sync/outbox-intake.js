/**
 * What a controller does with the rows of a member's outbox (sync/member.js
 * sends them): the member's audit rows are written as that member's, and
 * what it observed (the clients its DNS proxy heard, DHCP fingerprints) goes
 * where this box's own observations go (sync/member-facts.js).
 *
 * A member that takes over as the controller has an outbox of its own that
 * nobody will ask for: it takes those rows in here itself.
 */
import { AUDIT_OUTBOX_KIND, insertAuditRow } from '../models/audit-log.js';
import { canonicalizeIp } from '../utils/address.js';
import { sqlTime, sqlTimeMs } from '../utils/sql-time.js';
import { hourlyBudget } from './hourly-budget.js';
import { applyMemberFact, isMemberFact } from './member-facts.js';

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);

// A member's audit rows are its word (SEC-070-05). What it says is kept only
// as far as this box can tell it is true, and how many it may add in an hour
// is rationed: the rest wait in its outbox for the next hour.
export const AUDIT_ROWS_PER_HOUR = 1000;
const auditRows = hourlyBudget(AUDIT_ROWS_PER_HOUR, 'audit rows');
/** Tests start each case with a full allowance. */
export const resetAuditRowBudgets = () => auditRows.reset();
// How far back a member's row may be dated: no earlier than its joining, nor
// than this.
const OLDEST_MS = 30 * 86_400_000;
// A source is a short name for what acted, as CIDRella's own rows use.
const SOURCE_RE = /^[\w.:-]{1,100}$/;

/**
 * Take `rows` ([{ id, kind, payload }]) from the instance named `name`,
 * whose instance_id is `instanceId`.
 * `skew` is how far this box's clock is ahead of the sender's, in ms. Returns
 * the ids taken: every row with one, whatever it holds. A row this box
 * cannot write is dropped with a line in the log, so it never holds up the
 * rest.
 */
export function takeOutboxRows(db, rows, { name, instanceId, skew = 0, own = false }) {
  const joined = sqlTimeMs(
    db.prepare('SELECT created_at FROM sync_instances WHERE instance_id = ?').get(instanceId)
      ?.created_at,
  );
  const memberTime = (iso) => {
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return null;
    const now = Date.now();
    const oldest = Math.max(now - OLDEST_MS, Number.isNaN(joined) ? 0 : joined);
    return sqlTime(Math.min(Math.max(time + skew, oldest), now));
  };
  const taken = [];
  const userName = db.prepare('SELECT username FROM users WHERE id = ?');
  for (const row of rows) {
    if (!Number.isInteger(row?.id)) continue;
    const payload = row.payload;
    const audit = row.kind === AUDIT_OUTBOX_KIND;
    // Past the hour's allowance an audit row stays in the member's outbox.
    // A box taking in its own outbox has none.
    if (audit && !own && !auditRows.take(name)) continue;
    taken.push(row.id);
    if (isMemberFact(row.kind)) {
      try {
        applyMemberFact(db, row.kind, payload, skew, instanceId);
      } catch (err) {
        console.warn(`[sync] dropped a ${row.kind} row from ${name}: ${err.message}`);
      }
      continue;
    }
    if (!audit || !payload || typeof payload.action !== 'string') continue;
    try {
      // The user may have been removed since.
      const user = Number.isInteger(payload.userId) ? userName.get(payload.userId) : null;
      const sourceIp = typeof payload.sourceIp === 'string' && canonicalizeIp(payload.sourceIp);
      insertAuditRow(db, {
        userId: user ? payload.userId : null,
        action: payload.action.slice(0, 100),
        entityType: text(payload.entityType, 100),
        entityId: ['string', 'number'].includes(typeof payload.entityId) ? payload.entityId : null,
        details: payload.details ?? null,
        // Only the name of the user the row names: a member cannot make a
        // row read as someone it does not say acted.
        actor: user && payload.actor === user.username ? user.username : null,
        // A member's word, so written as that member's: the origin names it.
        origin: `member:${name}`.slice(0, 255),
        source:
          typeof payload.source === 'string' && SOURCE_RE.test(payload.source)
            ? payload.source
            : null,
        sourceIp: sourceIp || null,
        at: memberTime(payload.at),
      });
    } catch (err) {
      console.warn(`[sync] dropped an audit row from ${name}: ${err.message}`);
    }
  }
  return taken;
}

const OWN_BATCH = 200;

/**
 * Take in this box's own outbox: what it queued as a member, now that it is
 * the controller. Returns how many rows it took.
 */
export function takeOwnOutbox(db, { name, instanceId }) {
  let count = 0;
  for (;;) {
    const waiting = db
      .prepare('SELECT id, kind, payload FROM sync_outbox ORDER BY id LIMIT ?')
      .all(OWN_BATCH);
    if (waiting.length === 0) return count;
    const rows = waiting.map((row) => {
      let payload = null;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        /* taken as nothing */
      }
      return { id: row.id, kind: row.kind, payload };
    });
    takeOutboxRows(db, rows, { name, instanceId, own: true });
    const forget = db.prepare('DELETE FROM sync_outbox WHERE id = ?');
    db.transaction(() => waiting.forEach((row) => forget.run(row.id)))();
    count += waiting.length;
  }
}
