import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const server = http.createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  if (pathname === "/config.js" && process.env.API_BASE_URL) {
    response.writeHead(200, {"Content-Type":"text/javascript; charset=utf-8"});
    response.end(`window.API_BASE_URL = ${JSON.stringify(process.env.API_BASE_URL)};`);
    return;
  }
  const file = resolve(root, requested);
  if (!file.startsWith(resolve(root))) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    response.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end("Not found");
  }
});

server.listen(Number(process.env.PORT) || 8080, "127.0.0.1", () => {
  console.log("Frontend available at http://localhost:8080");
});
