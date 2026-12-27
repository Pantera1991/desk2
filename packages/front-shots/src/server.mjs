// Gives the built page to the browser. It listens only on this computer.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".json": "application/json", ".wasm": "application/wasm",
};

export async function serve(dir) {
  const files = new Map();
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (name === "/blank") { res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>"); return; }
    const file = path.join(dir, path.normalize(name));
    if (!file.startsWith(dir + path.sep)) { res.writeHead(403).end(); return; }
    let body = files.get(file);
    if (body === undefined) {
      try { body = fs.readFileSync(file); } catch { body = null; }
      files.set(file, body);
    }
    if (!body) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "public, max-age=86400" }).end(body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
