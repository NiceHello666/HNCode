// Ask the router to open a port, so sharing works without a manual forward.
//
// WHY THIS EXISTS
// ---------------
// A direct TCP listener only reaches another machine when the router forwards to it. On a home network that means
// the reader opens the router's admin page, finds the port-forward screen and adds a rule — which most people
// will not do, and which is why "share this conversation" only ever worked on the same LAN.
//
// WHAT IT CANNOT DO. Symmetric NAT and carrier-grade NAT give no port that maps back to this machine at all;
// nothing client-side can open one. UPnP is the answer on the routers that offer it (the default on consumer
// hardware), and a failure here is reported, never silently pretended.
//
// ZERO DEPENDENCIES, deliberately: SSDP is a UDP datagram to 239.255.255.250, the control URL comes back as XML,
// and the mapping is one HTTP POST with a SOAP body. All three are in `node:dgram` and `fetch`.

import dgram from 'node:dgram';
import os from 'node:os';

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
/** The service types routers answer to; v1 first because it is universal, v2 only adds IPv6 and PCP. */
const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];

/**
 * Find the router's IGD control endpoint, or '' when it does not answer.
 *
 * ONE DATAGRAM, MANY REPLIES. Every IGD on the network answers each search target, so the replies are collected for
 * the whole window rather than taken one at a time — the first response is sometimes a device that advertises the
 * service and refuses the call.
 */
function discover(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = [];
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* already closing */ }
      resolve(found);
    };

    sock.on('message', (msg) => {
      const text = msg.toString('utf8');
      const m = /^LOCATION:\s*(\S+)/im.exec(text);
      if (m) found.push(m[1].trim());
    });
    sock.on('error', finish);
    sock.bind(() => {
      for (const st of SEARCH_TARGETS) {
        const req = [
          'M-SEARCH * HTTP/1.1',
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
          'MAN: "ssdp:discover"',
          'MX: 2',
          `ST: ${st}`,
          '', '',
        ].join('\r\n');
        try { sock.send(req, 0, req.length, SSDP_PORT, SSDP_ADDR); } catch { /* no multicast */ }
      }
    });
    setTimeout(finish, timeoutMs);
  });
}

/** The first control URL in a device description that offers IP connection control. */
function controlUrlFrom(xml, base) {
  // `serviceType` and `controlURL` come in the same `<service>` block; matching them across the whole document
  // would pick a control URL from an unrelated service.
  for (const block of String(xml).match(/<service>[\s\S]*?<\/service>/gi) || []) {
    if (!/WANIPConnection|WANPPPConnection/i.test(block)) continue;
    const cu = /<controlURL>\s*([^<]+?)\s*<\/controlURL>/i.exec(block);
    if (!cu) continue;
    try { return new URL(cu[1], base).href; } catch { return ''; }
  }
  return '';
}

/** The base URL of a description document, for resolving its relative control paths. */
function baseOf(location) {
  try {
    const u = new URL(location);
    return `${u.protocol}//${u.host}`;
  } catch { return ''; }
}

/** This machine's IPv4 address on the interface that reaches the router. */
function localIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a && a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return '127.0.0.1';
}

function soapBody(action, serviceType, fields) {
  const args = Object.entries(fields)
    .map(([k, v]) => `<${k}>${String(v)}</${k}>`)
    .join('');
  return '<?xml version="1.0"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
    + 's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
    + `<s:Body><u:${action} xmlns:u="${serviceType}">${args}</u:${action}></s:Body>`
    + '</s:Envelope>';
}

/** The router's own WAN address, asked over the same control channel. '' when it will not say. */
export async function externalIP(control, { timeoutMs = 2000 } = {}) {
  if (!control) return '';
  const serviceType = 'urn:schemas-upnp-org:service:WANIPConnection:1';
  try {
    const r = await fetch(control, {
      method: 'POST',
      headers: {
        'content-type': 'text/xml; charset="utf-8"',
        soapaction: `"${serviceType}#GetExternalIPAddress"`,
      },
      body: soapBody('GetExternalIPAddress', serviceType, {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return '';
    const xml = await r.text();
    const m = /<NewExternalIPAddress>\s*([^<]+?)\s*<\/NewExternalIPAddress>/i.exec(xml);
    return m ? m[1].trim() : '';
  } catch { return ''; }
}

/**
 * Ask a router to forward `port` to this machine.
 *
 * @returns {Promise<{ok: boolean, port: number, control: string, error?: string}>} `ok` is the truth: a router that
 *   refuses the call leaves the port closed, and the caller has to say so rather than advertise an address nobody
 *   can reach.
 */
export async function openPort(port, { timeoutMs = 2500, description = 'hncode share' } = {}) {
  const locations = await discover(timeoutMs);
  if (!locations.length) return { ok: false, port, control: '', error: 'no router answered UPnP' };

  const local = localIPv4();
  let lastError = '';
  for (const location of locations.slice(0, 4)) {
    let xml;
    try {
      const r = await fetch(location, { signal: AbortSignal.timeout(timeoutMs) });
      xml = await r.text();
    } catch (e) { lastError = (e && e.message) || String(e); continue; }

    const control = controlUrlFrom(xml, baseOf(location));
    if (!control) { lastError = 'the router offers no WAN connection service'; continue; }
    const serviceType = /WANPPPConnection/i.test(xml)
      ? 'urn:schemas-upnp-org:service:WANPPPConnection:1'
      : 'urn:schemas-upnp-org:service:WANIPConnection:1';

    for (const proto of ['TCP']) {
      try {
        const r = await fetch(control, {
          method: 'POST',
          headers: {
            'content-type': 'text/xml; charset="utf-8"',
            soapaction: `"${serviceType}#AddPortMapping"`,
          },
          body: soapBody('AddPortMapping', serviceType, {
            NewRemoteHost: '',
            NewExternalPort: port,
            NewProtocol: proto,
            NewInternalPort: port,
            NewInternalClient: local,
            NewEnabled: 1,
            NewPortMappingDescription: description,
            NewLeaseDuration: 0,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (r.ok) return { ok: true, port, control, error: '' };
        lastError = `the router refused (HTTP ${r.status})`;
      } catch (e) { lastError = (e && e.message) || String(e); }
    }
  }
  return { ok: false, port, control: '', error: lastError || 'every router refused' };
}

/** Ask the router to drop a mapping this process created. Best effort: a stale rule expires on its own. */
export async function closePort(port, control, { timeoutMs = 2000 } = {}) {
  if (!control) return false;
  const serviceType = 'urn:schemas-upnp-org:service:WANIPConnection:1';
  try {
    const r = await fetch(control, {
      method: 'POST',
      headers: {
        'content-type': 'text/xml; charset="utf-8"',
        soapaction: `"${serviceType}#DeletePortMapping"`,
      },
      body: soapBody('DeletePortMapping', serviceType, {
        NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP',
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return r.ok;
  } catch { return false; }
}
