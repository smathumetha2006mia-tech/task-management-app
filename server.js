'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./lib/config');
const { Store } = require('./lib/store');
const { WebSocketHub } = require('./lib/ws');
const { createApiRouter } = require('./lib/router');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function serveStaticFile(req, res, pathname) {
  let relativePath = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }

  const normalized = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(config.publicDir, normalized);

  if (!fullPath.startsWith(config.publicDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  let targetPath = fullPath;
  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    // SPA fallback for client routes
    if (!path.extname(pathname)) {
      targetPath = path.join(config.publicDir, 'index.html');
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(targetPath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': content.length,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') {
    return res.end();
  }
  res.end(content);
}

function createApp(options = {}) {
  const store = new Store(options.dbPath || config.dbPath);
  const wsHub = new WebSocketHub(store);
  const handleApi = createApiRouter(store, wsHub);

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'Invalid request URL.' }));
    }

    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStaticFile(req, res, url.pathname);
    }

    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Method not allowed.' }));
  });

  server.on('upgrade', (req, socket, head) => {
    wsHub.handleUpgrade(req, socket, head);
  });

  return { server, store, wsHub };
}

if (require.main === module) {
  const { server, wsHub } = createApp();
  server.listen(config.port, config.host, () => {
    console.log('');
    console.log('  TaskFlow is running!');
    console.log(`  Local:   http://localhost:${config.port}`);
    console.log('  WS:      ws://localhost:' + config.port + '/ws');
    console.log('');
    console.log('  Demo accounts:');
    console.log('    User:  alex@taskflow.dev  / DemoUser123!');
    console.log('    Admin: admin@taskflow.dev / AdminPass123!');
    console.log('');
  });

  const shutdown = () => {
    wsHub.close();
    server.closeAllConnections?.();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
