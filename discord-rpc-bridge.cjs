const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

function getPipePath() {
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\discord-ipc-0';
  }
  const baseDir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || os.tmpdir();
  return path.join(baseDir, 'discord-ipc-0');
}

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

let server = null;
let enabled = false;
let retryTimer = null;
let onActivity = () => {};
const clients = new Set();

function encodeFrame(opcode, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode, 0);
  header.writeUInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

function formatDiscordActivity(raw, pid) {
  if (!raw || typeof raw !== 'object') return null;

  const details = typeof raw.details === 'string' ? raw.details.trim().slice(0, 120) : '';
  let state = typeof raw.state === 'string' ? raw.state.trim().slice(0, 120) : '';

  if (raw.party && Array.isArray(raw.party.size) && raw.party.size.length === 2) {
    const cur = Number(raw.party.size[0]);
    const max = Number(raw.party.size[1]);
    if (Number.isFinite(cur) && Number.isFinite(max) && max > 0) {
      const partyText = `(${cur} из ${max})`;
      state = state ? `${state} ${partyText}` : `В группе ${partyText}`;
    }
  }

  let startedAt = null;
  if (raw.timestamps && Number.isFinite(Number(raw.timestamps.start))) {
    const ts = Number(raw.timestamps.start);
    // Discord sends seconds or milliseconds depending on SDK version
    startedAt = ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
  }

  if (!details && !state && !startedAt) return null;

  return {
    pid: Number(pid) || null,
    details: details || null,
    state: state || null,
    startedAt
  };
}

function handleSocket(socket) {
  clients.add(socket);
  let buf = Buffer.alloc(0);
  let hasActivePresence = false;

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const opcode = buf.readUInt32LE(0);
      const length = buf.readUInt32LE(4);
      if (length > 1024 * 256) {
        socket.destroy();
        return;
      }
      if (buf.length < 8 + length) break;

      const body = buf.subarray(8, 8 + length).toString('utf8');
      buf = buf.subarray(8 + length);

      let data = null;
      try {
        data = JSON.parse(body);
      } catch (_) {
        continue;
      }

      if (opcode === OP_HANDSHAKE) {
        socket.write(encodeFrame(OP_FRAME, {
          cmd: 'DISPATCH',
          data: {
            v: 1,
            config: {
              cdn_host: 'cdn.discordapp.com',
              api_endpoint: '//discord.com/api',
              environment: 'production'
            },
            user: {
              id: '0',
              username: 'disalive',
              discriminator: '0',
              avatar: null,
              bot: false,
              flags: 0,
              premium_type: 0
            }
          },
          evt: 'READY',
          nonce: null
        }));
      } else if (opcode === OP_PING) {
        socket.write(encodeFrame(OP_PONG, data || {}));
      } else if (opcode === OP_CLOSE) {
        socket.end();
      } else if (opcode === OP_FRAME && data?.cmd === 'SET_ACTIVITY') {
        const parsed = formatDiscordActivity(data?.args?.activity, data?.args?.pid);
        hasActivePresence = Boolean(parsed);
        onActivity(parsed);
        socket.write(encodeFrame(OP_FRAME, {
          cmd: 'SET_ACTIVITY',
          data: data?.args?.activity || null,
          evt: null,
          nonce: data?.nonce ?? null
        }));
      } else if (opcode === OP_FRAME && data?.cmd) {
        socket.write(encodeFrame(OP_FRAME, {
          cmd: data.cmd,
          data: {},
          evt: null,
          nonce: data?.nonce ?? null
        }));
      }
    }
  });

  const cleanup = () => {
    clients.delete(socket);
    if (hasActivePresence) {
      hasActivePresence = false;
      onActivity(null);
    }
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

function startListening() {
  if (!enabled || server || (process.platform !== 'win32' && process.platform !== 'darwin')) return;

  const pipePath = getPipePath();
  const srv = net.createServer(handleSocket);
  srv.on('error', (err) => {
    if (server === srv) server = null;
    try { srv.close(); } catch (_) {}
    // EADDRINUSE means Discord itself is running and owns discord-ipc-0; retry later quietly.
    if (enabled && !retryTimer && err?.code === 'EADDRINUSE') {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        startListening();
      }, 30000);
    }
  });

  srv.listen(pipePath, () => {
    server = srv;
  });
}

function stop() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  for (const sock of clients) {
    try { sock.destroy(); } catch (_) {}
  }
  clients.clear();
  if (server) {
    try { server.close(); } catch (_) {}
    server = null;
    if (process.platform === 'darwin') {
      try { fs.unlinkSync(getPipePath()); } catch (_) {}
    }
  }
  onActivity(null);
}

function configure(isEnabled, callback) {
  if (typeof callback === 'function') onActivity = callback;
  enabled = Boolean(isEnabled);
  if (!enabled) {
    stop();
  } else {
    startListening();
  }
}

module.exports = {
  configure,
  stop
};
