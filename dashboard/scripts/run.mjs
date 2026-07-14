// Builds the dashboard SPA + server, starts the server, and opens the
// browser. No heavy "open" dependency — just shells out to the platform's
// native opener.

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function run(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

console.log("Building dashboard...");
run("npx", ["vite", "build"]);
run("npx", ["tsc", "-p", "tsconfig.server.json"]);

const port = process.env.PORT || "4173";
const serverEntry = path.join(root, "dist-server", "server", "index.js");

const child = spawn(process.execPath, [serverEntry], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, PORT: port },
});

const url = `http://localhost:${port}`;
setTimeout(() => {
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    spawn(opener, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).unref();
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}, 800);

child.on("exit", (code) => process.exit(code ?? 0));
