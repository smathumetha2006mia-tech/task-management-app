'use strict';

const crypto = require('node:crypto');
const { extractToken, verifyToken } = require('./auth');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MB

function encodeFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const len = data.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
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

  return Buffer.concat([header, data]);
}

function rejectUpgrade(socket, statusCode, message) {
  socket.write(
    `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`
  );
  socket.destroy();
}

class WebSocketHub {
  constructor(store) {
    this.store = store;
    this.clients = new Set();
    this.heartbeatTimer = setInterval(() => this.pingAll(), 30000);
    this.heartbeatTimer.unref();
  }

  handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }

    if (url.pathname !== '/ws') {
      return rejectUpgrade(socket, 404, 'Not Found');
    }

    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    if (upgrade !== 'websocket' || !key) {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }

    const token = extractToken(req, url.searchParams);
    const payload = verifyToken(token);
    if (!payload) {
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    const user = this.store.findUserById(payload.sub);
    if (!user) {
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    const accept = crypto
      .createHash('sha1')
      .update(`${key}${WS_GUID}`)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );

    socket.setNoDelay(true);

    const client = {
      id: `ws_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      role: user.role,
      socket,
      isAlive: true,
      buffer: Buffer.alloc(0),
      fragments: [],
      fragmentOpcode: null,
      closed: false,
    };

    this.clients.add(client);

    socket.on('data', (chunk) => this.handleData(client, chunk));
    socket.on('close', () => this.removeClient(client));
    socket.on('error', () => this.removeClient(client));

    if (head && head.length > 0) {
      this.handleData(client, head);
    }

    this.send(client, {
      type: 'connected',
      clientId: client.id,
      timestamp: new Date().toISOString(),
    });
    this.broadcastPresence();
  }

  handleData(client, chunk) {
    client.buffer = Buffer.concat([client.buffer, chunk]);

    while (client.buffer.length >= 2) {
      const byte0 = client.buffer[0];
      const byte1 = client.buffer[1];
      const fin = (byte0 & 0x80) !== 0;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        const bigLen = client.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          return this.closeClient(client, 1009);
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        return this.closeClient(client, 1009);
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (client.buffer.length < totalLen) return;

      const maskKey = masked ? client.buffer.subarray(offset, offset + 4) : null;
      const rawPayload = client.buffer.subarray(offset + maskLen, totalLen);
      client.buffer = client.buffer.subarray(totalLen);

      const data = Buffer.alloc(payloadLen);
      if (masked && maskKey) {
        for (let i = 0; i < payloadLen; i += 1) {
          data[i] = rawPayload[i] ^ maskKey[i % 4];
        }
      } else {
        rawPayload.copy(data);
      }

      this.handleFrame(client, fin, opcode, data);
    }
  }

  handleFrame(client, fin, opcode, data) {
    client.isAlive = true;

    if (opcode === 0x8) {
      // Close frame
      this.closeClient(client, 1000);
      return;
    }

    if (opcode === 0x9) {
      // Ping -> Pong
      this.sendRaw(client, encodeFrame(data, 0xA));
      return;
    }

    if (opcode === 0xA) {
      // Pong
      return;
    }

    if (opcode === 0x1 || opcode === 0x0) {
      if (opcode === 0x1) {
        client.fragmentOpcode = 0x1;
        client.fragments = [data];
      } else if (client.fragmentOpcode === 0x1) {
        client.fragments.push(data);
      }

      if (fin && client.fragmentOpcode === 0x1) {
        const message = Buffer.concat(client.fragments).toString('utf8');
        client.fragments = [];
        client.fragmentOpcode = null;
        this.handleClientMessage(client, message);
      }
    }
  }

  handleClientMessage(client, rawMessage) {
    let msg;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      return;
    }
    if (msg && msg.type === 'ping') {
      this.send(client, { type: 'pong', timestamp: new Date().toISOString() });
    }
  }

  sendRaw(client, frame) {
    if (client.closed || client.socket.destroyed) return;
    try {
      client.socket.write(frame);
    } catch {
      this.removeClient(client);
    }
  }

  send(client, payload) {
    this.sendRaw(client, encodeFrame(JSON.stringify(payload), 0x1));
  }

  closeClient(client, code = 1000) {
    if (client.closed) return;
    client.closed = true;
    try {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      client.socket.end(encodeFrame(payload, 0x8));
    } catch {
      client.socket.destroy();
    }
    this.removeClient(client);
  }

  removeClient(client) {
    const existed = this.clients.delete(client);
    client.closed = true;
    if (existed) {
      this.broadcastPresence();
    }
  }

  pingAll() {
    for (const client of Array.from(this.clients)) {
      if (!client.isAlive) {
        this.removeClient(client);
        client.socket.destroy();
        continue;
      }
      client.isAlive = false;
      this.sendRaw(client, encodeFrame(Buffer.alloc(0), 0x9));
    }
  }

  broadcastPresence() {
    const totalConnections = this.clients.size;
    const perUser = new Map();
    for (const client of this.clients) {
      perUser.set(client.userId, (perUser.get(client.userId) || 0) + 1);
    }

    for (const client of this.clients) {
      const count =
        client.role === 'admin'
          ? totalConnections
          : perUser.get(client.userId) || 1;
      this.send(client, {
        type: 'presence:update',
        onlineSessions: count,
      });
    }
  }

  broadcastTaskEvent(eventType, task, actorId) {
    const message = {
      type: eventType,
      task,
      taskId: task.id,
      actorId,
      timestamp: new Date().toISOString(),
    };

    for (const client of this.clients) {
      // Strict authorization: only the task owner and admins receive task events
      if (client.userId === task.ownerId || client.role === 'admin') {
        this.send(client, message);
      }
    }
  }

  close() {
    clearInterval(this.heartbeatTimer);
    for (const client of Array.from(this.clients)) {
      this.closeClient(client, 1001);
    }
  }
}

module.exports = { WebSocketHub };
