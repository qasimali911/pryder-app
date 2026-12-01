'use strict';
const crypto = require('node:crypto');

/**
 * A small WebSocket server (RFC 6455) with no dependencies.
 *
 * Protocol (JSON text messages):
 *   client -> server  {"type":"auth","token":"<login token>"}   must be the first message
 *   server -> client  {"type":"ready"}                          authentication accepted
 *   client -> server  {"type":"ping"}   server -> client {"type":"pong"}   heartbeat
 *   server -> client  {"type":"ride_update","rideId":"..."}     something changed on your ride
 *   server -> client  {"type":"requests_changed"}               drivers: the open-requests list changed
 *
 * Messages are only nudges. The app reacts by fetching the fresh state over the normal HTTP API,
 * so a missed message can never leave the app with wrong data.
 */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 16 * 1024;
const MAX_CONNS_PER_USER = 5;
const MAX_CONNS_TOTAL = 5000;

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Returns null when more bytes are needed, { error } for a protocol violation, or the parsed frame. */
function parseFrame(buf) {
  if (buf.length < 2) return null;
  const fin = (buf[0] & 0x80) !== 0;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const big = buf.readBigUInt64BE(2);
    if (big > BigInt(MAX_PAYLOAD)) return { error: 1009 };
    len = Number(big);
    offset = 10;
  }
  if (len > MAX_PAYLOAD) return { error: 1009 };
  if (!masked) return { error: 1002 }; // browsers and clients must always mask
  if (buf.length < offset + 4 + len) return null;
  const mask = buf.subarray(offset, offset + 4);
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) payload[i] = buf[offset + 4 + i] ^ mask[i % 4];
  return { fin, opcode, payload, consumed: offset + 4 + len };
}

/**
 * @param {object} options
 * @param {(token: string) => string|null} options.authenticate  returns the user id for a valid token
 */
function createRealtime({ authenticate, idleMs = 75 * 1000, authMs = 5000 } = {}) {
  const byUser = new Map(); // userId -> Set<conn>
  const all = new Set();

  function write(conn, frame) {
    if (conn.closed || conn.socket.destroyed) return false;
    try {
      conn.socket.write(frame);
      return true;
    } catch {
      return false;
    }
  }

  function cleanup(conn) {
    clearTimeout(conn.authTimer);
    clearInterval(conn.idleTimer);
    all.delete(conn);
    if (conn.userId) {
      const set = byUser.get(conn.userId);
      if (set) {
        set.delete(conn);
        if (!set.size) byUser.delete(conn.userId);
      }
    }
  }

  function close(conn, code = 1000, reason = '') {
    if (conn.closed) return;
    const body = Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason.slice(0, 100))]);
    write(conn, encodeFrame(0x8, body));
    conn.closed = true;
    cleanup(conn);
    conn.socket.end();
    const killer = setTimeout(() => conn.socket.destroy(), 1000);
    killer.unref();
  }

  function sendJson(conn, obj) {
    return write(conn, encodeFrame(0x1, Buffer.from(JSON.stringify(obj))));
  }

  function onMessage(conn, text) {
    // Flood protection: at most 30 messages per 10 seconds.
    const now = Date.now();
    conn.times = conn.times.filter((t) => now - t < 10000);
    conn.times.push(now);
    if (conn.times.length > 30) return close(conn, 1008, 'too many messages');

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!msg || typeof msg !== 'object') return undefined;

    if (msg.type === 'auth' && !conn.userId) {
      const userId = typeof msg.token === 'string' ? authenticate(msg.token) : null;
      if (!userId) return close(conn, 4401, 'unauthorized');
      const set = byUser.get(userId) || new Set();
      if (set.size >= MAX_CONNS_PER_USER) return close(conn, 4429, 'too many connections');
      conn.userId = userId;
      set.add(conn);
      byUser.set(userId, set);
      clearTimeout(conn.authTimer);
      sendJson(conn, { type: 'ready' });
    } else if (msg.type === 'ping' && conn.userId) {
      sendJson(conn, { type: 'pong' });
    }
    return undefined;
  }

  function onFrame(conn, f) {
    switch (f.opcode) {
      case 0x8: // close
        return close(conn, 1000);
      case 0x9: // ping
        return write(conn, encodeFrame(0xa, f.payload.subarray(0, 125)));
      case 0xa: // pong
        return undefined;
      case 0x1: // text
      case 0x0: {
        // text or continuation
        if (f.opcode === 0x1) conn.frag = [];
        if (!conn.frag) return close(conn, 1002, 'unexpected continuation');
        conn.frag.push(f.payload);
        if (conn.frag.reduce((n, b) => n + b.length, 0) > MAX_PAYLOAD) return close(conn, 1009, 'too big');
        if (f.fin) {
          const text = Buffer.concat(conn.frag).toString('utf8');
          conn.frag = null;
          onMessage(conn, text);
        }
        return undefined;
      }
      default:
        return close(conn, 1003, 'text only');
    }
  }

  function onData(conn, chunk) {
    conn.lastSeen = Date.now();
    conn.buf = Buffer.concat([conn.buf, chunk]);
    if (conn.buf.length > MAX_PAYLOAD * 2) return close(conn, 1009, 'too big');
    while (!conn.closed) {
      const frame = parseFrame(conn.buf);
      if (!frame) break;
      if (frame.error) return close(conn, frame.error, 'protocol error');
      conn.buf = conn.buf.subarray(frame.consumed);
      onFrame(conn, frame);
    }
    return undefined;
  }

  /** Hook this to the http server's 'upgrade' event. Only /ws is served. */
  function handleUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    const path = new URL(req.url, 'http://localhost').pathname;
    const isUpgrade = String(req.headers.upgrade || '').toLowerCase() === 'websocket';
    if (path !== '/ws' || !isUpgrade || !key || req.headers['sec-websocket-version'] !== '13') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (all.size >= MAX_CONNS_TOTAL) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n')
    );
    socket.setNoDelay(true);

    const conn = { socket, userId: null, buf: Buffer.alloc(0), frag: null, closed: false, lastSeen: Date.now(), times: [] };
    all.add(conn);
    conn.authTimer = setTimeout(() => close(conn, 4408, 'auth timeout'), authMs);
    conn.authTimer.unref();
    conn.idleTimer = setInterval(() => {
      if (Date.now() - conn.lastSeen > idleMs) close(conn, 4408, 'idle');
    }, Math.max(25, Math.min(idleMs / 2, 10000)));
    conn.idleTimer.unref();

    socket.on('data', (chunk) => onData(conn, chunk));
    socket.on('close', () => {
      conn.closed = true;
      cleanup(conn);
    });
    socket.on('error', () => socket.destroy());
  }

  /** Sends a message to every open connection of a user. Returns how many received it. */
  function sendToUser(userId, obj) {
    const set = byUser.get(userId);
    if (!set) return 0;
    const frame = encodeFrame(0x1, Buffer.from(JSON.stringify(obj)));
    let sent = 0;
    for (const conn of set) if (write(conn, frame)) sent += 1;
    return sent;
  }

  const isOnline = (userId) => byUser.has(userId);

  function closeAll() {
    for (const conn of [...all]) close(conn, 1001, 'server shutting down');
  }

  return { handleUpgrade, sendToUser, isOnline, closeAll, get connections() { return all.size; } };
}

module.exports = { createRealtime, encodeFrame, parseFrame };
