/**
 * The addresses a member says it answers DNS on (`?addr=` on its sync
 * requests) are given to DHCP clients, so the controller keeps only the
 * plausible ones, after the request passed every check, and takes a change
 * at most once a minute (SEC-070-04).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/db/init.js', async (importOriginal) =>
  (await import('../helpers/instances.js')).perInstanceDb(await importOriginal()),
);
vi.mock('../../src/backends/index.js', async () =>
  (await import('../helpers/fake-backends.js')).fakeBackendsModule(),
);

const { estate, rowOf, useEstates } = await import('../helpers/instance-estate.js');
const { readCredential } = await import('../../src/sync/credential.js');
const { syncStatus } = await import('../../src/sync/log.js');
const { syncRequest } = await import('../../src/utils/sync-client.js');
const { invalidateSubnetCache } = await import('../../src/utils/ip-sync.js');

useEstates();

function managed(db, cidr, network, last, prefix) {
  db.prepare(
    `INSERT INTO subnets (cidr, name, network_address, broadcast_address, prefix_length,
      total_addresses, status, depth) VALUES (?, ?, ?, ?, ?, 256, 'allocated', 0)`,
  ).run(cidr, cidr, network, last, prefix);
}

// One sync request from `member` to `controller` reporting `addr`.
function report(member, controller, addr, { schema } = {}) {
  const query = new URLSearchParams({
    schema: schema ?? syncStatus(member.db).schema,
    epoch: syncStatus(member.db).epoch,
    dataset: syncStatus(member.db).dataset,
    since: '0',
    addr,
  });
  return syncRequest({
    address: '127.0.0.1',
    port: controller.port,
    fingerprint: controller.identity.fingerprint,
    path: `/api/sync/changes?${query}`,
    credential: readCredential(member.db),
  });
}

const stored = (c, a) =>
  JSON.parse(
    c.db.prepare('SELECT dns_addresses FROM sync_instances WHERE id = ?').get(rowOf(c, a).id)
      .dns_addresses || '[]',
  );

describe("a member's DNS addresses", () => {
  it('keeps those in a managed network or the one it calls from, in both families', async () => {
    const [c, a] = await estate('ctl-da', 'alpha-da');
    managed(c.db, '10.72.0.0/24', '10.72.0.0', '10.72.0.255', 24);
    managed(c.db, 'fd00:72::/64', 'fd00:72::', 'fd00:72::ffff:ffff:ffff:ffff', 64);
    invalidateSubnetCache();

    await report(a, c, '10.72.0.5,fd00:72::5,203.0.113.47,2001:db8::9,127.0.0.1');
    expect(stored(c, a)).toEqual(['10.72.0.5', 'fd00:72::5', '127.0.0.1']);
    const audit = c.db
      .prepare("SELECT details FROM audit_log WHERE action = 'instance_dns_addresses_changed'")
      .all()
      .map((row) => JSON.parse(row.details));
    expect(audit.at(-1)).toMatchObject({ refused: 2 });

    // A request refused on its schema changes nothing.
    const refused = await report(a, c, '10.72.0.9', { schema: 1 });
    expect(refused.status).toBe(409);
    expect(stored(c, a)).toEqual(['10.72.0.5', 'fd00:72::5', '127.0.0.1']);

    // A change within the minute waits for a request after it.
    await report(a, c, '10.72.0.6');
    expect(stored(c, a)).toEqual(['10.72.0.5', 'fd00:72::5', '127.0.0.1']);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      await report(a, c, '10.72.0.6');
    } finally {
      clock.mockRestore();
    }
    expect(stored(c, a)).toEqual(['10.72.0.6']);
    invalidateSubnetCache();
  });
});
