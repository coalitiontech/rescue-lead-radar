// Lead Radar server: static dashboard + JSON API (serves the saved snapshot; run `npm run snapshot` to pull new data). Zero framework, Node >= 20.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { refresh, getState } from './src/engine.js';
import { handle } from './src/api.js';
import { log } from './src/util.js';


const PORT = Number(process.env.PORT || 5173);
const PUB = path.resolve('public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const send = (res, code, body, type = 'application/json') => {
  let buf = type === 'application/json' ? Buffer.from(JSON.stringify(body)) : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  if (buf.length > 1024 && /gzip/.test(res.req?.headers['accept-encoding'] || '') && !/image/.test(type)) {
    buf = zlib.gzipSync(buf, { level: 6 }); headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = buf.length;
  res.writeHead(code, headers);
  res.end(buf);
};
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p === '/api/health') return send(res, 200, { ok: true, refreshedAt: getState().refreshedAt });
  // Optional shared password (HTTP Basic auth): set DASHBOARD_PASSWORD to turn it on.
  if (process.env.DASHBOARD_PASSWORD) {
    const [, b64] = (req.headers.authorization || '').split(' ');
    const pass = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
    if (pass !== process.env.DASHBOARD_PASSWORD) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Lead Radar"' });
      return res.end('Password required');
    }
  }
  try {
    if (p.startsWith('/api/')) {
      const r = await handle(req.method, req.url, req.method === 'POST' ? await readBody(req) : '');
      if (r) {
        if (r.filename) res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
        return send(res, r.status, r.body, r.type);
      }
    }
    // static
    const file = path.join(PUB, p === '/' ? 'index.html' : path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (file.startsWith(PUB) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    log('error', p, e.stack);
    send(res, 500, { error: e.message });
  }
});

if (process.argv.includes('--refresh-only')) {
  await refresh();
  process.exit(0);
}
server.listen(PORT, () => {
  log(`Lead Radar running at http://localhost:${PORT}`);
});
