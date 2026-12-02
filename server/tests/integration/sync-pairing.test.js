/**
 * A member joining a controller and following it, over a real HTTPS
 * connection pinned to the controller's sync identity: two databases, one
 * process. The controller is the test database (the routes read it); the
 * member is a database of its own, handed to the member code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';

const { setupTestDb, cleanupTestDb, enableIpv6 } = await import('../helpers/test-db.js');
const { databaseThrough, LATEST_MIGRATION } = await import('../helpers/migrations.js');
const { listenLocal } = await import('../helpers/free-port.js');
const { default: syncRoutes } = await import('../../src/routes/sync.js');
const { ensureSyncIdentity, syncFingerprint } = await import('../../src/sync/identity.js');
const proofs = await import('../../src/sync/identity-proof.js');
const { estateTables, GUARD_MESSAGE, MEMBER, readSyncState, storedMode, syncStatus } =
  await import('../../src/sync/log.js');
const { controllerOf } = await import('../../src/sync/mode.js');
const { joinController, JoinError, sendOutbox, syncOnce } =
  await import('../../src/sync/member.js');
const { createJoinToken, listInstances, removeMember } =
  await import('../../src/models/sync-instance.js');
const { replaceLeases } = await import('../../src/models/dhcp-lease.js');
const { setSetting } = await import('../../src/db/init.js');
const { recordAudit } = await import('../../src/services/audit.js');

let controller;
let controllerDir;
let identity;
let server;
let port;
const tmpDirs = [];

beforeAll(async () => {
  ({ db: controller, tmpDir: controllerDir } = await setupTestDb());
  enableIpv6(controller);
  identity = ensureSyncIdentity(controllerDir);
  const app = express();
  app.use(express.json());
  app.use('/api/sync', syncRoutes);
  server = https.createServer(
    { key: fs.readFileSync(identity.keyPath), cert: fs.readFileSync(identity.certPath) },
    app,
  );
  port = await listenLocal(server);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  cleanupTestDb(controllerDir);
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A new install at the same schema, with its own sync identity. */
function newBox() {
  const { db, tmpDir } = databaseThrough(LATEST_MIGRATION, { tmpDirs });
  ensureSyncIdentity(tmpDir);
  return { db, dir: tmpDir };
}

const token = () => createJoinToken(controller, { fingerprint: identity.fingerprint }).token;
const join = (box, joinToken = token()) =>
  joinController(box.db, { address: '127.0.0.1', port, token: joinToken }, { restart: () => {} });

/** The data of record of `db`, table by table, in key order. */
function estate(db) {
  return Object.fromEntries(
    estateTables(db).map((table) => [
      table.name,
      db
        .prepare(
          `SELECT ${table.columns.join(', ')} FROM ${table.name} AS r
           WHERE ${table.isEstateRow('r')} ORDER BY ${table.key}`,
        )
        .all(),
    ]),
  );
}

describe('joining a controller', () => {
  it('refuses a token that is not one, and one the controller never made', async () => {
    const box = newBox();
    await expect(join(box, 'nonsense')).rejects.toMatchObject({ code: 'token_refused' });
    const forged = `cj1_${identity.fingerprint}_${'x'.repeat(43)}`;
    await expect(join(box, forged)).rejects.toMatchObject({ code: 'token_refused' });
    expect(storedMode(box.db)).not.toBe(MEMBER);
    expect(listInstances(controller).filter((row) => !row.is_controller)).toEqual([]);
  });

  it('refuses a controller whose certificate is not the one the token names', async () => {
    const box = newBox();
    const other = `cj1_${'ab'.repeat(32)}_${'x'.repeat(43)}`;
    const err = await join(box, other).catch((e) => e);
    expect(err).toBeInstanceOf(JoinError);
    // Told the same as no answer at all (SEC-070-08).
    expect(err.code).toBe('unreachable');
    expect(err.message).toMatch(/did not answer at/);
    expect(storedMode(box.db)).not.toBe(MEMBER);
  });

  it('refuses a box on another schema, and keeps the token for a retry', async () => {
    const box = newBox();
    box.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(LATEST_MIGRATION + 1);
    const joinToken = token();
    await expect(join(box, joinToken)).rejects.toMatchObject({
      code: 'schema_mismatch',
      message: expect.stringMatching(
        /^This CIDRella is at version \S+ and the one joining is at \S+\. Update both/,
      ),
    });
    box.db.prepare('DELETE FROM schema_version WHERE version = ?').run(LATEST_MIGRATION + 1);
    await expect(join(box, joinToken)).resolves.toMatchObject({ controller: {} });
  });
});

describe('a join that names an identity (SEC-070-02)', () => {
  const { callProof, JOIN_PURPOSE } = proofs;
  // A join request as a box would send it, with `over` changed.
  const joinBody = (box, over = {}) => ({
    token: token(),
    instance_id: readSyncState(box.db, 'instance_id') ?? crypto.randomUUID(),
    name: 'by-hand',
    port: 8443,
    fingerprint: syncFingerprint(box.dir),
    proof: callProof(box.dir, identity.fingerprint, JOIN_PURPOSE),
    version: 'test',
    schema: syncStatus(controller).schema,
    ...over,
  });
  const send = async (body) => {
    const { syncRequest } = await import('../../src/utils/sync-client.js');
    const response = await syncRequest({
      address: '127.0.0.1',
      port,
      fingerprint: identity.fingerprint,
      method: 'POST',
      path: '/api/sync/join',
      body,
    });
    return { status: response.status, body: JSON.parse(response.body.toString('utf8')) };
  };
  const rows = () => listInstances(controller).filter((row) => !row.is_controller);

  it('refuses a box that does not prove it holds the key behind its fingerprint', async () => {
    const box = newBox();
    const other = newBox();
    const before = rows().length;
    for (const proof of [
      undefined,
      'nonsense',
      callProof(other.dir, identity.fingerprint, JOIN_PURPOSE),
    ]) {
      const refused = await send(joinBody(box, { proof }));
      expect(refused).toMatchObject({ status: 403, body: { code: 'identity_unproven' } });
    }
    // A proof made for another purpose, or for another controller, is not one.
    for (const proof of [
      callProof(box.dir, identity.fingerprint, 'logs'),
      callProof(box.dir, 'ab'.repeat(32), JOIN_PURPOSE),
    ]) {
      expect((await send(joinBody(box, { proof }))).body.code).toBe('identity_unproven');
    }
    expect(rows()).toHaveLength(before);
  });

  it('refuses a join that takes over a listed instance, and keeps the token', async () => {
    const real = newBox();
    await join(real);
    const realId = readSyncState(real.db, 'instance_id');
    const realRow = rows().find((row) => row.instance_id === realId);
    const intruder = newBox();

    // Its ID with the intruder's own, proven identity.
    const tokenKept = token();
    const asIt = await send(joinBody(intruder, { instance_id: realId, token: tokenKept }));
    expect(asIt).toMatchObject({ status: 409, body: { code: 'already_listed' } });
    // Its fingerprint under a new ID: the intruder cannot prove it.
    const itsKey = await send(
      joinBody(intruder, { instance_id: crypto.randomUUID(), fingerprint: realRow.fingerprint }),
    );
    expect(itsKey.body.code).toBe('identity_unproven');

    // The real member's row and credential are untouched.
    expect(rows().find((row) => row.instance_id === realId)).toEqual(realRow);
    await expect(syncOnce(real.db)).resolves.toBeTruthy();
    // The refused token is still good.
    expect((await send(joinBody(intruder, { token: tokenKept }))).status).toBe(200);
  });

  it('lets a box join again under its own ID with the identity it had', async () => {
    const box = newBox();
    await join(box);
    const again = await send(joinBody(box));
    expect(again.status).toBe(200);
    expect(
      rows().filter((row) => row.instance_id === readSyncState(box.db, 'instance_id')),
    ).toHaveLength(1);
  });
});

describe('a join that fails after the controller said yes', () => {
  it('leaves the box as it was and off the controller’s list', async () => {
    const box = newBox();
    // The first copy cannot be applied: its last step, the cursor, is refused.
    box.db.exec(
      "CREATE TRIGGER break_apply BEFORE INSERT ON sync_state WHEN NEW.key = 'cursor' BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    const before = listInstances(controller).length;
    const settings = () => box.db.prepare('SELECT key, value FROM settings ORDER BY key').all();
    const had = settings();

    const err = await join(box).catch((e) => e);

    expect(settings()).toEqual(had);

    expect(err).toBeInstanceOf(JoinError);
    expect(storedMode(box.db)).not.toBe(MEMBER);
    expect(fs.existsSync(path.join(box.dir, 'sync', 'credential'))).toBe(false);
    expect(listInstances(controller)).toHaveLength(before);
  });
});

describe('a member', () => {
  let box;
  beforeAll(async () => {
    box = newBox();
    setSetting('map_home', '1,2');
    await join(box);
  });

  it('holds the controller’s data of record and knows its controller', () => {
    expect(storedMode(box.db)).toBe(MEMBER);
    expect(estate(box.db)).toEqual(estate(controller));
    expect(controllerOf(box.db)).toMatchObject({
      address: '127.0.0.1',
      port,
      fingerprint: identity.fingerprint,
    });
    const credential = path.join(box.dir, 'sync', 'credential');
    expect(fs.statSync(credential).mode & 0o777).toBe(0o600);
    expect(
      box.db.prepare("SELECT value FROM settings WHERE key = 'dhcp_enabled'").get().value,
    ).toBe('false');
  });

  it('is on the controller’s list, by the address it called from', () => {
    const row = listInstances(controller).find((r) => !r.is_controller && r.last_contact_at);
    expect(row).toMatchObject({
      address: '127.0.0.1',
      schema_version: syncStatus(controller).schema,
    });
  });

  it('cannot reuse its join token', async () => {
    const joinToken = token();
    await join(newBox(), joinToken);
    await expect(join(newBox(), joinToken)).rejects.toMatchObject({ code: 'token_refused' });
  });

  it('refuses a write to the data of record, and takes one about itself', () => {
    expect(() =>
      box.db.prepare("UPDATE settings SET value = '9,9' WHERE key = 'map_home'").run(),
    ).toThrow(GUARD_MESSAGE);
    expect(() =>
      box.db.prepare("INSERT INTO settings (key, value) VALUES ('map_home_2', 'x')").run(),
    ).not.toThrow();
    box.db.prepare("DELETE FROM settings WHERE key = 'map_home_2'").run();
    expect(() => box.db.prepare('DELETE FROM users').run()).toThrow(GUARD_MESSAGE);
    expect(() => box.db.prepare("INSERT INTO folders (name) VALUES ('nope')").run()).toThrow(
      GUARD_MESSAGE,
    );
    // Host keys and host columns stay its own.
    box.db.prepare("UPDATE settings SET value = '8443' WHERE key = 'https_port'").run();
    box.db.prepare("UPDATE sync_instances SET last_contact_at = 'now'").run();
  });

  it('follows the controller, both address families', async () => {
    const subnet = controller
      .prepare(
        `INSERT INTO subnets (cidr, name, network_address, broadcast_address, prefix_length,
           total_addresses, status) VALUES ('10.88.0.0/24', 'pair', '10.88.0.0', '10.88.0.255', 24, 256, 'allocated')`,
      )
      .run().lastInsertRowid;
    const inAnHour = new Date(Date.now() + 3600_000).toISOString();
    replaceLeases(
      controller,
      [
        {
          ip: '10.88.0.10',
          mac: 'aa:bb:cc:88:00:10',
          hostname: 'four',
          expiresAt: inAnHour,
          subnetId: subnet,
        },
        {
          ip: '2001:db8:88::10',
          hostname: 'six',
          expiresAt: inAnHour,
          subnetId: null,
          duid: '00:01:00:01:aa',
        },
      ],
      { lifecycleValidated: true },
    );
    setSetting('map_home', '3,4');
    await expect(syncOnce(box.db)).resolves.toBe('current');
    expect(estate(box.db)).toEqual(estate(controller));
    expect(box.db.prepare('SELECT ip_address FROM dhcp_leases ORDER BY id').all()).toHaveLength(2);

    controller.prepare('DELETE FROM dhcp_leases').run();
    await syncOnce(box.db);
    expect(estate(box.db)).toEqual(estate(controller));
  });

  it('waits on the controller when there is nothing new, and tells it where it is', async () => {
    const started = Date.now();
    await expect(syncOnce(box.db, { wait: 1 })).resolves.toBe('current');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    const mine = controllerOf(box.db);
    expect(mine).not.toBeNull();
    const behind = listInstances(controller).filter(
      (row) => !row.is_controller && row.cursor === syncStatus(controller).head,
    );
    expect(behind.length).toBeGreaterThan(0);
  });

  it('sends its audit rows to the controller, which records them as the member’s', async () => {
    recordAudit({ action: 'pairing_tested', entityType: 'test', details: { n: 7 } });
    box.db.prepare('INSERT INTO sync_outbox (kind, payload) VALUES (?, ?)').run(
      'audit',
      JSON.stringify({
        action: 'member_did',
        actor: 'pat',
        details: { ip: 'fd00:88::1' },
        at: '2026-11-01T10:00:00.000Z',
      }),
    );
    // A row naming a user of the estate keeps that user's name.
    const user = controller.prepare('SELECT id, username FROM users ORDER BY id LIMIT 1').get();
    box.db.prepare('INSERT INTO sync_outbox (kind, payload) VALUES (?, ?)').run(
      'audit',
      JSON.stringify({
        action: 'member_user_did',
        userId: user.id,
        actor: user.username,
        source: 'ui',
        sourceIp: '10.88.0.7',
        at: new Date().toISOString(),
      }),
    );
    expect(
      controller.prepare("SELECT 1 FROM audit_log WHERE action = 'member_did'").get(),
    ).toBeUndefined();

    expect(await sendOutbox(box.db)).toBe(2);

    expect(box.db.prepare('SELECT count(*) AS n FROM sync_outbox').get().n).toBe(0);
    const row = controller.prepare("SELECT * FROM audit_log WHERE action = 'member_did'").get();
    // A name that is no user's is not kept (SEC-070-05), and a time before
    // the member joined is taken as its joining.
    const joined = controller
      .prepare('SELECT created_at FROM sync_instances WHERE instance_id = ?')
      .get(
        box.db.prepare("SELECT value FROM sync_state WHERE key = 'instance_id'").get().value,
      ).created_at;
    expect(row).toMatchObject({ actor: null, user_id: null });
    expect(row.created_at >= joined, `${row.created_at} vs ${joined}`).toBe(true);
    expect(row.origin).toMatch(/^member:/);
    const named = controller
      .prepare("SELECT * FROM audit_log WHERE action = 'member_user_did'")
      .get();
    expect(named).toMatchObject({ user_id: user.id, actor: user.username, source: 'ui' });
    expect(named.source_ip).toBe('10.88.0.7');
    expect(JSON.parse(row.details)).toEqual({ ip: 'fd00:88::1' });
    // And the row comes back down with the next sync, as data of record.
    await syncOnce(box.db);
    expect(
      box.db.prepare("SELECT 1 FROM audit_log WHERE action = 'member_did'").get(),
    ).toBeDefined();
  });

  it('keeps sending when one waiting row names a user who is gone, or is not an audit row', async () => {
    const queue = box.db.prepare('INSERT INTO sync_outbox (kind, payload) VALUES (?, ?)');
    queue.run(
      'audit',
      JSON.stringify({ action: 'by_a_ghost', userId: 987654, entityId: { odd: 1 } }),
    );
    queue.run('audit', 'not json');
    queue.run('audit', JSON.stringify({ action: 'after_the_ghost' }));

    expect(await sendOutbox(box.db)).toBe(3);

    expect(box.db.prepare('SELECT count(*) AS n FROM sync_outbox').get().n).toBe(0);
    expect(
      controller
        .prepare("SELECT user_id, entity_id FROM audit_log WHERE action = 'by_a_ghost'")
        .get(),
    ).toEqual({ user_id: null, entity_id: null });
    expect(
      controller.prepare("SELECT 1 FROM audit_log WHERE action = 'after_the_ghost'").get(),
    ).toBeDefined();
  });

  it('claims a two-factor step for it once (SEC-070-07)', async () => {
    const { syncRequest } = await import('../../src/utils/sync-client.js');
    const user = controller.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
    const claim = (step) =>
      syncRequest({
        address: '127.0.0.1',
        port,
        fingerprint: identity.fingerprint,
        method: 'POST',
        path: '/api/sync/totp-step',
        credential: fs.readFileSync(path.join(box.dir, 'sync', 'credential'), 'utf8').trim(),
        body: { user_id: user.id, step },
      });
    const step = Math.floor(Date.now() / 30_000);
    expect((await claim(step)).status).toBe(204);
    const again = await claim(step);
    expect(again.status).toBe(409);
    expect(JSON.parse(again.body.toString('utf8')).code).toBe('totp_step_used');
    expect((await claim('x')).status).toBe(400);
  });

  it('refuses a member that asks for a full copy too often (SEC-070-08)', async () => {
    const { SNAPSHOTS_PER_HOUR, resetSnapshotBudgets } = await import('../../src/routes/sync.js');
    const { syncRequest } = await import('../../src/utils/sync-client.js');
    resetSnapshotBudgets();
    const credential = fs.readFileSync(path.join(box.dir, 'sync', 'credential'), 'utf8').trim();
    const local = syncStatus(controller);
    // A dataset that is not this controller's always gets a full copy.
    const ask = () =>
      syncRequest({
        address: '127.0.0.1',
        port,
        fingerprint: identity.fingerprint,
        credential,
        path: `/api/sync/changes?schema=${local.schema}&dataset=not-this-one&since=0`,
      });
    for (let i = 0; i < SNAPSHOTS_PER_HOUR; i++) expect((await ask()).status).toBe(200);
    const refused = await ask();
    expect(refused.status).toBe(429);
    expect(JSON.parse(refused.body.toString('utf8')).code).toBe('rate_limited');
    resetSnapshotBudgets();
  });

  it('does not let a member claim a cursor it cannot hold', async () => {
    const credential = fs.readFileSync(path.join(box.dir, 'sync', 'credential'), 'utf8').trim();
    const mine = () =>
      listInstances(controller).find(
        (row) =>
          row.instance_id ===
          box.db.prepare("SELECT value FROM sync_state WHERE key = 'instance_id'").get().value,
      );
    const before = mine().cursor;
    const { syncRequest } = await import('../../src/utils/sync-client.js');
    const local = syncStatus(controller);
    await syncRequest({
      address: '127.0.0.1',
      port,
      fingerprint: identity.fingerprint,
      credential,
      path: `/api/sync/changes?schema=${local.schema}&dataset=${local.dataset}&since=${local.head + 1_000_000}`,
    });
    expect(mine().cursor).toBe(before);
  });

  it('pauses when the two sides are on different schemas', async () => {
    box.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(LATEST_MIGRATION + 1);
    const err = await syncOnce(box.db).catch((e) => e);
    expect(err.code).toBe('paused');
    expect(err.message).toMatch(/Update the older one/);
    box.db.prepare('DELETE FROM schema_version WHERE version = ?').run(LATEST_MIGRATION + 1);
  });

  it('starts over from a snapshot when a delta will not go in', async () => {
    await syncOnce(box.db);
    // This copy's log holds a number the controller is about to use for
    // another change: the delta fails the same way however often it is tried.
    box.db
      .prepare("INSERT INTO sync_log (seq, tbl, pk, op) VALUES (?, 'settings', 'stray', 'u')")
      .run(syncStatus(controller).head + 1);
    setSetting('map_home', '6,1');
    await expect(syncOnce(box.db)).rejects.toThrow(/UNIQUE/);
    expect(box.db.prepare("SELECT 1 FROM sync_state WHERE key = 'cursor'").get()).toBeUndefined();
    await syncOnce(box.db);
    expect(estate(box.db)).toEqual(estate(controller));
    expect(box.db.prepare("SELECT 1 FROM sync_log WHERE pk = 'stray'").get()).toBeUndefined();
  });

  it('starts over from a snapshot when the controller starts a new dataset', async () => {
    const { startNewDataset } = await import('../../src/sync/log.js');
    startNewDataset(controller);
    setSetting('map_home', '5,6');
    await syncOnce(box.db);
    expect(syncStatus(box.db).dataset).toBe(syncStatus(controller).dataset);
    expect(estate(box.db)).toEqual(estate(controller));
  });

  it('is turned away once the controller removes it', async () => {
    for (const row of listInstances(controller)) removeMember(controller, row.id);
    await expect(syncOnce(box.db)).rejects.toMatchObject({ code: 'unknown_member' });
  });
});
