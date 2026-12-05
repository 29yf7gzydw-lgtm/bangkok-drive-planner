// Minimal static file server for the app (no dependencies).
//   node tests/static-server.mjs [port]      -> http://127.0.0.1:<port>/index.html (default 8080)
// Over http(s) the map uses the standard OpenStreetMap tiles (they need a Referer, which pages
// opened from disk via file:// never send). Used by tests/firefox-e2e.mjs and the VS Code
// "Firefox: serve on localhost" debug configuration.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

export function createStaticServer(root = ROOT) {
  return http.createServer((req, res) => {
    let rel;
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '');
    } catch (_) {
      res.writeHead(400);
      res.end();
      return;
    }
    const file = path.resolve(root, rel || 'index.html');
    // Stay inside the project folder
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.argv[2]) || 8080;
  createStaticServer().listen(port, '127.0.0.1', () => {
    console.log('Serving ' + ROOT + ' at http://127.0.0.1:' + port + '/index.html');
  });
}
