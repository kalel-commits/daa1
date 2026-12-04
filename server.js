'use strict';

const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { randomInt } = require('node:crypto');
const levels = require('./public/levels.json');
const solveApi = require('./api/solve');

const root = path.join(__dirname, 'public');
const rooms = new Map();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.cpp': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4096) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function getRoom(code) {
  const room = rooms.get(code);
  if (room && Date.now() - room.createdAt > 6 * 60 * 60 * 1000) {
    rooms.delete(code);
    return null;
  }
  return room;
}

function roomStatus(room) {
  return { levelId: room.levelId, joined: room.joined, winner: room.winner };
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/solve') {
    const body = req.method === 'POST' ? await readBody(req) : undefined;
    const query = Object.fromEntries(url.searchParams);
    let statusCode = 200;
    const apiResponse = {
      setHeader: (name, value) => res.setHeader(name, value),
      status(code) {
        statusCode = code;
        return this;
      },
      json(value) {
        send(res, statusCode, value);
      }
    };
    return solveApi({ method: req.method, body, query }, apiResponse);
  }

  if (req.method === 'POST' && url.pathname === '/api/race/create') {
    const body = await readBody(req);
    const levelId = Number(body.levelId);
    if (!levels.some(level => level.id === levelId)) {
      return send(res, 400, { error: 'Invalid level' });
    }
    const code = createCode();
    rooms.set(code, { createdAt: Date.now(), levelId, joined: false, winner: null });
    return send(res, 201, { code, player: 1, levelId });
  }

  if (req.method === 'POST' && url.pathname === '/api/race/join') {
    const body = await readBody(req);
    const code = String(body.code || '').trim().toUpperCase();
    const room = getRoom(code);
    if (!room) return send(res, 404, { error: 'Room not found or expired' });
    if (room.joined) return send(res, 409, { error: 'Room already has two players' });
    room.joined = true;
    return send(res, 200, { code, player: 2, levelId: room.levelId });
  }

  const match = url.pathname.match(/^\/api\/race\/([A-Z0-9]{5})(?:\/(finish))?$/i);
  if (match) {
    const code = match[1].toUpperCase();
    const room = getRoom(code);
    if (!room) return send(res, 404, { error: 'Room not found or expired' });
    if (req.method === 'GET' && !match[2]) return send(res, 200, roomStatus(room));
    if (req.method === 'POST' && match[2]) {
      const body = await readBody(req);
      if (!room.joined) return send(res, 409, { error: 'Waiting for Player 2 to join' });
      if (![1, 2].includes(Number(body.player))) return send(res, 400, { error: 'Invalid player' });
      if (!room.winner) room.winner = Number(body.player);
      return send(res, 200, roomStatus(room));
    }
  }

  return send(res, 404, { error: 'API route not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (error) {
      if (!res.headersSent) send(res, 400, { error: error.message });
    }
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end('Invalid path');
    return;
  }
  const requested = path.resolve(root, '.' + pathname);
  if (requested !== root && !requested.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const file = path.join(requested, pathname.endsWith('/') ? 'index.html' : '');
  const target = pathname.endsWith('/') ? file : requested;
  fs.readFile(target, (error, content) => {
    if (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end('File unavailable');
      return;
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(target)] || 'application/octet-stream' });
    res.end(content);
  });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => {
  console.log('Sokoban server is running:');
  console.log('  This laptop: http://localhost:' + port);
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const address of interfaces || []) {
      if (address.family === 'IPv4' && !address.internal) {
        console.log('  Same Wi-Fi devices: http://' + address.address + ':' + port);
      }
    }
  }
});
