/**
 * DHCP defaults reach a scope only when it is created.
 *
 *   - A new scope copies the add-to-new-scopes defaults that have a value as
 *     its own rows; a later edit of the default leaves it alone.
 *   - A default not added to new scopes is not served, whatever it holds.
 *   - Divide copies a scope's rows as they are, and an IPv6 scope's rows keep
 *     family 6.
 *   - A new DHCPv4 scope starts with the Lease Time (51) default when it is
 *     marked Add to new scopes, else the default_lease_time setting.
 *   - Migration 091 turns the retired Use default rows into own values.
 *   - A scope is added only on an allocated network, and Configure renders
 *     DHCP every time; dns_servers is refused on an IPv4 scope.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import { setupTestDb, cleanupTestDb, enableIpv6 } from '../../helpers/test-db.js';
import { createMultiRouterApp } from '../../helpers/test-app.js';
import { databaseThrough } from '../../helpers/migrations.js';

vi.mock('../../../src/services/backend-apply.js', async (importOriginal) =>
  (await import('../../helpers/fake-backends.js')).stubBackendApply(await importOriginal()),
);

const { getSetting } = await import('../../../src/db/init.js');
const { default: subnetRouter } = await import('../../../src/routes/subnets.js');
const { default: dhcpRouter } = await import('../../../src/routes/dhcp.js');
const { default: request } = await import('supertest');

let tmpDir;
let app;
let db;

async function network(cidr, body) {
  const created = await request(app).post('/api/subnets').send({ cidr });
  expect(created.status).toBe(201);
  const configured = await request(app)
    .post(`/api/subnets/${created.body.id}/configure`)
    .send({ name: cidr, create_dhcp_scope: true, ...body });
  expect(configured.status, JSON.stringify(configured.body)).toBe(200);
  const scope = db.prepare('SELECT id FROM dhcp_scopes WHERE subnet_id = ?').get(created.body.id);
  return { subnetId: created.body.id, scopeId: scope?.id };
}

const rows = (scopeId) =>
  db
    .prepare(
      'SELECT option_code, value, address_family FROM dhcp_scope_options WHERE scope_id = ? ORDER BY option_code',
    )
    .all(scopeId);

async function served(scopeId) {
  const scope = (await request(app).get('/api/dhcp/scopes')).body.find((s) => s.id === scopeId);
  return Object.fromEntries(scope.effective.options.map((o) => [o.option_code, o]));
}

const setDefaults = (family, options, enabledDefaults) =>
  request(app).put('/api/dhcp/options/defaults').send({ family, options, enabledDefaults });

beforeAll(async () => {
  const setup = await setupTestDb();
  tmpDir = setup.tmpDir;
  db = setup.db;
  enableIpv6(db);
  app = createMultiRouterApp([
    { prefix: '/api/subnets', router: subnetRouter },
    { prefix: '/api/dhcp', router: dhcpRouter },
  ]);
});

afterAll(() => cleanupTestDb(tmpDir));

describe.each([
  {
    family: 4,
    cidr: '10.62.1.0/24',
    body: { gateway_address: '10.62.1.1', domain_name: 'v4.test' },
    code: 42,
    value: '10.62.0.123',
    edited: '10.62.0.124',
    other: 66,
    otherValue: 'tftp.test',
  },
  {
    family: 6,
    cidr: 'fd62:a::/64',
    body: { gateway_policy: 'first', dhcp_v6_mode: 'stateful', domain_name: 'v6.test' },
    code: 56,
    value: 'fd62::123',
    edited: 'fd62::124',
    other: 32,
    otherValue: '7200',
  },
])(
  'IPv$family: defaults are copied at creation',
  ({ family, cidr, body, code, value, edited, other, otherValue }) => {
    let scopeId;

    it("copies the add-to-new-scopes defaults with a value as the scope's own rows", async () => {
      const saved = await setDefaults(
        family,
        [
          { code, value },
          { code: other, value: otherValue },
        ],
        [code],
      );
      expect(saved.status).toBe(200);
      ({ scopeId } = await network(cidr, body));
      expect(rows(scopeId)).toContainEqual({ option_code: code, value, address_family: family });
      // Not added to new scopes, so not served, though the default has a value.
      expect(rows(scopeId).map((r) => r.option_code)).not.toContain(other);
      const options = await served(scopeId);
      expect(options[code]).toEqual({ option_code: code, value, source: 'scope' });
      expect(options[other]).toBeUndefined();
    });

    it('is left alone by a later edit of the default', async () => {
      await setDefaults(
        family,
        [
          { code, value: edited },
          { code: other, value: otherValue },
        ],
        [code],
      );
      expect((await served(scopeId))[code].value).toBe(value);
      expect(rows(scopeId).every((r) => r.value != null)).toBe(true);
    });

    it('takes an own value through PUT /scopes and ignores a use_default flag', async () => {
      const ownValue = family === 4 ? '10.62.9.9' : 'fd62::9';
      const ownRes = await request(app)
        .put(`/api/dhcp/scopes/${scopeId}`)
        .send({ options: [{ code, value: ownValue }] });
      expect(ownRes.status).toBe(200);
      expect((await served(scopeId))[code]).toEqual({
        option_code: code,
        value: ownValue,
        source: 'scope',
      });
      // The retired flag writes nothing: no value, no row.
      const flagged = await request(app)
        .put(`/api/dhcp/scopes/${scopeId}`)
        .send({ options: [{ code: other, use_default: true }] });
      expect(flagged.status).toBe(200);
      expect(rows(scopeId).map((r) => r.option_code)).not.toContain(other);
      expect(rows(scopeId).every((r) => r.value != null)).toBe(true);
    });
  },
);

describe('a scope has no gateway of its own', () => {
  it.each([
    [4, '10.63.0.0/24', '10.63.0.9', '10.63.0.254'],
    [6, 'fd63::/64', 'fd63::9', null],
  ])(
    'refuses one for IPv%i and keeps serving what it served',
    async (family, cidr, gateway, router) => {
      const { subnetId, scopeId } = await network(cidr, {
        gateway_policy: family === 4 ? 'last' : 'none',
      });
      const before = await served(scopeId);

      const put = await request(app).put(`/api/dhcp/scopes/${scopeId}`).send({ gateway });
      expect(put.status).toBe(400);
      expect(put.body.error).toContain('no gateway of its own');

      const range = db.prepare('SELECT range_id FROM dhcp_scopes WHERE id = ?').get(scopeId);
      const post = await request(app)
        .post('/api/dhcp/scopes')
        .send({ range_id: range.range_id, subnet_id: subnetId, gateway });
      expect(post.status).toBe(400);
      expect(post.body.error).toContain('no gateway of its own');

      // Saving an edit without one still works, and the router is untouched.
      const edit = await request(app)
        .put(`/api/dhcp/scopes/${scopeId}`)
        .send({ description: 'edited', gateway: null });
      expect(edit.status).toBe(200);
      expect(edit.body).not.toHaveProperty('gateway');
      const after = await served(scopeId);
      expect(after).toEqual(before);
      expect(after[3]?.value ?? null).toBe(router);
    },
  );
});

describe('divide copies rows as they are', () => {
  it.each([
    [4, '10.62.8.0/23', { gateway_address: '10.62.8.1', domain_name: 'd4.test' }, 24, 42],
    [6, 'fd62:b::/64', { gateway_policy: 'first', dhcp_v6_mode: 'stateful' }, 65, 56],
  ])('IPv%i: the children carry the same values', async (family, cidr, body, prefix, code) => {
    const { subnetId, scopeId } = await network(cidr, body);
    const value = rows(scopeId).find((r) => r.option_code === code)?.value;
    expect(value).toBeTruthy();
    const res = await request(app)
      .post(`/api/subnets/${subnetId}/divide`)
      .send({ new_prefix: prefix, force: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const children = db
      .prepare(
        `SELECT s.id FROM dhcp_scopes s JOIN subnets sub ON sub.id = s.subnet_id
         WHERE sub.parent_id = ?`,
      )
      .all(subnetId);
    expect(children.length).toBeGreaterThan(0);
    for (const child of children) {
      expect(rows(child.id)).toContainEqual({ option_code: code, value, address_family: family });
      expect(rows(child.id).every((r) => r.address_family === family)).toBe(true);
    }
  });
});

describe('migration 091: Use default rows become own values', () => {
  it('copies the default into each linked row and drops a link to an empty default', () => {
    const { db: m, tmpDir: dir, migrate } = databaseThrough(90);
    const subnetId = m
      .prepare(
        `INSERT INTO subnets (cidr, name, network_address, broadcast_address, prefix_length,
          total_addresses, status, depth, address_family)
         VALUES ('10.91.0.0/24', 'm', '10.91.0.0', '10.91.0.255', 24, 256, 'allocated', 0, 4)`,
      )
      .run().lastInsertRowid;
    const rangeType = m.prepare("SELECT id FROM range_types WHERE name = 'DHCP Scope'").get().id;
    const rangeId = m
      .prepare(
        "INSERT INTO ranges (subnet_id, range_type_id, start_ip, end_ip) VALUES (?, ?, '10.91.0.10', '10.91.0.20')",
      )
      .run(subnetId, rangeType).lastInsertRowid;
    const scopeId = m
      .prepare(
        "INSERT INTO dhcp_scopes (range_id, subnet_id, lease_time, address_family) VALUES (?, ?, '1h', 4)",
      )
      .run(rangeId, subnetId).lastInsertRowid;
    m.prepare(
      `INSERT OR REPLACE INTO dhcp_option_defaults (option_code, value, enabled_by_default, address_family)
       VALUES (6, '10.91.0.2', 1, 4), (42, NULL, 1, 4)`,
    ).run();
    m.prepare(
      `INSERT INTO dhcp_scope_options (scope_id, option_code, value, address_family)
       VALUES (?, 6, NULL, 4), (?, 42, NULL, 4), (?, 15, 'own.test', 4)`,
    ).run(scopeId, scopeId, scopeId);
    migrate(91);
    expect(
      m
        .prepare(
          'SELECT option_code, value FROM dhcp_scope_options WHERE scope_id = ? ORDER BY option_code',
        )
        .all(scopeId),
    ).toEqual([
      { option_code: 6, value: '10.91.0.2' },
      { option_code: 15, value: 'own.test' },
    ]);
    m.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the lease time a new scope starts with', () => {
  const leaseTime = (scopeId) =>
    db.prepare('SELECT lease_time FROM dhcp_scopes WHERE id = ?').get(scopeId).lease_time;

  it('is the Lease Time (51) default when marked Add to new scopes, never linked', async () => {
    await setDefaults(4, [{ code: 51, value: '3600' }], [1, 3, 15, 51]);
    const { scopeId } = await network('10.71.1.0/24', { gateway_address: '10.71.1.1' });
    expect(leaseTime(scopeId)).toBe('3600');
    expect(rows(scopeId).map((row) => row.option_code)).not.toContain(51);
    const scope = (await request(app).get('/api/dhcp/scopes')).body.find((s) => s.id === scopeId);
    expect(scope.effective.lease_time).toBe('3600');
  });

  it('keeps 51 added to new scopes, and falls back to the setting when 51 holds no value', async () => {
    await setDefaults(4, [{ code: 51, value: '3600' }], [1, 3, 15]);
    const defaults = (await request(app).get('/api/dhcp/options?family=4')).body;
    expect(defaults.enabledDefaults).toContain(51);
    expect(defaults.leaseTime).toBe('3600');

    await setDefaults(4, [], [1, 3, 15]);
    const { scopeId } = await network('10.71.2.0/24', { gateway_address: '10.71.2.1' });
    expect(leaseTime(scopeId)).toBe(getSetting('default_lease_time'));
    expect(leaseTime(scopeId)).not.toBe('3600');
  });

  it('starts a DHCPv6 scope from the Address lifetime default, saved with the DHCPv6 defaults', async () => {
    const put = (family, extra) =>
      request(app)
        .put('/api/dhcp/options/defaults')
        .send({ family, options: [], enabledDefaults: [24], ...extra });
    const res = await put(6, { leaseTime: '2h' });
    expect(res.status).toBe(200);
    expect(res.body.leaseTime).toBe('2h');
    expect((await request(app).get('/api/dhcp/options?family=6')).body.leaseTime).toBe('2h');
    const { scopeId } = await network('fd71:2::/64', {
      gateway_policy: 'first',
      dhcp_v6_mode: 'stateful',
    });
    expect(leaseTime(scopeId)).toBe('2h');

    // A save without one leaves it; a bad one, or one on DHCPv4, is refused.
    expect((await put(6, {})).body.leaseTime).toBe('2h');
    expect((await put(6, { leaseTime: '-5' })).status).toBe(400);
    expect((await put(4, { leaseTime: '3600' })).status).toBe(400);
    expect(getSetting('default_lease_time')).toBe('2h');
  });

  it('ignores the 51 default for a DHCPv6 scope, whose 51 is another option', async () => {
    await setDefaults(4, [{ code: 51, value: '3600' }], [1, 3, 15, 51]);
    const { scopeId } = await network('fd71:1::/64', {
      gateway_policy: 'first',
      dhcp_v6_mode: 'stateful',
    });
    expect(leaseTime(scopeId)).toBe(getSetting('default_lease_time'));
  });
});

describe('DHCPv4 list options', () => {
  it('takes a comma in the options whose value is a list, and nowhere else in text', async () => {
    const { scopeId } = await network('10.72.1.0/24', { gateway_address: '10.72.1.1' });
    const put = (code, value) =>
      request(app)
        .put(`/api/dhcp/scopes/${scopeId}`)
        .send({ options: [{ code, value }] });
    for (const [code, value] of [
      [121, '10.9.0.0/16,10.72.1.1'],
      [33, '10.8.0.0,10.72.1.1'],
      [21, '10.0.0.0,255.0.0.0'],
      [25, '68,296,576'],
    ]) {
      const res = await put(code, value);
      expect(res.status, `${code}: ${JSON.stringify(res.body)}`).toBe(200);
      expect((await served(scopeId))[code].value).toBe(value);
    }
    expect((await put(15, 'a.test,b.test')).status).toBe(400);
  });
});

describe('a scope only on an allocated network (DHCP-SCOPE-UNALLOCATED-01)', () => {
  it.each([
    ['10.64.0.0/24', '10.64.0.100', '10.64.0.150'],
    ['fd64::/64', 'fd64::100', 'fd64::150'],
  ])('refuses one on unallocated %s, which would never be served', async (cidr, start, end) => {
    const created = await request(app).post('/api/subnets').send({ cidr });
    expect(created.status).toBe(201);
    const type = db.prepare("SELECT id FROM range_types WHERE name = 'DHCP Scope'").get();
    const range = db
      .prepare(
        'INSERT INTO ranges (subnet_id, range_type_id, start_ip, end_ip) VALUES (?, ?, ?, ?)',
      )
      .run(created.body.id, type.id, start, end);
    const res = await request(app)
      .post('/api/dhcp/scopes')
      .send({ range_id: Number(range.lastInsertRowid), subnet_id: created.body.id });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('subnet_not_allocated');
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM dhcp_scopes WHERE subnet_id = ?').get(created.body.id)
        .n,
    ).toBe(0);
  });

  it.each([['10.64.1.0/24'], ['fd64:1::/64']])(
    'renders DHCP on every Configure of %s, a scope made with it or not',
    async (cidr) => {
      const { applyDhcp } = await import('../../../src/services/backend-apply.js');
      const created = await request(app).post('/api/subnets').send({ cidr });
      applyDhcp.mockClear();
      const res = await request(app)
        .post(`/api/subnets/${created.body.id}/configure`)
        .send({ name: cidr, create_dhcp_scope: false, gateway_policy: 'none' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      await vi.waitFor(() => expect(applyDhcp).toHaveBeenCalled());
    },
  );
});

describe('the dns_servers column is DHCPv6 only (DHCP-SCOPE-V4-DNS-COLUMN-01)', () => {
  it('refuses it on an IPv4 scope, create and edit, and serves option 6 from options', async () => {
    const { subnetId, scopeId } = await network('10.65.0.0/24', { gateway_policy: 'none' });
    const put = await request(app)
      .put(`/api/dhcp/scopes/${scopeId}`)
      .send({ dns_servers: '["10.65.0.53"]' });
    expect(put.status).toBe(400);
    expect(put.body.error).toContain('option 6');
    expect(
      db.prepare('SELECT dns_servers FROM dhcp_scopes WHERE id = ?').get(scopeId).dns_servers,
    ).toBeNull();

    const type = db.prepare("SELECT id FROM range_types WHERE name = 'DHCP Scope'").get();
    const second = db
      .prepare(
        'INSERT INTO ranges (subnet_id, range_type_id, start_ip, end_ip) VALUES (?, ?, ?, ?)',
      )
      .run(subnetId, type.id, '10.65.0.200', '10.65.0.210');
    const post = await request(app)
      .post('/api/dhcp/scopes')
      .send({
        range_id: Number(second.lastInsertRowid),
        subnet_id: subnetId,
        dns_servers: '["10.65.0.53"]',
      });
    expect(post.status).toBe(400);
    expect(post.body.error).toContain('option 6');

    // Clearing it is still taken, and option 6 is set the way that is served.
    const cleared = await request(app)
      .put(`/api/dhcp/scopes/${scopeId}`)
      .send({ dns_servers: null, options: [{ code: 6, value: '10.65.0.53' }] });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect((await served(scopeId))[6]?.value).toBe('10.65.0.53');
  });

  it('takes it on an IPv6 scope and serves it as option 23', async () => {
    const { scopeId } = await network('fd65::/64', {
      gateway_policy: 'first',
      dhcp_v6_mode: 'stateful',
    });
    const put = await request(app)
      .put(`/api/dhcp/scopes/${scopeId}`)
      .send({ dns_servers: '["fd65::53"]' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await served(scopeId))[23]?.value).toBe('fd65::53');
  });
});
