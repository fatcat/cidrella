import { Router } from 'express';
import { getDb } from '../db/init.js';
import { recordAudit, sample } from '../services/audit.js';
import { requirePerm } from '../auth/require-perm.js';
import {
  networkContains,
  parseNetwork,
  addressToBig,
  addressInRange,
  bigToAddress,
  isValidAddress,
  getServerIpForSubnet,
  isValidMac,
  isClientMac,
  isValidDomain,
  validateDisplayString,
  DHCP_V6_MODES,
  dhcpV6ModeError,
} from '../utils/ip.js';
import { sortKey, canonicalizeIp, addressFamily } from '../utils/address.js';
import { isLeaseActive } from '../utils/lease-sql.js';
import { syncLeasesNow } from '../services/dhcp-lease-sync.js';
import {
  optionAllowsComma,
  DHCP_OPTION_GROUPS,
  optionCatalogFor,
  builtInCodeReason,
  isOptionCodeAllowed,
} from '../utils/dhcp-options.js';
import { validateConfigSafeValue } from '../utils/config-value-validation.js';
import { normalizeDuid } from '../utils/duid.js';
import { refuseIpv6Unless } from '../utils/ipv6-support.js';
import { enrichIpViewRows } from '../models/ip-view.js';
import {
  createScope,
  updateScope,
  deleteScope,
  gatewayInPoolConflict,
  gatewayInPoolError,
  dynamicPoolConflict,
  getScopePools,
  getScopeWithDetails,
  resolveEffectiveScopeOptions,
} from '../models/dhcp-scope.js';
import {
  createReservation,
  updateReservation,
  deleteReservation,
} from '../models/dhcp-reservation.js';
import {
  createCustomOption,
  deleteCustomOption,
  replaceDefaultOptions,
  getDefaultOptions,
  SHIPPED_DEFAULT_OPTIONS,
  defaultLeaseTime,
  saveDefaultAddressLifetime,
} from '../models/dhcp-option.js';
import { bulkChangeScopeOptions } from '../models/dhcp-bulk-options.js';
import { scopeMatches } from '../models/workspace-view.js';
import { UNGROUPED } from '../utils/validation.js';
import { isValidLeaseTime, leaseSeconds } from '../utils/lease-time.js';
import { DEFAULTS } from '../config/defaults.js';

const router = Router();

// A scope has no router of its own. An API caller that still sends one is told
// so: storing nothing and answering 200 would say it took effect. DHCPv4 clients
// get the network's gateway; DHCPv6 clients learn routers from RA.
const SCOPE_GATEWAY_REFUSED =
  "A scope has no gateway of its own: DHCPv4 hands out the network's gateway, set it on the network; DHCPv6 routers come from RA";

// What a scope edit can change, for its audit row.
const SCOPE_AUDIT_FIELDS = [
  'lease_time',
  'dns_servers',
  'domain_name',
  'ntp_servers',
  'domain_search',
  'enabled',
  'description',
  'start_ip',
  'end_ip',
  'options',
  'v6_mode',
];
// A DHCPv6 DUID as dnsmasq prints it: colon-separated hex bytes, at least
// the two-byte type prefix, at most the 130 bytes RFC 8415 allows.

// The DHCPv6 mode for a scope on `subnet`, or an error message. IPv4 scopes
// carry no mode; slaac and stateless need a /64 because SLAAC does, and no
// DHCPv6 scope fits a prefix shorter than /64 (dnsmasq refuses it).
function resolveV6Mode(subnet, requested, current = null) {
  if (subnet.address_family !== 6) {
    if (requested !== undefined && requested !== null) {
      return { error: 'v6_mode applies to IPv6 networks only' };
    }
    return { mode: null };
  }
  const mode = requested === undefined ? current : requested;
  if (!DHCP_V6_MODES.includes(mode)) {
    return { error: `v6_mode must be one of: ${DHCP_V6_MODES.join(', ')}` };
  }
  const error = dhcpV6ModeError(subnet.prefix_length, mode);
  return error ? { error } : { mode };
}

// v0.4.15: validate each scope option value before it reaches the scope-
// options table. The config writer (backends/dnsmasq/dhcp.js) already drops bad rows
// so a malformed row is non-exploitable, but catching it at write-time
// surfaces a clear error and keeps the DB clean.
// The family an option request is about. Only 4 and 6 exist; anything else
// (including nothing) is IPv4 so pre-IPv6 callers keep working.
function familyParam(value) {
  if (value === undefined || value === null || value === '') return 4;
  const n = Number(value);
  return n === 4 || n === 6 ? n : null;
}

function optionCodeError(code, family) {
  const catalog = optionCatalogFor(family);
  if (!Number.isInteger(code) || code < 1 || code > catalog.maxCode)
    return `code must be an integer 1-${catalog.maxCode}`;
  if (!isOptionCodeAllowed(code, family))
    return `${builtInCodeReason(code, family)} and cannot be set`;
  return null;
}

// No value: the scope leaves the option out, nothing to check.
const isBlankOption = (opt) => opt.value == null || opt.value === '';

function validateScopeOption(opt, family = 4) {
  if (!opt || typeof opt !== 'object') return 'option must be an object';
  const code = Number(opt.code);
  const codeErr = optionCodeError(code, family);
  if (codeErr) return codeErr;
  const value = opt.value;
  if (value == null || value === '') return null; // caller skips empty values
  if (typeof value !== 'string') return 'value must be a string';
  const optDef = optionCatalogFor(family).byCode[code];
  const type = optDef?.type || 'text';
  if (family === 4 && code === 51 && !isValidLeaseTime(value))
    return 'lease time must look like 3600, 1h, 30m, or 1d';
  return validateConfigSafeValue(value, { allowComma: optionAllowsComma(optDef, type) });
}

function validateDefaultOption(opt, family = 4) {
  if (!opt || typeof opt !== 'object') return 'option must be an object';
  const codeErr = optionCodeError(opt.code, family);
  if (codeErr) return codeErr;
  if (opt.value == null || opt.value === '') return null;
  return validateScopeOption(opt, family);
}

// The option list and enabled codes the defaults editor sends, shared by
// saving defaults and by Bulk Change. Returns an error message or null.
function defaultsBodyError(options, enabledDefaults, family) {
  const { maxCode } = optionCatalogFor(family);
  if (!Array.isArray(options)) return 'options must be an array of { code, value }';
  if (options.length > 254) return 'options may contain at most 254 entries';
  for (const opt of options) {
    const err = validateDefaultOption(opt, family);
    if (err) return `Default option ${opt?.code ?? '?'}: ${err}`;
  }
  if (enabledDefaults !== undefined) {
    if (!Array.isArray(enabledDefaults)) return 'enabledDefaults must be an array';
    if (enabledDefaults.length > 254) return 'enabledDefaults may contain at most 254 entries';
    for (const code of enabledDefaults) {
      if (!isOptionCodeAllowed(code, family)) {
        return `enabledDefaults must contain integer option codes 1-${maxCode}`;
      }
    }
  }
  return null;
}

// Helper: parse and validate a JSON IP array field for a scope of `family`.
// Returns { servers, json } on success, the addresses canonical and json the
// field to store, or { error } on failure. An address of the other family is
// refused rather than stored: the config writer can only drop it, so the
// option would read as set and never be served.
// The dns_servers column is the DHCPv6 DNS servers option (23) only: an
// IPv4 scope serves option 6 from its option rows, so a value there would be
// stored and never served (DHCP-SCOPE-V4-DNS-COLUMN-01). Clearing it is fine.
function v4DnsColumnRefusal(family, value) {
  if (family !== 4 || value === undefined || value === null || value === '') return null;
  return 'dns_servers applies to IPv6 scopes only. Set DNS servers on an IPv4 scope as option 6 in options.';
}

function parseIpList(jsonStr, fieldName, family) {
  let servers;
  try {
    servers = JSON.parse(jsonStr);
  } catch {
    return { error: `${fieldName} must be a valid JSON array` };
  }
  if (!Array.isArray(servers) || !servers.every(isValidAddress)) {
    return { error: `${fieldName} must be a JSON array of valid IPs` };
  }
  if (servers.some((ip) => addressFamily(ip) !== family)) {
    return { error: `${fieldName} must list IPv${family} addresses on an IPv${family} scope` };
  }
  const canonical = servers.map((ip) => canonicalizeIp(ip));
  return { servers: canonical, json: JSON.stringify(canonical) };
}

// The family a scope on this network serves.
function scopeFamily(subnet) {
  return Number(subnet.address_family) === 6 ? 6 : 4;
}

// ─── Scopes ──────────────────────────────────────────────

// GET /api/dhcp/scopes
router.get('/scopes', requirePerm('dhcp:read'), (req, res) => {
  const db = getDb();
  let scopes = db
    .prepare(
      `
    SELECT s.*, r.start_ip, r.end_ip,
      sub.cidr as subnet_cidr, sub.name as subnet_name, sub.gateway_address as subnet_gateway,
      sub.domain_name as subnet_domain_name, sub.folder_id
    FROM dhcp_scopes s
    JOIN ranges r ON s.range_id = r.id
    JOIN subnets sub ON s.subnet_id = sub.id
    ORDER BY sub.network_address
  `,
    )
    .all();

  // Attach options and server IP to each scope
  const optStmt = db.prepare(
    'SELECT option_code, value FROM dhcp_scope_options WHERE scope_id = ?',
  );
  for (const scope of scopes) {
    scope.pools = getScopePools(db, scope.id);
    if (scope.pools.length) {
      scope.start_ip = scope.pools[0].start_ip;
      scope.end_ip = scope.pools[0].end_ip;
    }
    scope.options = optStmt.all(scope.id);
    scope.effective = resolveEffectiveScopeOptions(db, scope);
    if (scope.subnet_cidr) {
      scope.server_ip = getServerIpForSubnet(scope.subnet_cidr);
    }
  }

  const parseId = (value) => {
    if (value === undefined) return undefined;
    return /^\d+$/.test(String(value)) && Number(value) > 0 ? Number(value) : NaN;
  };
  // folder_id=ungrouped is the networks in no folder, which is folder null.
  const folderId = req.query.folder_id === UNGROUPED ? null : parseId(req.query.folder_id);
  const subnetId = parseId(req.query.subnet_id);
  if (Number.isNaN(folderId) || Number.isNaN(subnetId)) {
    return res.status(400).json({ error: 'folder_id and subnet_id must be positive integers' });
  }
  let enabled;
  if (req.query.enabled !== undefined) {
    if (req.query.enabled === 'true' || req.query.enabled === '1') enabled = true;
    else if (req.query.enabled === 'false' || req.query.enabled === '0') enabled = false;
    else return res.status(400).json({ error: 'enabled must be true or false' });
  }
  for (const [name, value] of [
    ['q', req.query.q],
    ['table_q', req.query.table_q],
  ]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 256)) {
      return res.status(400).json({ error: `${name} must be at most 256 characters` });
    }
  }
  if (folderId && !db.prepare('SELECT id FROM folders WHERE id = ?').get(folderId)) {
    return res.status(404).json({ error: 'Folder not found' });
  }
  if (subnetId !== undefined && !db.prepare('SELECT id FROM subnets WHERE id = ?').get(subnetId)) {
    return res.status(404).json({ error: 'Subnet not found' });
  }
  if (folderId !== undefined) scopes = scopes.filter((scope) => scope.folder_id === folderId);
  if (subnetId !== undefined) scopes = scopes.filter((scope) => scope.subnet_id === subnetId);
  if (enabled !== undefined) scopes = scopes.filter((scope) => Boolean(scope.enabled) === enabled);

  const memberRows = [
    ...db
      .prepare('SELECT subnet_id, ip_address, hostname, mac_address FROM dhcp_reservations')
      .all(),
    ...db.prepare('SELECT subnet_id, ip_address, hostname, mac_address FROM dhcp_leases').all(),
  ];
  for (const row of memberRows) {
    row.scope_id = !isValidAddress(row.ip_address)
      ? null
      : (scopes.find(
          (scope) =>
            scope.subnet_id === row.subnet_id &&
            scope.pools.some((pool) => addressInRange(row.ip_address, pool.start_ip, pool.end_ip)),
        )?.id ?? null);
  }
  if (req.query.q) scopes = scopes.filter((scope) => scopeMatches(scope, req.query.q, memberRows));
  if (req.query.table_q) {
    scopes = scopes.filter((scope) => scopeMatches(scope, req.query.table_q, memberRows));
  }

  res.json(scopes);
});

// POST /api/dhcp/scopes
router.post('/scopes', requirePerm('dhcp:write'), (req, res) => {
  const body = req.body || {};
  const {
    range_id,
    subnet_id,
    lease_time,
    dns_servers,
    domain_name,
    gateway,
    ntp_servers,
    domain_search,
    description,
    v6_mode,
  } = body;
  const db = getDb();

  if (!range_id || !subnet_id) {
    return res.status(400).json({ error: 'range_id and subnet_id are required' });
  }
  if (gateway) return res.status(400).json({ error: SCOPE_GATEWAY_REFUSED });

  // v0.4.15 type guards + injection guards. domain_name / domain_search land
  // in dnsmasq config as dhcp-option=15 / 119 so newlines would inject
  // directives; route them through the shared sanitizer.
  if (domain_name !== undefined && domain_name !== null && domain_name !== '') {
    if (!isValidDomain(domain_name)) return res.status(400).json({ error: 'Invalid domain_name' });
    if (validateConfigSafeValue(domain_name) != null) {
      return res.status(400).json({ error: 'domain_name contains disallowed characters' });
    }
  }
  if (domain_search !== undefined && domain_search !== null && domain_search !== '') {
    if (typeof domain_search !== 'string')
      return res.status(400).json({ error: 'domain_search must be a string' });
    if (validateConfigSafeValue(domain_search, { allowComma: true }) != null) {
      return res.status(400).json({ error: 'domain_search contains disallowed characters' });
    }
  }
  if (description !== undefined) {
    const derr = validateDisplayString(description, { maxLength: 1024 });
    if (derr) return res.status(400).json({ error: `description ${derr}` });
  }
  if (lease_time !== undefined && lease_time !== null && typeof lease_time !== 'string') {
    return res.status(400).json({ error: 'lease_time must be a string' });
  }

  // Validate range exists and is a DHCP Scope type
  const range = db
    .prepare(
      `
    SELECT r.*, rt.name as range_type_name FROM ranges r
    JOIN range_types rt ON r.range_type_id = rt.id
    WHERE r.id = ?
  `,
    )
    .get(range_id);
  if (!range) return res.status(404).json({ error: 'Range not found' });
  if (range.range_type_name !== 'DHCP Scope') {
    return res.status(400).json({ error: 'Range must be of type DHCP Scope' });
  }
  if (range.subnet_id !== Number(subnet_id)) {
    return res.status(400).json({ error: 'Range does not belong to the selected subnet' });
  }

  // Validate subnet
  const subnet = db.prepare('SELECT * FROM subnets WHERE id = ?').get(subnet_id);
  if (!subnet) return res.status(404).json({ error: 'Subnet not found' });
  if (subnet.address_family === 6 && refuseIpv6Unless(res)) return;
  // Only an allocated network's scopes are served (loadDhcpScopes), so a scope
  // on any other would be stored and never reach the DHCP server
  // (DHCP-SCOPE-UNALLOCATED-01).
  if (subnet.status !== 'allocated') {
    return res.status(400).json({
      error: 'The network is not allocated. Configure it before adding a DHCP scope.',
      code: 'subnet_not_allocated',
    });
  }

  const v6 = resolveV6Mode(subnet, v6_mode, subnet.address_family === 6 ? null : undefined);
  if (v6.error) return res.status(400).json({ error: v6.error });
  const family = scopeFamily(subnet);

  // Only a pool that hands out addresses can conflict with them. Under slaac
  // and stateless the range is a display projection of the prefix.
  if (v6.mode === null || v6.mode === 'stateful') {
    const poolConflict = dynamicPoolConflict(db, subnet, range.start_ip, range.end_ip);
    if (poolConflict) {
      return res.status(409).json({
        error: poolConflict.error,
        conflict_type: poolConflict.type,
        ip_address: poolConflict.ip_address,
      });
    }
  }

  // Check no existing scope for this range
  const existing = db.prepare('SELECT id FROM dhcp_scopes WHERE range_id = ?').get(range_id);
  if (existing) return res.status(409).json({ error: 'A scope already exists for this range' });

  // Validate lease time format
  if (lease_time && !isValidLeaseTime(lease_time)) {
    return res.status(400).json({ error: 'Invalid lease time format (e.g., 24h, 3600, 1d)' });
  }

  // Validate DNS servers
  const v4DnsErr = v4DnsColumnRefusal(family, dns_servers);
  if (v4DnsErr) return res.status(400).json({ error: v4DnsErr });
  let dnsServers = dns_servers;
  if (dns_servers) {
    const { error: dnsErr, json } = parseIpList(dns_servers, 'dns_servers', family);
    if (dnsErr) return res.status(400).json({ error: dnsErr });
    dnsServers = json;
  }

  // Validate NTP servers
  let ntpServers = ntp_servers;
  if (ntp_servers) {
    const { error: ntpErr, json } = parseIpList(ntp_servers, 'ntp_servers', family);
    if (ntpErr) return res.status(400).json({ error: ntpErr });
    ntpServers = json;
  }

  const { options } = body;

  // Validate every scope option up front so a single bad entry doesn't leave
  // a half-populated scope behind.
  if (Array.isArray(options)) {
    for (const opt of options) {
      if (opt == null || isBlankOption(opt)) continue;
      const err = validateScopeOption(opt, subnet.address_family);
      if (err) return res.status(400).json({ error: `Scope option ${opt?.code ?? '?'}: ${err}` });
    }
  } else if (options !== undefined) {
    return res.status(400).json({ error: 'options must be an array' });
  }

  const scope = createScope(
    db,
    {
      range_id,
      subnet_id,
      lease_time,
      dns_servers: dnsServers,
      domain_name,
      ntp_servers: ntpServers,
      domain_search,
      description,
      options,
      address_family: subnet.address_family,
      v6_mode: v6.mode,
    },
    { subnet, defaultLeaseTime: defaultLeaseTime(db, subnet.address_family) },
  );

  recordAudit({
    action: 'dhcp_scope_created',
    entityType: 'dhcp_scope',
    entityId: scope.id,
    details: {
      subnet: subnet.cidr,
      range_id,
    },
  });
  req.afterCommit('regenerate_dhcp');
  res.status(201).json(scope);
});

// PUT /api/dhcp/scopes/:id
router.put('/scopes/:id', requirePerm('dhcp:write'), (req, res) => {
  const body = req.body || {};
  const {
    lease_time,
    dns_servers,
    domain_name,
    gateway,
    ntp_servers,
    domain_search,
    enabled,
    description,
    start_ip,
    end_ip,
    v6_mode,
  } = body;
  const db = getDb();

  const scope = db.prepare('SELECT * FROM dhcp_scopes WHERE id = ?').get(req.params.id);
  if (!scope) return res.status(404).json({ error: 'Scope not found' });

  // v0.4.15 type + injection guards, symmetric to POST.
  if (domain_name !== undefined && domain_name !== null && domain_name !== '') {
    if (!isValidDomain(domain_name)) return res.status(400).json({ error: 'Invalid domain_name' });
    if (validateConfigSafeValue(domain_name) != null) {
      return res.status(400).json({ error: 'domain_name contains disallowed characters' });
    }
  }
  if (domain_search !== undefined && domain_search !== null && domain_search !== '') {
    if (typeof domain_search !== 'string')
      return res.status(400).json({ error: 'domain_search must be a string' });
    if (validateConfigSafeValue(domain_search, { allowComma: true }) != null) {
      return res.status(400).json({ error: 'domain_search contains disallowed characters' });
    }
  }
  if (description !== undefined) {
    const derr = validateDisplayString(description, { maxLength: 1024 });
    if (derr) return res.status(400).json({ error: `description ${derr}` });
  }
  if (lease_time !== undefined && lease_time !== null && typeof lease_time !== 'string') {
    return res.status(400).json({ error: 'lease_time must be a string' });
  }

  if (lease_time && !isValidLeaseTime(lease_time)) {
    return res.status(400).json({ error: 'Invalid lease time format' });
  }

  const range = db.prepare('SELECT * FROM ranges WHERE id = ?').get(scope.range_id);
  const scopeSubnet = db.prepare('SELECT * FROM subnets WHERE id = ?').get(scope.subnet_id);
  const family = scopeFamily(scopeSubnet);
  // With IPv6 off an existing v6 scope can still be described, enabled or
  // disabled; everything else on it is IPv6 configuration.
  if (
    family === 6 &&
    Object.keys(body).some((key) => !['description', 'enabled'].includes(key)) &&
    refuseIpv6Unless(res)
  ) {
    return;
  }

  const v4DnsErr = v4DnsColumnRefusal(family, dns_servers);
  if (v4DnsErr) return res.status(400).json({ error: v4DnsErr });
  let dnsServers = dns_servers;
  if (dns_servers !== undefined && dns_servers !== null) {
    const { error: dnsErr, json } = parseIpList(dns_servers, 'dns_servers', family);
    if (dnsErr) return res.status(400).json({ error: dnsErr });
    dnsServers = json;
  }
  const v6 = resolveV6Mode(scopeSubnet, v6_mode, scope.v6_mode);
  if (v6.error) return res.status(400).json({ error: v6.error });

  if (gateway) return res.status(400).json({ error: SCOPE_GATEWAY_REFUSED });

  let ntpServers = ntp_servers;
  if (ntp_servers !== undefined && ntp_servers !== null) {
    const { error: ntpErr, json } = parseIpList(ntp_servers, 'ntp_servers', family);
    if (ntpErr) return res.status(400).json({ error: ntpErr });
    ntpServers = json;
  }

  // Validate start_ip / end_ip if provided, and store them canonical: the
  // pool bounds are compared as strings against the range and address rows.
  if (start_ip !== undefined && !isValidAddress(start_ip)) {
    return res.status(400).json({ error: 'Invalid start IP address' });
  }
  if (end_ip !== undefined && !isValidAddress(end_ip)) {
    return res.status(400).json({ error: 'Invalid end IP address' });
  }
  const startIp = start_ip === undefined ? undefined : canonicalizeIp(start_ip);
  const endIp = end_ip === undefined ? undefined : canonicalizeIp(end_ip);
  const newStart = startIp || range.start_ip;
  const newEnd = endIp || range.end_ip;
  if (start_ip !== undefined || end_ip !== undefined) {
    if (
      !networkContains(scopeSubnet.cidr, newStart) ||
      !networkContains(scopeSubnet.cidr, newEnd)
    ) {
      return res.status(400).json({ error: 'IP addresses must be within the subnet' });
    }
    if (addressToBig(newStart).value > addressToBig(newEnd).value) {
      return res.status(400).json({ error: 'Start IP must be before or equal to end IP' });
    }
    // Block a resize that would place the subnet's gateway inside the pool.
    // Shared with the range routes and /configure, which write the same row.
    const conflict = gatewayInPoolConflict(scopeSubnet, newStart, newEnd);
    if (conflict) {
      return res.status(409).json({
        error: gatewayInPoolError(conflict),
        gateway_address: conflict.gateway_address,
      });
    }
  }
  const effectiveEnabled = enabled !== undefined ? enabled : Boolean(scope.enabled);
  if (effectiveEnabled && (v6.mode === null || v6.mode === 'stateful')) {
    const poolConflict = dynamicPoolConflict(db, scopeSubnet, newStart, newEnd);
    if (poolConflict) {
      return res.status(409).json({
        error: poolConflict.error,
        conflict_type: poolConflict.type,
        ip_address: poolConflict.ip_address,
      });
    }
  }

  const { options } = body;

  if (Array.isArray(options)) {
    for (const opt of options) {
      if (opt == null || isBlankOption(opt)) continue;
      const err = validateScopeOption(opt, scopeSubnet.address_family);
      if (err) return res.status(400).json({ error: `Scope option ${opt?.code ?? '?'}: ${err}` });
    }
  } else if (options !== undefined) {
    return res.status(400).json({ error: 'options must be an array' });
  }

  const optionSubnet = db
    .prepare('SELECT gateway_address, cidr, domain_name FROM subnets WHERE id = ?')
    .get(scope.subnet_id);
  const before = getScopeWithDetails(db, scope.id);
  const updated = updateScope(
    db,
    scope,
    {
      lease_time,
      dns_servers: dnsServers,
      domain_name,
      ntp_servers: ntpServers,
      domain_search,
      enabled,
      description,
      start_ip: startIp,
      end_ip: endIp,
      options,
      v6_mode: v6.mode,
    },
    { subnet: optionSubnet },
  );

  recordAudit({
    action: 'dhcp_scope_updated',
    entityType: 'dhcp_scope',
    entityId: scope.id,
    before,
    after: updated,
    only: SCOPE_AUDIT_FIELDS,
    details: { subnet: scopeSubnet.cidr },
  });
  req.afterCommit('regenerate_dhcp');
  res.json(updated);
});

// POST /api/dhcp/scopes/bulk-options/preview and POST /api/dhcp/scopes/bulk-options
// (Settings, DHCP, Bulk Change). Body: { family, options: [{code, value}],
// enabledDefaults: [codes], scope_ids (apply only), save_defaults }. Both
// answer every scope of the family with what applying would change; the
// preview writes nothing.
function bulkOptionsRequest(req, res) {
  const body = req.body || {};
  const family = familyParam(body.family);
  if (family === null) {
    res.status(400).json({ error: FAMILY_PARAM_ERROR });
    return null;
  }
  if (family === 6 && refuseIpv6Unless(res)) return null;
  const enabled = body.enabledDefaults ?? [];
  const bodyErr = defaultsBodyError(body.options, enabled, family);
  if (bodyErr) {
    res.status(400).json({ error: bodyErr });
    return null;
  }
  if (body.save_defaults !== undefined && typeof body.save_defaults !== 'boolean') {
    res.status(400).json({ error: 'save_defaults must be true or false' });
    return null;
  }
  const lifetime = addressLifetimeParam(body, family);
  if (lifetime.error) {
    res.status(400).json({ error: lifetime.error });
    return null;
  }
  return {
    family,
    options: body.options,
    enabled,
    leaseTime: lifetime.leaseTime,
    saveDefaults: body.save_defaults === true,
  };
}

router.post('/scopes/bulk-options/preview', requirePerm('dhcp:write'), (req, res) => {
  const request = bulkOptionsRequest(req, res);
  if (!request) return;
  res.json(bulkChangeScopeOptions(getDb(), { ...request, preview: true }));
});

router.post('/scopes/bulk-options', requirePerm('dhcp:write'), (req, res) => {
  const request = bulkOptionsRequest(req, res);
  if (!request) return;
  const ids = req.body.scope_ids;
  if (
    !Array.isArray(ids) ||
    ids.length > 10000 ||
    !ids.every((id) => Number.isInteger(id) && id > 0)
  ) {
    return res.status(400).json({ error: 'scope_ids must be an array of scope ids' });
  }
  if (ids.length === 0 && !request.saveDefaults) {
    return res.status(400).json({ error: 'Select at least one scope' });
  }
  const db = getDb();
  const known = new Set(
    db
      .prepare('SELECT id, address_family FROM dhcp_scopes')
      .all()
      .filter((scope) => (Number(scope.address_family) === 6 ? 6 : 4) === request.family)
      .map((scope) => scope.id),
  );
  const unknown = ids.find((id) => !known.has(id));
  if (unknown !== undefined) {
    return res
      .status(404)
      .json({ error: `Scope ${unknown} is not a DHCPv${request.family} scope` });
  }
  const result = bulkChangeScopeOptions(db, { ...request, scopeIds: ids });
  recordAudit({
    action: 'dhcp_scope_options_bulk_changed',
    entityType: 'dhcp',
    details: {
      address_family: request.family,
      scopes: sample(result.applied),
      options: request.options,
      enabled: request.enabled,
      ...(request.leaseTime ? { address_lifetime: request.leaseTime } : {}),
      defaults_saved: request.saveDefaults,
    },
  });
  req.afterCommit('regenerate_dhcp');
  res.json(result);
});

// DELETE /api/dhcp/scopes/:id
router.delete('/scopes/:id', requirePerm('dhcp:write'), (req, res) => {
  const db = getDb();
  const scope = db.prepare('SELECT * FROM dhcp_scopes WHERE id = ?').get(req.params.id);
  if (!scope) return res.status(404).json({ error: 'Scope not found' });

  deleteScope(db, scope);
  recordAudit({
    action: 'dhcp_scope_deleted',
    entityType: 'dhcp_scope',
    entityId: scope.id,
    details: { range_id: scope.range_id },
  });
  req.afterCommit('regenerate_dhcp');
  res.json({ message: 'Scope deleted' });
});

// ─── Reservations ────────────────────────────────────────

// GET /api/dhcp/reservations
router.get('/reservations', requirePerm('dhcp:read'), (req, res) => {
  const db = getDb();
  const { subnet_id } = req.query;

  let query = `
    SELECT dr.*, sub.cidr as subnet_cidr, sub.name as subnet_name
    FROM dhcp_reservations dr
    JOIN subnets sub ON dr.subnet_id = sub.id
  `;
  const params = [];

  if (subnet_id) {
    query += ' WHERE dr.subnet_id = ?';
    params.push(subnet_id);
  }

  query += ' ORDER BY dr.ip_address';
  res.json(db.prepare(query).all(...params));
});

// Returns null if the IP can become a DHCP Reservation, or an error otherwise.
// Blocks the subnet's network address, broadcast, gateway, and any IP marked
// reserved in ip_addresses. Callers have already validated format + subnet bounds.
export function reservationIpRejectionReason(db, subnet, ipAddress) {
  const parsed = parseNetwork(subnet.cidr);
  const value = addressToBig(ipAddress).value;
  if (value === parsed.networkBig) return 'A DHCP Reservation cannot use the network address';
  if (parsed.family === 4 && value === parsed.lastBig) {
    return 'A DHCP Reservation cannot use the broadcast address';
  }
  if (subnet.gateway_address && addressToBig(subnet.gateway_address).value === value) {
    return 'A DHCP Reservation cannot use the gateway address';
  }
  const row = db
    .prepare('SELECT allocation_state FROM ip_addresses WHERE subnet_id = ? AND ip_address = ?')
    .get(subnet.id, ipAddress);
  if (row && ['system', 'gateway'].includes(row.allocation_state)) {
    return `A DHCP Reservation cannot use a protected ${row.allocation_state} IP`;
  }
  if (
    row &&
    ['static_dns', 'dynamic_dhcp', 'slaac', 'quarantined'].includes(row.allocation_state)
  ) {
    return `A DHCP Reservation cannot use an IP allocated as ${row.allocation_state}`;
  }
  return null;
}

// The client identity a reservation binds: a MAC for DHCPv4, a DUID (with an
// optional IAID) for DHCPv6. Returns { mac, duid, iaid } or { error }.
function reservationIdentity({ mac_address, duid, iaid }, family) {
  if (family === 6) {
    if (typeof duid !== 'string' || !duid) {
      return { error: 'duid is required for a reservation on an IPv6 network' };
    }
    const normalizedDuid = normalizeDuid(duid);
    if (!normalizedDuid) {
      return {
        error: 'Invalid DUID format (expected colon-separated hex bytes, e.g. 00:01:00:01:...)',
      };
    }
    if (
      iaid !== undefined &&
      iaid !== null &&
      !(Number.isInteger(iaid) && iaid >= 0 && iaid <= 0xffffffff)
    ) {
      return { error: 'iaid must be an integer 0-4294967295' };
    }
    let mac = null;
    if (mac_address !== undefined && mac_address !== null && mac_address !== '') {
      if (typeof mac_address !== 'string' || !isValidMac(mac_address)) {
        return { error: 'Invalid MAC address format (expected XX:XX:XX:XX:XX:XX)' };
      }
      mac = mac_address.toLowerCase();
    }
    return { mac, duid: normalizedDuid, iaid: iaid ?? null };
  }
  if (duid !== undefined && duid !== null && duid !== '') {
    return { error: 'duid applies to reservations on IPv6 networks only' };
  }
  if (typeof mac_address !== 'string' || !mac_address) {
    return { error: 'mac_address is required' };
  }
  const mac = mac_address.toLowerCase();
  if (!isValidMac(mac)) {
    return { error: 'Invalid MAC address format (expected XX:XX:XX:XX:XX:XX)' };
  }
  if (!isClientMac(mac)) {
    return { error: 'MAC address cannot be all-zero, broadcast, or multicast' };
  }
  return { mac, duid: null, iaid: null };
}

// POST /api/dhcp/reservations
router.post('/reservations', requirePerm('dhcp:write'), (req, res) => {
  const body = req.body || {};
  const { subnet_id, mac_address, duid, iaid, hostname, description } = body;
  const db = getDb();

  if (!subnet_id || !body.ip_address) {
    return res.status(400).json({ error: 'subnet_id and ip_address are required' });
  }

  // Type guards BEFORE any string method is called, prevents the
  // `mac_address.toLowerCase is not a function` 500 that v0.4.14's API
  // fuzzer logged.
  if (
    typeof body.ip_address !== 'string' ||
    (mac_address !== undefined && mac_address !== null && typeof mac_address !== 'string')
  ) {
    return res.status(400).json({ error: 'mac_address and ip_address must be strings' });
  }
  if (hostname !== undefined && hostname !== null && typeof hostname !== 'string') {
    return res.status(400).json({ error: 'hostname must be a string' });
  }
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return res.status(400).json({ error: 'description must be a string' });
  }

  if (!isValidAddress(body.ip_address)) {
    return res.status(400).json({ error: 'Invalid IP address' });
  }
  const ip_address = canonicalizeIp(body.ip_address);
  const family = addressFamily(ip_address);
  if (family === 6 && refuseIpv6Unless(res)) return;
  const identity = reservationIdentity({ mac_address, duid, iaid }, family);
  if (identity.error) return res.status(400).json({ error: identity.error });
  const mac = identity.mac;

  if (hostname && !isValidDomain(hostname)) {
    return res
      .status(400)
      .json({ error: 'Invalid hostname (letters, digits, dots, hyphens; 1–253 chars)' });
  }

  const subnet = db.prepare('SELECT * FROM subnets WHERE id = ?').get(subnet_id);
  if (!subnet) return res.status(404).json({ error: 'Subnet not found' });

  // DHCP Reservations only make sense on an allocated leaf subnet. Refusing
  // non-leaf / unallocated targets closes a race where a POST commits after
  // a concurrent divide turns the target into an intermediate container,
  // which would leave the row invisible from any leaf's DHCP surface.
  // Check "has children" first so a post-divide parent (which becomes
  // unallocated AND non-leaf) gets the clearer "not a leaf" message.
  const hasChildren = db
    .prepare('SELECT 1 FROM subnets WHERE parent_id = ? LIMIT 1')
    .get(subnet.id);
  if (hasChildren) {
    return res
      .status(400)
      .json({ error: 'Subnet has child subnets. DHCP Reservations must be placed on a leaf.' });
  }
  if (subnet.status !== 'allocated') {
    return res
      .status(400)
      .json({ error: 'Subnet is not allocated. DHCP Reservations require an allocated subnet.' });
  }

  if (!networkContains(subnet.cidr, ip_address)) {
    return res.status(400).json({ error: 'IP address is not within the selected subnet' });
  }
  if (family === 6) {
    const scope = db
      .prepare('SELECT v6_mode FROM dhcp_scopes WHERE subnet_id = ? AND enabled = 1 LIMIT 1')
      .get(subnet.id);
    if (scope && scope.v6_mode !== 'stateful') {
      return res.status(400).json({
        error: `DHCP Reservations need a stateful DHCPv6 scope; this network uses ${scope.v6_mode}`,
      });
    }
  }

  const rejection = reservationIpRejectionReason(db, subnet, ip_address);
  if (rejection) return res.status(400).json({ error: rejection });

  // Check duplicate client identity in this subnet
  const dupMac = mac
    ? db
        .prepare('SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND mac_address = ?')
        .get(subnet_id, mac)
    : null;
  if (dupMac)
    return res
      .status(409)
      .json({ error: 'MAC address already has a DHCP Reservation in this subnet' });
  const dupDuid = identity.duid
    ? db
        .prepare('SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND duid = ?')
        .get(subnet_id, identity.duid)
    : null;
  if (dupDuid)
    return res.status(409).json({ error: 'DUID already has a DHCP Reservation in this subnet' });

  // Check duplicate IP in this subnet
  const dupIp = db
    .prepare('SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND ip_address = ?')
    .get(subnet_id, ip_address);
  if (dupIp)
    return res
      .status(409)
      .json({ error: 'IP address already has a DHCP Reservation in this subnet' });

  const reservation = createReservation(db, subnet, {
    mac_address: mac,
    ip_address,
    hostname,
    description,
    address_family: family,
    duid: identity.duid,
    iaid: identity.iaid,
  });
  recordAudit({
    action: 'dhcp_reservation_created',
    entityType: 'dhcp_reservation',
    entityId: reservation.id,
    details: {
      mac,
      duid: identity.duid,
      ip: ip_address,
      subnet: subnet.cidr,
    },
  });
  req.afterCommit('regenerate_dhcp');
  res.status(201).json(reservation);
});

// PUT /api/dhcp/reservations/:id
router.put('/reservations/:id', requirePerm('dhcp:write'), (req, res) => {
  const body = req.body || {};
  const { mac_address, duid, iaid, hostname, description, enabled } = body;
  const db = getDb();

  const reservation = db.prepare('SELECT * FROM dhcp_reservations WHERE id = ?').get(req.params.id);
  if (!reservation) return res.status(404).json({ error: 'DHCP Reservation not found' });

  const subnet = db.prepare('SELECT * FROM subnets WHERE id = ?').get(reservation.subnet_id);

  // Type guards on every optional string field.
  if (mac_address !== undefined && mac_address !== null && typeof mac_address !== 'string') {
    return res.status(400).json({ error: 'mac_address must be a string' });
  }
  if (body.ip_address !== undefined && typeof body.ip_address !== 'string') {
    return res.status(400).json({ error: 'ip_address must be a string' });
  }
  if (hostname !== undefined && hostname !== null && typeof hostname !== 'string') {
    return res.status(400).json({ error: 'hostname must be a string' });
  }
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return res.status(400).json({ error: 'description must be a string' });
  }

  if (body.ip_address && !isValidAddress(body.ip_address)) {
    return res.status(400).json({ error: 'Invalid IP address' });
  }
  const ip_address = body.ip_address ? canonicalizeIp(body.ip_address) : undefined;
  const newIp = ip_address ?? reservation.ip_address;
  const family = reservation.address_family || addressFamily(newIp);
  if (ip_address && addressFamily(ip_address) !== family) {
    return res.status(400).json({ error: 'A reservation cannot change address family' });
  }
  // Identity and address edits on a v6 reservation are IPv6 configuration;
  // hostname, description and enabled stay editable with IPv6 off.
  if (
    family === 6 &&
    [mac_address, duid, iaid, body.ip_address].some((v) => v !== undefined) &&
    refuseIpv6Unless(res)
  ) {
    return;
  }

  // Identity fields left out keep their stored values.
  const identity = reservationIdentity(
    {
      mac_address: mac_address === undefined ? reservation.mac_address : mac_address,
      duid: duid === undefined ? reservation.duid : duid,
      iaid: iaid === undefined ? reservation.iaid : iaid,
    },
    family,
  );
  if (identity.error) return res.status(400).json({ error: identity.error });
  const newMac = identity.mac;

  if (hostname !== undefined && hostname && !isValidDomain(hostname)) {
    return res
      .status(400)
      .json({ error: 'Invalid hostname (letters, digits, dots, hyphens; 1–253 chars)' });
  }

  if (ip_address && !networkContains(subnet.cidr, ip_address)) {
    return res.status(400).json({ error: 'IP address is not within the subnet' });
  }

  if (ip_address) {
    const rejection = reservationIpRejectionReason(db, subnet, ip_address);
    if (rejection) return res.status(400).json({ error: rejection });
  }

  // Check duplicate client identity (excluding self)
  if (newMac && newMac !== reservation.mac_address) {
    const dupMac = db
      .prepare(
        'SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND mac_address = ? AND id != ?',
      )
      .get(reservation.subnet_id, newMac, reservation.id);
    if (dupMac)
      return res
        .status(409)
        .json({ error: 'MAC address already has a DHCP Reservation in this subnet' });
  }
  if (identity.duid && identity.duid !== reservation.duid) {
    const dupDuid = db
      .prepare('SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND duid = ? AND id != ?')
      .get(reservation.subnet_id, identity.duid, reservation.id);
    if (dupDuid)
      return res.status(409).json({ error: 'DUID already has a DHCP Reservation in this subnet' });
  }

  // Check duplicate IP (excluding self)
  if (newIp !== reservation.ip_address) {
    const dupIp = db
      .prepare(
        'SELECT id FROM dhcp_reservations WHERE subnet_id = ? AND ip_address = ? AND id != ?',
      )
      .get(reservation.subnet_id, newIp, reservation.id);
    if (dupIp)
      return res
        .status(409)
        .json({ error: 'IP address already has a DHCP Reservation in this subnet' });
  }

  const updated = updateReservation(db, reservation, subnet, {
    mac_address: newMac,
    ip_address: newIp,
    hostname,
    description,
    enabled,
    duid: identity.duid,
    iaid: identity.iaid,
  });
  recordAudit({
    action: 'dhcp_reservation_updated',
    entityType: 'dhcp_reservation',
    entityId: reservation.id,
    before: reservation,
    after: updated,
    only: ['mac_address', 'ip_address', 'hostname', 'description', 'enabled', 'duid', 'iaid'],
    details: { ip: updated?.ip_address ?? reservation.ip_address, subnet: subnet.cidr },
  });
  req.afterCommit('regenerate_dhcp');
  res.json(updated);
});

// DELETE /api/dhcp/reservations/:id
router.delete('/reservations/:id', requirePerm('dhcp:write'), (req, res) => {
  const db = getDb();
  const reservation = db.prepare('SELECT * FROM dhcp_reservations WHERE id = ?').get(req.params.id);
  if (!reservation) return res.status(404).json({ error: 'DHCP Reservation not found' });

  deleteReservation(db, reservation);
  recordAudit({
    action: 'dhcp_reservation_deleted',
    entityType: 'dhcp_reservation',
    entityId: reservation.id,
    details: {
      mac: reservation.mac_address,
      duid: reservation.duid,
      ip: reservation.ip_address,
    },
  });
  req.afterCommit('regenerate_dhcp');
  res.json({ message: 'DHCP Reservation deleted' });
});

// ─── Leases ──────────────────────────────────────────────

function enrichDhcpRows(db, rows) {
  for (const entry of rows) {
    entry.has_dhcp_reservation = entry.dhcp_assignment_type === 'reserved' ? 1 : 0;
    entry.dhcp_expires_at = entry.dhcp_assignment_type === 'dynamic' ? entry.expires_at : null;
  }
  enrichIpViewRows(db, rows, { fillFromIpAddress: true });
  for (const entry of rows) {
    if (!entry.dhcp_assignment_type && entry.address_type) {
      entry.lease_status = 'unavailable';
    }
  }
  return rows;
}

function getUnifiedDhcpRows(db, { subnetId = null } = {}) {
  const leaseWhere = subnetId ? 'WHERE dl.subnet_id = ?' : '';
  const reservationWhere = subnetId ? 'WHERE dr.subnet_id = ?' : '';
  const leaseArgs = subnetId ? [subnetId] : [];
  const reservationArgs = subnetId ? [subnetId] : [];

  // Fetch all dynamic leases
  const leases = db
    .prepare(
      `
    SELECT dl.*, sub.cidr as subnet_cidr, sub.name as subnet_name, sub.domain_name as subnet_domain_name, sub.folder_id
    FROM dhcp_leases dl
    LEFT JOIN subnets sub ON dl.subnet_id = sub.id
    ${leaseWhere}
    ORDER BY dl.ip_address
  `,
    )
    .all(...leaseArgs);

  // Fetch all reservations
  const reservations = db
    .prepare(
      `
    SELECT dr.*, sub.cidr as subnet_cidr, sub.name as subnet_name, sub.domain_name as subnet_domain_name, sub.folder_id
    FROM dhcp_reservations dr
    JOIN subnets sub ON dr.subnet_id = sub.id
    ${reservationWhere}
    ORDER BY dr.ip_address
  `,
    )
    .all(...reservationArgs);

  const now = Date.now();
  const leaseIsActive = (lease) => isLeaseActive(lease.expires_at, now);

  // Build a map of active leases by client identity + IP for matching (MAC
  // for DHCPv4, DUID for DHCPv6). Expired rows remain visible as short-lived
  // history but cannot make a reservation look online.
  const identityKey = (row) => `${row.duid || row.mac_address}:${row.ip_address}`;
  const leaseMap = new Map();
  for (const l of leases) {
    if (leaseIsActive(l)) leaseMap.set(identityKey(l), l);
  }

  const unified = [];

  // Add reservations first (they take priority)
  const matchedLeaseKeys = new Set();
  for (const r of reservations) {
    const key = identityKey(r);
    const matchedLease = leaseMap.get(key);
    const entry = {
      id: r.id,
      dhcp_assignment_type: 'reserved',
      ip_address: r.ip_address,
      mac_address: r.mac_address,
      duid: r.duid,
      iaid: r.iaid,
      dhcp_version: r.address_family === 6 ? 6 : 4,
      hostname: r.hostname,
      description: r.description,
      subnet_id: r.subnet_id,
      subnet_cidr: r.subnet_cidr,
      subnet_name: r.subnet_name,
      subnet_domain_name: r.subnet_domain_name,
      folder_id: r.folder_id,
      enabled: r.enabled,
      lease_status: matchedLease ? 'active' : 'offline',
      expires_at: matchedLease ? matchedLease.expires_at : null,
      reservation_id: r.id,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
    unified.push(entry);
    if (matchedLease) matchedLeaseKeys.add(key);
  }

  // Add dynamic leases that don't match a reservation
  for (const l of leases) {
    const key = identityKey(l);
    if (!matchedLeaseKeys.has(key)) {
      unified.push({
        id: l.id,
        dhcp_assignment_type: 'dynamic',
        ip_address: l.ip_address,
        mac_address: l.mac_address,
        duid: l.duid,
        iaid: l.iaid,
        dhcp_version: l.dhcp_version || 4,
        hostname: l.hostname,
        description: null,
        subnet_id: l.subnet_id,
        subnet_cidr: l.subnet_cidr,
        subnet_name: l.subnet_name,
        subnet_domain_name: l.subnet_domain_name,
        folder_id: l.folder_id,
        enabled: true,
        lease_status: leaseIsActive(l) ? 'active' : 'offline',
        expires_at: l.expires_at,
        reservation_id: null,
        created_at: l.created_at,
        updated_at: l.updated_at,
      });
    }
  }

  // Sort by IP address
  unified.sort((a, b) => sortKey(a.ip_address).localeCompare(sortKey(b.ip_address)));

  return enrichDhcpRows(db, unified);
}

// GET /api/dhcp/scopes/:id/addresses: every IP in a DHCP scope with lease/reservation overlays
router.get('/scopes/:id/addresses', requirePerm('dhcp:read'), (req, res) => {
  const db = getDb();
  const scope = db
    .prepare(
      `
    SELECT s.*, r.start_ip, r.end_ip,
      sub.cidr as subnet_cidr, sub.name as subnet_name, sub.domain_name as subnet_domain_name, sub.folder_id
    FROM dhcp_scopes s
    JOIN ranges r ON s.range_id = r.id
    JOIN subnets sub ON s.subnet_id = sub.id
    WHERE s.id = ?
  `,
    )
    .get(req.params.id);
  if (!scope) return res.status(404).json({ error: 'DHCP scope not found' });

  const assignedByIp = new Map(
    getUnifiedDhcpRows(db, { subnetId: scope.subnet_id })
      .filter((row) => row.dhcp_assignment_type === 'reserved' || row.lease_status === 'active')
      .map((row) => [row.ip_address, row]),
  );
  const rows = [];
  scope.pools = getScopePools(db, scope.id);
  // An IPv6 pool is never walked: its listing is the assigned rows only.
  if (scope.address_family === 6) {
    for (const pool of scope.pools) {
      for (const [ip, assigned] of assignedByIp) {
        if (addressInRange(ip, pool.start_ip, pool.end_ip)) rows.push(assigned);
      }
    }
    rows.sort((a, b) => sortKey(a.ip_address).localeCompare(sortKey(b.ip_address)));
    return res.json(enrichDhcpRows(db, rows));
  }
  for (const pool of scope.pools) {
    const start = Number(addressToBig(pool.start_ip).value);
    const end = Number(addressToBig(pool.end_ip).value);
    for (let ipLong = start; ipLong <= end; ipLong++) {
      const ip = bigToAddress(BigInt(ipLong), 4);
      const assigned = assignedByIp.get(ip);
      if (assigned) {
        rows.push(assigned);
      } else {
        rows.push({
          id: `available:${ip}`,
          dhcp_assignment_type: null,
          ip_address: ip,
          mac_address: null,
          hostname: null,
          description: null,
          subnet_id: scope.subnet_id,
          subnet_cidr: scope.subnet_cidr,
          subnet_name: scope.subnet_name,
          subnet_domain_name: scope.subnet_domain_name,
          folder_id: scope.folder_id,
          enabled: true,
          lease_status: 'available',
          expires_at: null,
          reservation_id: null,
          created_at: null,
          updated_at: null,
        });
      }
    }
  }

  res.json(enrichDhcpRows(db, rows));
});

// GET /api/dhcp/leases: unified view: dynamic leases + reservations
router.get('/leases', requirePerm('dhcp:read'), (req, res) => {
  const db = getDb();
  res.json(getUnifiedDhcpRows(db));
});

// POST /api/dhcp/sync-leases
router.post('/sync-leases', requirePerm('dhcp:write'), async (req, res) => {
  const db = getDb();
  const result = await syncLeasesNow(db);
  recordAudit({ action: 'dhcp_leases_synced', entityType: 'dhcp', details: result });
  res.json({ message: 'Leases synced', ...result });
});

// ─── Utility ─────────────────────────────────────────────

// POST /api/dhcp/apply
router.post('/apply', requirePerm('dhcp:write'), (req, res) => {
  const db = getDb();
  req.afterCommit('regenerate_dhcp');

  const scopeCount = db.prepare('SELECT COUNT(*) as c FROM dhcp_scopes WHERE enabled = 1').get().c;
  const reservationCount = db
    .prepare('SELECT COUNT(*) as c FROM dhcp_reservations WHERE enabled = 1')
    .get().c;

  recordAudit({
    action: 'dhcp_config_applied',
    entityType: 'dhcp',
    details: {
      scopes: scopeCount,
      reservations: reservationCount,
    },
  });
  res.json({
    message: 'DHCP configuration applied',
    scopes: scopeCount,
    reservations: reservationCount,
  });
});

// GET /api/dhcp/available-ranges: ranges eligible for scope creation
router.get('/available-ranges', requirePerm('dhcp:read'), (req, res) => {
  const db = getDb();
  const ranges = db
    .prepare(
      `
    SELECT r.*, rt.name as range_type_name, sub.cidr as subnet_cidr, sub.name as subnet_name,
      sub.gateway_address as subnet_gateway, sub.domain_name as subnet_domain_name
    FROM ranges r
    JOIN range_types rt ON r.range_type_id = rt.id
    JOIN subnets sub ON r.subnet_id = sub.id
    WHERE rt.name = 'DHCP Scope'
      AND r.id NOT IN (SELECT range_id FROM dhcp_scopes)
    ORDER BY sub.network_address, r.start_ip
  `,
    )
    .all();
  for (const range of ranges) {
    if (range.subnet_cidr) {
      range.server_ip = getServerIpForSubnet(range.subnet_cidr);
    }
  }
  res.json(ranges);
});

// ─── DHCP Options ────────────────────────────────────────

const FAMILY_PARAM_ERROR = 'family must be 4 or 6';

// GET /api/dhcp/options?family=4|6: catalog + global defaults + custom
// options for one address family (IPv4 when omitted). DHCPv4 and DHCPv6
// codes are separate namespaces, so nothing here mixes the two.
router.get('/options', requirePerm('dhcp:read'), (req, res) => {
  const family = familyParam(req.query.family);
  if (family === null) return res.status(400).json({ error: FAMILY_PARAM_ERROR });
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT option_code, value, enabled_by_default FROM dhcp_option_defaults WHERE address_family = ?',
    )
    .all(family);
  const defaults = Object.fromEntries(
    rows.filter((r) => r.value != null).map((r) => [r.option_code, r.value]),
  );
  const enabledDefaults = rows.filter((r) => r.enabled_by_default).map((r) => r.option_code);

  // Merge built-in catalog with custom options
  const catalogFor = optionCatalogFor(family);
  const customRows = db
    .prepare('SELECT * FROM dhcp_custom_options WHERE address_family = ? ORDER BY code')
    .all(family);
  const customOptions = customRows.map((r) => ({
    code: r.code,
    name: r.name,
    label: r.label,
    type: r.type,
    group: 'Custom',
    rfc: null,
    rfcUrl: null,
    description: r.description || 'User-defined option.',
    custom: true,
  }));

  const catalog = [...catalogFor.options, ...customOptions];
  res.json({
    family,
    catalog,
    defaults,
    enabledDefaults,
    // The lease time a new scope of this family starts with: DHCPv4's is also
    // its 51 default, DHCPv6's is the Address lifetime row.
    leaseTime: defaultLeaseTime(db, family),
    // What CIDRella ships, for the Bulk Change tab's reset.
    shipped: {
      defaults: Object.fromEntries(
        SHIPPED_DEFAULT_OPTIONS[family]
          .filter((option) => option.value != null)
          .map((option) => [option.code, option.value]),
      ),
      enabledDefaults: SHIPPED_DEFAULT_OPTIONS[family].map((option) => option.code),
      ...(family === 6 ? { leaseTime: DEFAULTS.default_lease_time } : {}),
    },
    groups: DHCP_OPTION_GROUPS,
    customRange: catalogFor.customRange,
  });
});

// POST /api/dhcp/options/custom: create a custom option. IPv4 codes 128-254;
// IPv6 any code dnsmasq does not build itself, up to 65535.
router.post('/options/custom', requirePerm('dhcp:write'), (req, res) => {
  const db = getDb();
  const { code, name, label, type, description } = req.body;
  const family = familyParam(req.body.address_family);
  if (family === null) return res.status(400).json({ error: 'address_family must be 4 or 6' });
  if (family === 6 && refuseIpv6Unless(res)) return;
  const catalogFor = optionCatalogFor(family);
  const [minCode, maxCode] = catalogFor.customRange;

  if (!code || !label) return res.status(400).json({ error: 'code and label are required' });
  const codeNum = parseInt(code, 10);
  if (isNaN(codeNum) || codeNum < minCode || codeNum > maxCode) {
    return res.status(400).json({ error: `Code must be between ${minCode} and ${maxCode}` });
  }
  if (!isOptionCodeAllowed(codeNum, family)) {
    return res
      .status(400)
      .json({ error: `${builtInCodeReason(codeNum, family)} and cannot be a custom option` });
  }

  const allowedTypes = ['ip', 'ip-list', 'text', 'text-list', 'number'];
  const optType = allowedTypes.includes(type) ? type : 'text';

  // Check conflict with built-in catalog
  const builtIn = catalogFor.byCode[codeNum];
  if (builtIn)
    return res
      .status(409)
      .json({ error: `Code ${codeNum} is already a built-in option (${builtIn.label})` });

  // Check conflict with existing custom option
  const existing = db
    .prepare('SELECT id FROM dhcp_custom_options WHERE code = ? AND address_family = ?')
    .get(codeNum, family);
  if (existing)
    return res.status(409).json({ error: `Code ${codeNum} already exists as a custom option` });

  const optName = name || `custom-${codeNum}`;
  const created = createCustomOption(db, {
    code: codeNum,
    name: optName,
    label,
    type: optType,
    description,
    address_family: family,
  });

  recordAudit({
    action: 'dhcp_custom_option_created',
    entityType: 'dhcp_custom_option',
    entityId: created.id,
    details: {
      code: codeNum,
      label,
      address_family: family,
    },
  });
  res.status(201).json(created);
});

// DELETE /api/dhcp/options/custom/:code?family=4|6: delete a custom option
router.delete('/options/custom/:code', requirePerm('dhcp:write'), (req, res) => {
  const db = getDb();
  const codeNum = parseInt(req.params.code, 10);
  const family = familyParam(req.query.family);
  if (family === null) return res.status(400).json({ error: FAMILY_PARAM_ERROR });

  const entry = db
    .prepare('SELECT * FROM dhcp_custom_options WHERE code = ? AND address_family = ?')
    .get(codeNum, family);
  if (!entry) return res.status(404).json({ error: 'Custom option not found' });

  deleteCustomOption(db, entry);

  recordAudit({
    action: 'dhcp_custom_option_deleted',
    entityType: 'dhcp_custom_option',
    entityId: entry.id,
    details: {
      code: codeNum,
      label: entry.label,
      address_family: family,
    },
  });
  res.json({ ok: true });
});

// The defaults flattened for an audit row: one field per option, and which are on.
function defaultsForAudit(db, family) {
  const { defaults, enabledDefaults } = getDefaultOptions(db, family);
  return {
    ...Object.fromEntries(
      Object.entries(defaults).map(([code, value]) => [`option_${code}`, value]),
    ),
    enabled_by_default: [...enabledDefaults].sort((a, b) => a - b),
    ...(family === 6 ? { address_lifetime: defaultLeaseTime(db, 6) } : {}),
  };
}

// The DHCPv6 Address lifetime a defaults or Bulk Change request carries as
// `leaseTime` (seconds, or with an s/m/h/d unit). DHCPv4's lease time is its
// option 51, so a DHCPv4 request may not carry one. Returns { leaseTime } or
// { error }; leaseTime is null when the request leaves it alone.
function addressLifetimeParam(body, family) {
  const value = body?.leaseTime;
  if (value === undefined || value === null || value === '') return { leaseTime: null };
  if (family !== 6) {
    return { error: 'leaseTime is for DHCPv6; a DHCPv4 lease time is option 51' };
  }
  const text = String(value);
  if (!isValidLeaseTime(text) || !(leaseSeconds(text) > 0)) {
    return { error: 'leaseTime must be a whole number of seconds, minutes, hours or days' };
  }
  return { leaseTime: text };
}

// PUT /api/dhcp/options/defaults: set global defaults for one family
// ({ family: 4|6 }, IPv4 when omitted). The other family's rows are untouched.
router.put('/options/defaults', requirePerm('dhcp:write'), (req, res) => {
  const { options, enabledDefaults } = req.body;
  const family = familyParam(req.body.family);
  if (family === null) return res.status(400).json({ error: FAMILY_PARAM_ERROR });
  if (family === 6 && refuseIpv6Unless(res)) return;
  const bodyErr = defaultsBodyError(options, enabledDefaults, family);
  if (bodyErr) return res.status(400).json({ error: bodyErr });
  const lifetime = addressLifetimeParam(req.body, family);
  if (lifetime.error) return res.status(400).json({ error: lifetime.error });

  const db = getDb();
  const before = defaultsForAudit(db, family);
  const updated = db.transaction(() => {
    if (lifetime.leaseTime) saveDefaultAddressLifetime(db, lifetime.leaseTime);
    return replaceDefaultOptions(db, options, enabledDefaults, family);
  })();
  recordAudit({
    action: 'dhcp_option_defaults_updated',
    entityType: 'dhcp',
    before,
    after: defaultsForAudit(db, family),
    details: { address_family: family },
  });
  req.afterCommit('regenerate_dhcp');

  res.json({ family, ...updated, leaseTime: defaultLeaseTime(db, family) });
});

export default router;
