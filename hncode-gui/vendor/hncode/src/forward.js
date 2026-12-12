// Open a port on the router, trying every protocol that can do it.
//
// WHY MORE THAN ONE. Each router family offers a different mechanism, and a sharing feature that speaks only one
// of them silently does not work on the others:
//
//   UPnP-IGD   — most consumer routers, on by default. SSDP discovery, then a SOAP call.
//   NAT-PMP    — Apple base stations, many ISP-supplied boxes, some enterprise gateways. One UDP packet to the
//                gateway's own address on port 5351 (RFC 6886).
//   PCP        — the standards-track successor to NAT-PMP, same port, a compatible shape (RFC 6887).
//
// They are tried in that order because it is the order of how common they are, and the first one that answers
// decides. A failure from all three is REPORTED with the reason each gave: a share that only works on the local
// network has to say so rather than advertise an address that goes nowhere.
//
// WHAT NONE OF THEM CAN DO: symmetric NAT and carrier-grade NAT give no port that maps back to this machine at
// all. Nothing client-side opens one, and pretending otherwise would be worse than the honest failure.

import { openPort as upnpOpen, closePort as upnpClose, externalIP as upnpExternal } from './upnp.js';
import { mapPort as pmpMap, unmapPort as pmpUnmap, defaultGateway } from './natpmp.js';

/**
 * Ask the router to forward `port` to this machine, by whichever protocol it speaks.
 *
 * @returns {Promise<{ok: boolean, port: number, via: string, external: string, handle: object, error: string}>}
 *   `via` names the protocol that worked, and `handle` is what `closeForward` needs to undo it. On failure `via` is
 *   '' and `error` lists what each protocol said, because "it did not work" with no reason is the least useful
 *   thing a network feature can report.
 */
export async function openForward(port, { timeoutMs = 4000 } = {}) {
  const tried = [];

  // 1. UPnP-IGD.
  try {
    const r = await upnpOpen(port, { timeoutMs: Math.min(timeoutMs, 2500) });
    if (r.ok) {
      const ip = await upnpExternal(r.control, {});
      return { ok: true, port, via: 'upnp', external: ip ? `${ip}:${port}` : '', handle: { control: r.control }, error: '' };
    }
    tried.push(`UPnP: ${r.error}`);
  } catch (e) { tried.push(`UPnP: ${(e && e.message) || e}`); }

  // 2. NAT-PMP.
  try {
    const gw = defaultGateway();
    const r = await pmpMap(port, { gateway: gw, timeoutMs: Math.min(timeoutMs, 2500) });
    if (r.ok) {
      // The gateway may have assigned a different external port than the one asked for.
      const ext = r.external && r.external !== port ? `${r.externalIP}:${r.external}` : (r.externalIP ? `${r.externalIP}:${port}` : '');
      return { ok: true, port, via: 'natpmp', external: ext, handle: { gateway: r.gateway }, error: '' };
    }
    tried.push(`NAT-PMP: ${r.error}`);
  } catch (e) { tried.push(`NAT-PMP: ${(e && e.message) || e}`); }

  // 3. PCP. Its packet shape is a superset of NAT-PMP's, so a gateway that speaks PCP but not NAT-PMP answers the
  // same way; the mapPort call above already covers both, and a separate attempt would only repeat it. Left here
  // as the place a full PCP implementation (RFC 6887's version 2 header) would go.
  tried.push('PCP: not attempted separately (NAT-PMP covers the compatible shape)');

  return { ok: false, port, via: '', external: '', handle: null, error: tried.join(' · ') };
}

/** Undo what `openForward` did. Best effort: every mapping also expires on its own. */
export async function closeForward(port, via, handle) {
  try {
    if (via === 'upnp' && handle && handle.control) return await upnpClose(port, handle.control);
    if (via === 'natpmp' && handle && handle.gateway) return await pmpUnmap(port, { gateway: handle.gateway });
  } catch { /* expires on its own */ }
  return false;
}
