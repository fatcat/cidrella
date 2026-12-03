/**
 * A listed instance that says it took over as the controller (SEC-070-08).
 * Saying so proves nothing: any instance on the list can. A controller steps
 * down only for the member it handed over to, and is contested by any other
 * until an admin decides; a member leaves a controller that still answers
 * only for the member that controller named. The main paths are in
 * controller-promotion.test.js and controller-promotion-findings.test.js.
 *
 * A file of its own because one file can join about 20 boxes
 * (tests/helpers/instance-estate.js).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/db/init.js', async (importOriginal) =>
  (await import('../helpers/instances.js')).perInstanceDb(await importOriginal()),
);
vi.mock('../../src/backends/index.js', async () =>
  (await import('../helpers/fake-backends.js')).fakeBackendsModule(),
);

const {
  api,
  auditOf,
  dataOfRecord,
  epochOf,
  estate,
  hello,
  posingAsController,
  rowOf,
  silentLongEnough,
  useEstates,
  write,
} = await import('../helpers/instance-estate.js');
const { CONTROLLER, readSyncState, storedMode } = await import('../../src/sync/log.js');
const { controllerOf, isFenced } = await import('../../src/sync/mode.js');
const { contestedState } = await import('../../src/sync/promotion-state.js');
const { followNewController, syncOnce } = await import('../../src/sync/member.js');
const { findController } = await import('../../src/sync/find-controller.js');
const { CONTROLLER_HEADER, EPOCH_HEADER } = await import('../../src/sync/controller-call.js');
const { readCredential } = await import('../../src/sync/credential.js');
const { takeOverIfNamed } = await import('../../src/services/controller-promotion.js');
const { readSetting, upsertSetting } = await import('../../src/models/setting.js');
const { syncRequest } = await import('../../src/utils/sync-client.js');

useEstates();

// `from` tells `to` it took over at `epoch`, on its own credential.
const tellFence = (from, to, epoch) =>
  syncRequest({
    address: '127.0.0.1',
    port: to.port,
    fingerprint: to.identity.fingerprint,
    method: 'POST',
    path: '/api/sync/fence',
    credential: readCredential(from.db),
    body: { epoch },
  });

describe('a listed instance that says it took over (SEC-070-08)', () => {
  it('leaves the controller the controller, contested, and its members where they are', async () => {
    const [c, a, b] = await estate('ctl-k', 'alpha-k', 'beta-k');
    const undo = posingAsController(a, 2);
    try {
      // By the fence route, on its own credential.
      const told = await tellFence(a, c, 2);
      expect(told.status).toBe(409);
      expect(JSON.parse(told.body.toString('utf8')).code).toBe('contested');
      expect(storedMode(c.db)).toBe(CONTROLLER);
      expect(isFenced(c.db)).toBe(false);
      expect(contestedState(c.db)).toMatchObject({ epoch: 2, by_instance_id: a.id });
      // Still the controller: it takes changes and says so.
      expect((await write(c, '1,1')).status).toBe(200);
      expect((await hello(c, readCredential(b.db))).body).toMatchObject({
        mode: 'controller',
        contested: { by_instance_id: a.id, epoch: 2 },
      });
      // And by a member's request through the fencing rule: the same.
      expect(
        (
          await hello(c, readCredential(b.db), {
            [EPOCH_HEADER]: '2',
            [CONTROLLER_HEADER]: a.id,
          })
        ).body.code,
      ).toBe('contested');
      expect(auditOf(c, 'controller_contested')).toMatchObject({ by: 'alpha-k', epoch: 2 });

      // Beta's controller answers: alpha's word does not move it.
      expect(await findController(b.db)).toBeNull();
      expect(controllerOf(b.db).instance_id).toBe(c.id);
      await syncOnce(b.db);
      expect(readSetting(b.db, 'map_home')).toBe('1,1');
    } finally {
      undo();
    }

    // An admin there removes alpha: nothing it says counts after that.
    expect((await api(c).post('/api/instances/contested/remove').send({})).status).toBe(400);
    const removed = await api(c).post('/api/instances/contested/remove').send({ confirm: true });
    expect(removed.status).toBe(200);
    expect(contestedState(c.db)).toBeNull();
    expect(rowOf(c, a)).toBeUndefined();
    expect(auditOf(c, 'controller_contest_dismissed')).toMatchObject({ by: 'alpha-k' });
    expect((await api(c).get('/api/instances')).body.promotion.contested).toBeNull();
    const again = posingAsController(a, 3);
    try {
      const told = await tellFence(a, c, 3);
      expect(told.status).toBe(401);
    } finally {
      again();
    }
    expect(contestedState(c.db)).toBeNull();
    expect(storedMode(c.db)).toBe(CONTROLLER);
  }, 30_000);

  it('is followed by a member only once its controller has been silent long enough, and left when that one answers again', async () => {
    const [c, a, b] = await estate('ctl-w', 'alpha-w', 'beta-w');
    upsertSetting(c.db, 'map_home', 'on-c');
    await syncOnce(b.db);
    await c.unplug();
    const undo = posingAsController(a, 2);
    try {
      // A restart or an update looks like this: beta waits.
      expect(await followNewController(b.db)).toBeNull();
      expect(controllerOf(b.db).instance_id).toBe(c.id);
      silentLongEnough(b.db);
      expect(await followNewController(b.db)).toMatchObject({ instance_id: a.id, epoch: 2 });
    } finally {
      undo();
    }

    // The controller is back, never told of a takeover: beta goes back to it,
    // from a full copy, at the controller's own epoch.
    await c.listen();
    upsertSetting(c.db, 'map_home', 'later-on-c');
    expect(await followNewController(b.db)).toMatchObject({ instance_id: c.id, epoch: 1 });
    // A member's audit row waits in its outbox for the controller.
    const outbox = b.db
      .prepare(
        "SELECT payload FROM sync_outbox WHERE payload LIKE '%instance_followed_controller%'",
      )
      .all()
      .map((row) => JSON.parse(row.payload));
    expect(outbox.at(-1).details).toMatchObject({ to: 'ctl-w', from: 'alpha-w', returned: true });
    expect(readSyncState(b.db, 'cursor')).toBeNull();
    await syncOnce(b.db);
    expect(readSetting(b.db, 'map_home')).toBe('later-on-c');
    expect(dataOfRecord(b.db)).toEqual(dataOfRecord(c.db));
    expect(epochOf(b)).toBe(1);
    // And it stays: nothing to check back on.
    expect(await followNewController(b.db)).toBeNull();
    expect(controllerOf(b.db).instance_id).toBe(c.id);
  }, 60_000);

  it('follows the member a frozen controller hands over to at once', async () => {
    const [c, a, b] = await estate('ctl-h', 'alpha-h', 'beta-h');
    await api(c)
      .post(`/api/instances/${rowOf(c, a).id}/promote`)
      .expect(200);
    await syncOnce(a.db);
    await c.unplug();
    expect(await takeOverIfNamed(a.db)).toBe(true);
    await c.listen();
    // Beta never synced the handover: the frozen controller says it.
    expect(readSetting(b.db, 'controller_handover_to')).toBeNull();
    expect(await followNewController(b.db)).toMatchObject({ instance_id: a.id, epoch: 2 });
  }, 30_000);
});
