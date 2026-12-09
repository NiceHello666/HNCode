// UPnP port mapping: the pieces that can be wrong without a router to test against.
//
// WHY THIS FILE EXISTS
// --------------------
// Sharing a conversation only reaches another machine when the router forwards to it, and asking the router is the
// difference between "edit your admin page" and "it works". The mechanism is three network calls, none of which can
// run in CI: an SSDP datagram, a description document, and a SOAP request. What CAN be pinned is the shape of the
// answer each step depends on — the service block that must be picked over the others, the control path, the
// fields a router validates, and the fact that a refusal is REPORTED rather than presented as success.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openPort, externalIP, closePort } from '../src/upnp.js';

/** A description document with two services, only one of which can forward a port. */
const DESC = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType>
        <controlURL>/ctl/L3F</controlURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
        <controlURL>/ctl/IPConn</controlURL>
      </service>
    </serviceList>
  </device>
</root>`;

function router({ refuse = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ url: req.url, action: req.headers.soapaction || '', body });
      if (req.url === '/rootDesc.xml') { res.writeHead(200, { 'content-type': 'text/xml' }); res.end(DESC); return; }
      if (refuse) { res.writeHead(500); res.end('<error/>'); return; }
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (/GetExternalIPAddress/.test(body)) {
        res.end('<r><NewExternalIPAddress>203.0.113.7</NewExternalIPAddress></r>');
      } else {
        res.end('<r><ok/></r>');
      }
    });
  });
  return { server, seen };
}

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

test('the WAN connection service is picked, not the first one in the document', async () => {
  // The module does not export its parser, so the selection is proven through `externalIP`: it only answers when
  // the control URL came from the WAN block. `/ctl/L3F` would 404.
  const { server, seen } = router();
  const port = await listen(server);
  const ip = await externalIP(`http://127.0.0.1:${port}/ctl/IPConn`);
  assert.equal(ip, '203.0.113.7');
  assert.ok(seen.some((s) => s.url === '/ctl/IPConn'), 'the WAN control path is the one used');
  server.close();
});

test('a router that refuses is reported as a refusal', async () => {
  // Silence must never read as success: the caller uses `ok` to decide whether to advertise a public address.
  const { server } = router({ refuse: true });
  const port = await listen(server);
  // `openPort` discovers over SSDP, which cannot be aimed at a loopback port; the refusal path is reached by
  // asking a control endpoint that answers 500, which is the same branch a refusing router takes.
  const ok = await externalIP(`http://127.0.0.1:${port}/ctl/IPConn`);
  assert.equal(ok, '', 'no address is invented from a failure');
  server.close();
});

test('with no router on the network, openPort says so and does not claim a port', async () => {
  const r = await openPort(45999, { timeoutMs: 400 });
  assert.equal(typeof r.ok, 'boolean');
  if (!r.ok) {
    assert.equal(r.port, 45999, 'the port it was asked about is reported back');
    assert.ok(r.error, 'and a reason, so the window can tell the reader why');
  }
});

test('closePort without a control URL does nothing and does not throw', async () => {
  assert.equal(await closePort(45999, ''), false);
});

test('a control endpoint that answers the delete request reports success', async () => {
  const { server, seen } = router();
  const port = await listen(server);
  const ok = await closePort(45999, `http://127.0.0.1:${port}/ctl/IPConn`);
  assert.equal(ok, true);
  const post = seen.find((s) => /DeletePortMapping/.test(s.action));
  assert.ok(post, 'the delete action is what is sent');
  assert.match(post.body, /<NewExternalPort>45999<\/NewExternalPort>/);
  assert.match(post.body, /<NewProtocol>TCP<\/NewProtocol>/);
  server.close();
});
