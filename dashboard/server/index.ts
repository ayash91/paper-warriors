import { serve } from "@hono/node-server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";

import { createApi } from "./api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Compiled layout is dashboard/dist-server/server/index.js, so three levels
// up is the repo root (dashboard/dist-server/server -> dashboard/dist-server
// -> dashboard -> repo root).
const REPO_ROOT = path.resolve(__dirname, "../../..");
const DATA_DIR = process.env.DATA_DIR ?? path.join(REPO_ROOT, "data");
const DIST_DIR = process.env.DIST_DIR ?? path.resolve(__dirname, "../../dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function createApp() {
  const app = new Hono();

  app.route("/api", createApi({ dataDir: DATA_DIR }));

  app.get("*", async (c) => {
    const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
    const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
    let filePath = path.join(DIST_DIR, safePath);

    try {
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath);
      return new Response(new Uint8Array(data), {
        headers: { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" },
      });
    } catch {
      // SPA fallback for client-side routes.
      try {
        const data = await fs.readFile(path.join(DIST_DIR, "index.html"));
        return new Response(new Uint8Array(data), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      } catch {
        return c.text("Not found", 404);
      }
    }
  });

  return app;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const app = createApp();
  const parsedPort = Number(process.env.PORT);
  const port = process.env.PORT !== undefined && Number.isFinite(parsedPort) ? parsedPort : 4173;
  serve({ fetch: app.fetch, port }, (info) => {
    // eslint-disable-next-line no-console
    console.log(`Paper Trading Analytics dashboard running at http://localhost:${info.port}`);
  });
}
