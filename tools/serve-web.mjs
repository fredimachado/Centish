// Serves the web build (.soundor/dist/web) as a static site: a file, or a
// folder's index.html, else 404. For the browser tests and to open a build by
// hand. A base path serves it below one, as GitHub Pages does.
//
//   node tools/serve-web.mjs [port] [base]     e.g. node tools/serve-web.mjs 4174 /Centish/
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../.soundor/dist/web/', import.meta.url)));
const port = Number(process.argv[2] ?? 4174);
const base = `/${(process.argv[3] ?? '/').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function file(path) {
  try {
    const stats = statSync(path);
    if (stats.isFile()) return path;
    if (stats.isDirectory()) return file(join(path, 'index.html'));
  } catch {
    // Not there.
  }
  return undefined;
}

createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  const inside = pathname.startsWith(base) || `${pathname}/` === base;
  // normalize() resolves `..` before the join, so nothing outside the root.
  const found = inside && file(join(root, normalize(pathname.slice(base.length - 1))));
  if (!found || !resolve(found).startsWith(root)) {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  response.writeHead(200, { 'content-type': types[extname(found)] ?? 'application/octet-stream' });
  createReadStream(found).pipe(response);
}).listen(port, () => console.log(`Serving .soundor/dist/web on http://localhost:${port}${base}`));
