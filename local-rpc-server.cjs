const http = require('node:http');

const PORTS = [6463, 6464, 6465];
const ACTIVITY_TIMEOUT_MS = 120000;

let server = null;
let boundPort = null;
let enabled = false;
let expireTimer = null;
let onActivity = () => {};

function resetExpireTimer() {
  if (expireTimer) {
    clearTimeout(expireTimer);
    expireTimer = null;
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function parseActivityBody(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || raw.game_name || raw.game_id || '').trim().slice(0, 100);
  if (!name) return null;

  const details = typeof raw.details === 'string' ? raw.details.trim().slice(0, 120) : '';
  let state = typeof raw.state === 'string' ? raw.state.trim().slice(0, 120) : '';

  const pSize = Number(raw.party_size);
  const pMax = Number(raw.party_max);
  if (Number.isFinite(pSize) && Number.isFinite(pMax) && pMax > 0) {
    const partyText = `(${Math.round(pSize)} из ${Math.round(pMax)})`;
    state = state ? `${state} ${partyText}` : `В группе ${partyText}`;
  }

  let iconUrl = null;
  if (typeof raw.icon_url === 'string' && /^https:\/\//i.test(raw.icon_url.trim())) {
    iconUrl = raw.icon_url.trim().slice(0, 300);
  }

  let startedAt = Date.now();
  if (Number.isFinite(Number(raw.started_at)) && Number(raw.started_at) > 0) {
    const ts = Number(raw.started_at);
    startedAt = ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
  }

  return {
    name,
    details: details || null,
    state: state || null,
    steamAppId: Number.isInteger(Number(raw.steam_app_id)) && Number(raw.steam_app_id) > 0 ? Number(raw.steam_app_id) : null,
    iconUrl,
    startedAt,
    source: 'rpc'
  };
}

function handleRequest(req, res) {
  // Reject requests coming from web pages in browsers (CORS/Origin protection)
  if (req.headers.origin) {
    sendJson(res, 403, { ok: false, error: 'Browser origins are not allowed' });
    return;
  }

  const url = (req.url || '').split('?')[0];

  if (req.method === 'GET' && url === '/v1/health') {
    sendJson(res, 200, { ok: true, app: 'Disalive', port: boundPort });
    return;
  }

  if (req.method === 'DELETE' && url === '/v1/activity') {
    resetExpireTimer();
    onActivity(null);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && url === '/v1/activity') {
    let body = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (body.length + chunk.length > 16384) {
        tooLarge = true;
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (tooLarge) {
        sendJson(res, 413, { ok: false, error: 'Payload too large' });
        return;
      }
      try {
        const json = body ? JSON.parse(body) : null;
        if (!json || json.clear === true) {
          resetExpireTimer();
          onActivity(null);
          sendJson(res, 200, { ok: true, activity: null });
          return;
        }
        const parsed = parseActivityBody(json);
        if (!parsed) {
          sendJson(res, 400, { ok: false, error: 'Missing required "name" field' });
          return;
        }
        resetExpireTimer();
        expireTimer = setTimeout(() => {
          expireTimer = null;
          onActivity(null);
        }, ACTIVITY_TIMEOUT_MS);
        onActivity(parsed);
        sendJson(res, 200, { ok: true, activity: parsed });
      } catch (_) {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
}

function tryListen(portIndex = 0) {
  if (!enabled || server || portIndex >= PORTS.length) return;
  const port = PORTS[portIndex];
  const srv = http.createServer(handleRequest);
  srv.on('error', (err) => {
    if (server === srv) server = null;
    try { srv.close(); } catch (_) {}
    if (err?.code === 'EADDRINUSE') {
      tryListen(portIndex + 1);
    }
  });
  srv.listen(port, '127.0.0.1', () => {
    server = srv;
    boundPort = port;
  });
}

function stop() {
  resetExpireTimer();
  boundPort = null;
  if (server) {
    try { server.close(); } catch (_) {}
    server = null;
  }
  onActivity(null);
}

function configure(isEnabled, callback) {
  if (typeof callback === 'function') onActivity = callback;
  enabled = Boolean(isEnabled);
  if (!enabled) {
    stop();
  } else {
    tryListen(0);
  }
}

module.exports = {
  configure,
  stop
};
