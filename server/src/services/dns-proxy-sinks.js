/**
 * Where the DNS proxy's reports land in the web app: analytics rows into
 * DuckDB, the clients it saw into passive liveness (through the lifecycle
 * rules in ip-liveness.js), and Resolution Map events into the feed. The
 * proxy process sends them in batches (utils/dns-proxy-client.js). A query
 * row also becomes a line in the DNS backend's log when that backend keeps no
 * query log of its own (utils/query-log.js): written here, since the proxy
 * runs as a user with no write in the data directory (SEC-070-06).
 */
import { getDb } from '../db/init.js';
import { logDnsQuery } from '../db/duckdb.js';
import { facts } from '../sync/facts.js';
import { recordResolution } from '../utils/resolution-feed.js';
import { proxyLog } from '../dns-proxy/log.js';
import { queryLogPath } from '../utils/query-log.js';
import { setQueryLogPath, writeQueryLine } from '../utils/query-log-writer.js';

export function sinkQueryRow(entry) {
  logDnsQuery(entry);
  // The path follows the DNS role: the writer does nothing while it is unchanged.
  setQueryLogPath(queryLogPath());
  const at = Date.parse(entry.ts);
  writeQueryLine(entry, Number.isFinite(at) ? at : Date.now());
}

export function sinkClientSeen(clientIp) {
  try {
    facts().clientSeen(getDb(), clientIp, { createRogue: true, source: 'passive' });
  } catch (err) {
    proxyLog('warn', 'Failed to record DNS-query liveness', { clientIp, error: err.message });
  }
}

// `at` is when the proxy saw it, for an event that waited in its outbox.
export function sinkResolution(event) {
  const { at, ...rest } = event;
  recordResolution(rest, Number.isFinite(at) ? at : undefined);
}
