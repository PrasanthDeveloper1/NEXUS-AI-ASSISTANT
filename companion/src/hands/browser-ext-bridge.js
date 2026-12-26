'use strict';

/**
 * Zero-dependency loopback RFC-6455 WebSocket server (`127.0.0.1`) that links
 * the local NEXUS Chrome/Edge MV3 Extension (`chrome.debugger`) with `browser-cdp.js`.
 */

const http = require('http');
const crypto = require('crypto');

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_PORTS = [41937, 41938];

function encodeWsTextFrame(str) {
  const payload = Buffer.from(String(str), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer, onFrame) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;
    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + payloadLen > buffer.length) break;
    let payload = buffer.subarray(cursor + maskBytes, cursor + maskBytes + payloadLen);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i & 3];
      payload = unmasked;
    }
    offset = cursor + maskBytes + payloadLen;
    onFrame(opcode, payload);
  }
  return buffer.subarray(offset);
}

function createBrowserExtensionBridge({ ports = DEFAULT_PORTS, pairingKey, log = () => {} } = {}) {
  let server = null;
  let activeSocket = null;
  let activePort = null;
  let reqSeq = 0;
  const pending = new Map();

  function rejectAllPending(msg) {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: msg });
    }
  }

  const origin = 'chrome-extension://eangopmkdbieglnilnomgagopmjcackk';
  const sockets = new Set();
  function attachWsClient(socket) {
    sockets.add(socket);
    const timer = setTimeout(() => socket.destroy(), 5000);
    let client = '', challenge = '';
    const proof = role => crypto.createHmac('sha256', Buffer.from(pairingKey, 'hex'))
      .update([role, client, challenge, origin].join('|')).digest();
    let rxBuf = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      if (rxBuf.length + chunk.length > (activeSocket === socket ? 4194304 : 4096)) return socket.destroy();
      rxBuf = Buffer.concat([rxBuf, chunk]);
      rxBuf = decodeWsFrames(rxBuf, (opcode, payload) => {
        if (opcode === 0x08) {
          try { socket.end(); } catch (_) {}
          return;
        }
        if (opcode === 0x09) {
          // Pong frame
          const hdr = Buffer.from([0x8A, Math.min(125, payload.length)]);
          try { socket.write(Buffer.concat([hdr, payload.subarray(0, 125)])); } catch (_) {}
          return;
        }
        if (opcode !== 0x01 && opcode !== 0x00) return;
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (activeSocket !== socket) {
            if (!challenge && /^[a-f0-9]{64}$/.test(msg.client)) {
              client = msg.client;
              challenge = crypto.randomBytes(32).toString('hex');
              socket.write(encodeWsTextFrame(JSON.stringify({challenge, proof: proof('server').toString('hex')})));
            } else if (!activeSocket && challenge && /^[a-f0-9]{64}$/.test(msg.proof) &&
                crypto.timingSafeEqual(Buffer.from(msg.proof, 'hex'), proof('client'))) {
              activeSocket = socket;
              clearTimeout(timer);
              socket.write(encodeWsTextFrame('{"ready":true}'));
              log('[browser-ext] Paired extension connected');
            } else socket.destroy();
            return;
          }
          if (msg && msg.id != null && pending.has(msg.id)) {
            const entry = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        } catch (_) {}
      });
    });

    const onClose = () => {
      clearTimeout(timer);
      sockets.delete(socket);
      if (activeSocket === socket) {
        activeSocket = null;
        rejectAllPending('Chrome extension disconnected');
      }
    };
    socket.on('close', onClose);
    socket.on('error', onClose);
  }

  async function start() {
    if (server) return activePort;
    for (const port of ports) {
      const srv = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, bridge: 'nexus-chrome-extension', connected: Boolean(activeSocket && !activeSocket.destroyed) }));
      });
      srv.on('upgrade', (req, socket) => {
        const key = req.headers['sec-websocket-key'];
        if (!key || req.url !== '/' || req.headers.origin !== origin || !/^[a-f0-9]{64}$/.test(pairingKey) || sockets.size >= 8) { socket.destroy(); return; }
        const accept = crypto.createHash('sha1').update(String(key) + WS_MAGIC).digest('base64');
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        attachWsClient(socket);
      });
      const bound = await new Promise((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (bound) {
        server = srv;
        activePort = port;
        if (typeof server.unref === 'function') server.unref();
        return activePort;
      }
      try { srv.close(); } catch (_) {}
    }
    return null;
  }

  function isConnected() {
    return Boolean(activeSocket && !activeSocket.destroyed);
  }

  function callRpc(op, params = {}, timeoutMs = 3000) {
    if (!isConnected()) return Promise.resolve({ ok: false, error: 'Chrome extension is not connected' });
    const id = ++reqSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({ ok: false, error: 'Chrome extension RPC timed out' });
        }
      }, Math.max(400, Number(timeoutMs) || 3000));
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(id, { resolve, timer });
      try {
        activeSocket.write(encodeWsTextFrame(JSON.stringify({ id, op, params })));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        resolve({ ok: false, error: err && err.message ? err.message : 'Write failed' });
      }
    });
  }

  function close() {
    for (const socket of sockets) socket.destroy();
    rejectAllPending('Bridge closed');
    if (activeSocket) { try { activeSocket.destroy(); } catch (_) {} activeSocket = null; }
    if (server) { try { server.close(); } catch (_) {} server = null; activePort = null; }
  }

  return {
    start,
    close,
    isConnected,
    port: () => activePort,
    callRpc,
    cdpCall: (method, cdpParams = {}, opts = {}, timeoutMs = 3000) =>
      callRpc('cdp.call', { method, cdpParams, activeTitle: opts.activeTitle || '', tabId: opts.tabId || null }, timeoutMs),
    tabsList: (timeoutMs = 2000) => callRpc('tabs.list', {}, timeoutMs),
    tabsAct: (params = {}, timeoutMs = 2500) => callRpc('tabs.act', params, timeoutMs),
    bookmarksSearch: (query, timeoutMs = 2000) => callRpc('bookmarks.search', { query }, timeoutMs),
    historySearch: (query, timeoutMs = 2000) => callRpc('history.search', { query }, timeoutMs)
  };
}

module.exports = { createBrowserExtensionBridge, encodeWsTextFrame, decodeWsFrames };
