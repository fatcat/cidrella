/**
 * A member's audit rows are its word (SEC-070-05): takeOutboxRows keeps a
 * user's name only for the user the row names, a source and an address only
 * when they are one, a time no earlier than the member's joining, and no more
 * rows an hour than the allowance; the rest wait in the member's outbox.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const { setupTestDb, cleanupTestDb } = await import('../helpers/test-db.js');
const { AUDIT_ROWS_PER_HOUR, resetAuditRowBudgets, takeOutboxRows } =
  await import('../../src/sync/outbox-intake.js');

let db;
let tmpDir;
const MEMBER_ID = '00000000-0000-4000-8000-0000000000aa';

beforeEach(async () => {
  ({ db, tmpDir } = await setupTestDb());
  resetAuditRowBudgets();
  db.prepare(
    `INSERT INTO sync_instances (instance_id, name, address, port, fingerprint, is_controller, created_at)
     VALUES (?, 'm1', '10.0.0.2', 443, ?, 0, datetime('now', '-1 day'))`,
  ).run(MEMBER_ID, 'ab'.repeat(32));
});
afterEach(() => cleanupTestDb(tmpDir));

const take = (rows) => takeOutboxRows(db, rows, { name: 'm1', instanceId: MEMBER_ID });
const audit = (id, payload) => ({ id, kind: 'audit', payload: { action: 'x', ...payload } });
const rowOf = (action) => db.prepare('SELECT * FROM audit_log WHERE action = ?').get(action);

describe("a member's audit rows", () => {
  it('keep only what this box can tell is true', () => {
    const user = db.prepare('SELECT id, username FROM users ORDER BY id LIMIT 1').get();
    take([
      audit(1, { action: 'named', userId: user.id, actor: user.username, sourceIp: 'fd00:1::7' }),
      audit(2, { action: 'other', userId: user.id, actor: 'somebody-else', source: 'ui' }),
      audit(3, { action: 'claims', actor: user.username, source: 'a b; c', sourceIp: 'nope' }),
      audit(4, { action: 'backdated', at: '2001-01-01T00:00:00Z' }),
    ]);
    expect(rowOf('named')).toMatchObject({ user_id: user.id, actor: user.username });
    expect(rowOf('named').source_ip).toBe('fd00:1::7');
    expect(rowOf('other')).toMatchObject({ user_id: user.id, actor: null, source: 'ui' });
    expect(rowOf('claims')).toMatchObject({ user_id: null, actor: null, source: null });
    expect(rowOf('claims').source_ip).toBeNull();
    const joined = db
      .prepare('SELECT created_at FROM sync_instances WHERE instance_id = ?')
      .get(MEMBER_ID).created_at;
    expect(rowOf('backdated').created_at >= joined).toBe(true);
    for (const action of ['named', 'other', 'claims', 'backdated']) {
      expect(rowOf(action).origin).toBe('member:m1');
    }
  });

  it('are rationed an hour, and the rest are left for later', () => {
    const rows = Array.from({ length: AUDIT_ROWS_PER_HOUR + 5 }, (_, i) =>
      audit(i + 1, { action: 'flood' }),
    );
    const taken = take(rows);
    expect(taken).toHaveLength(AUDIT_ROWS_PER_HOUR);
    expect(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'flood'").get().n).toBe(
      AUDIT_ROWS_PER_HOUR,
    );
    // A box taking in its own outbox is not rationed.
    const own = takeOutboxRows(db, [audit(9999, { action: 'own' })], {
      name: 'm1',
      instanceId: MEMBER_ID,
      own: true,
    });
    expect(own).toEqual([9999]);
  });
});
