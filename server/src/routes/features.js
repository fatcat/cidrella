import { Router } from 'express';
import { featureReport } from '../backends/index.js';
import { ipv6Enabled } from '../utils/ipv6-support.js';
import { getDb } from '../db/init.js';
import { countMembers } from '../models/sync-instance.js';
import { controllerOf, handoverTarget, instanceMode, isFenced, isMember } from '../sync/mode.js';
import { memberSyncStatus } from '../sync/member.js';
import { servesDhcpHere } from '../sync/dhcp-active.js';
import { contestedState, fencedState } from '../sync/promotion-state.js';
import { addressFamily, formatHostPort } from '../utils/address.js';

// GET /api/features: the switches the UI needs before it renders anything.
// Any signed-in user may read it; a viewer hides the same IPv6 affordances an
// admin does. `backendFeatures` lists every backend-dependent feature with
// whether the active backend supports it and why not (backends/features.js).
const router = Router();

// `instance` says what kind of instance this is (sync/mode.js): a member
// shows a read-only UI and names its controller. `serves_dhcp` is the rule
// in sync/dhcp-active.js. `fenced` is a controller that was replaced: it
// reports as a member with no controller, and `fenced_by` names who
// replaced it when it knows. `handover_to` names the member a
// controller is handing over to, while it refuses changes.
// `controller_url` is where a member's header sends someone for the pages a
// member does not show: the controller's web UI, on the port the member
// joined and syncs through.
router.get('/', (req, res) => {
  const db = getDb();
  const controller = controllerOf(db);
  res.json({
    ipv6: ipv6Enabled(),
    backendFeatures: featureReport(),
    instance: {
      mode: instanceMode(),
      controller_name: controller?.name ?? null,
      controller_url: controllerUrl(controller),
      members: isMember(db) ? 0 : countMembers(db),
      sync: memberSyncStatus(db),
      // Does this box answer DHCP: exactly one instance does.
      serves_dhcp: servesDhcpHere(db),
      fenced: isFenced(db),
      // Who took over, when this box knows.
      fenced_by: fencedState(db)?.by_name ?? null,
      handover_to: handoverTarget(db),
      // An instance that says it took over without a handover (SEC-070-08).
      contested_by: isMember(db) ? null : (contestedState(db)?.by_name ?? null),
    },
  });
});

// HTTPS's own port is left out of the link, as a browser would show it.
function controllerUrl(controller) {
  if (!controller?.address || !controller.port) return null;
  if (Number(controller.port) === 443) {
    const host =
      addressFamily(controller.address) === 6 ? `[${controller.address}]` : controller.address;
    return `https://${host}`;
  }
  return `https://${formatHostPort(controller.address, controller.port)}`;
}

export default router;
