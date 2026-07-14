// In-memory job runner that spawns sync/run-sync.sh (the agent-browser
// replay orchestrator — see sync/run-sync.sh) and tracks its lifecycle so
// the dashboard can offer a "refresh" button without holding a request open
// for the whole run.
//
// Design notes:
//  - Single in-memory status per process (KTD5) — this is a personal local
//    tool, not a clustered service, so a module/instance-level variable is
//    enough. No DB, no locking beyond a plain in-memory flag.
//  - `spawn` is injectable so tests can simulate the child process's stdout
//    and exit behavior without launching a real browser.
//  - The child's stdout is read line-by-line. Only a line that parses as
//    JSON AND matches the `{result: "success"|"error", ...}` protocol shape
//    is treated as terminal; any other JSON-shaped or plain-text line is
//    ignored and reading continues. This keeps the reader forward-compatible
//    with intermediate progress lines run-sync.sh may emit before the
//    terminal line.
//  - Malformed/missing terminal output (child crashes, exits nonzero with no
//    matching JSON line, or fails to spawn at all) resolves to
//    `{status: "error", kind: "transient"}` rather than throwing/hanging.

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Walks up from this file looking for sync/run-sync.sh. A fixed "../.."
// offset broke once the compiled server moved to dashboard/dist-server/server
// (one directory deeper than the dashboard/server TS source), which made
// REPO_ROOT resolve to dashboard/ instead of the repo root — bash then
// couldn't find sync/run-sync.sh and exited 127. Walking up is agnostic to
// how many directories deep the running file happens to be.
function findRepoRoot(startDir: string): string {
  let dir = startDir;
  for (;;) {
    if (existsSync(path.join(dir, "sync", "run-sync.sh"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return startDir; // hit filesystem root; give up gracefully
    dir = parent;
  }
}

const REPO_ROOT = findRepoRoot(__dirname);

/** Mirrors the protocol kinds sync/run-sync.sh emits. */
export type ProtocolFailureKind = "session-expired" | "ui-changed" | "transient";

interface ProtocolSuccessLine {
  result: "success";
  files: string[];
}

interface ProtocolErrorLine {
  result: "error";
  kind: ProtocolFailureKind;
  step?: string;
  message: string;
}

type ProtocolResultLine = ProtocolSuccessLine | ProtocolErrorLine;

function isProtocolResultLine(value: unknown): value is ProtocolResultLine {
  if (typeof value !== "object" || value === null) return false;
  const result = (value as { result?: unknown }).result;
  if (result === "success") {
    return Array.isArray((value as { files?: unknown }).files);
  }
  if (result === "error") {
    const kind = (value as { kind?: unknown }).kind;
    return kind === "session-expired" || kind === "ui-changed" || kind === "transient";
  }
  return false;
}

/**
 * The exact status shapes consumed by the frontend (U6). `POST /refresh` and
 * `GET /refresh/status` both return one of these.
 */
export type RefreshStatus =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; files: string[] }
  | { status: "error"; kind: ProtocolFailureKind; message: string; step?: string };

export type SpawnFn = typeof nodeSpawn;

/**
 * Hard ceiling on one refresh run. Without this, a child that hangs (never
 * emits a terminal protocol line, never exits) leaves `status` stuck at
 * "running" forever — the in-memory single-flight guard (R11) would then
 * block every future refresh until the server is restarted.
 */
export const CHILD_TIMEOUT_MS = 20 * 60 * 1000;

export interface RefreshRunnerOptions {
  /** Injectable for tests; defaults to node:child_process's real `spawn`. */
  spawn?: SpawnFn;
  /** Working directory to spawn sync/run-sync.sh from; defaults to the repo root. */
  repoRoot?: string;
  /** Overrides CHILD_TIMEOUT_MS; injectable so tests don't wait 20 real minutes. */
  childTimeoutMs?: number;
}

export interface RefreshRunner {
  /**
   * Starts a refresh run unless one is already in flight (R11): if the
   * current status is "running", returns that status WITHOUT spawning a
   * second child process. Otherwise spawns sync/run-sync.sh, immediately
   * sets status to "running", and returns that — it does not wait for the
   * child to finish.
   */
  start(): RefreshStatus;
  getStatus(): RefreshStatus;
}

/**
 * Creates a job runner. Each call owns its own independent in-memory status
 * — callers (e.g. `createApi`) should create exactly one and reuse it across
 * requests to get the single-flight guarantee (R11).
 */
export function createRefreshRunner(options: RefreshRunnerOptions = {}): RefreshRunner {
  const spawnFn = options.spawn ?? nodeSpawn;
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const childTimeoutMs = options.childTimeoutMs ?? CHILD_TIMEOUT_MS;

  let status: RefreshStatus = { status: "idle" };

  function runChild(): void {
    const args = ["sync/run-sync.sh"];

    let child: ChildProcess;
    try {
      child = spawnFn("bash", args, { cwd: repoRoot });
    } catch {
      status = {
        status: "error",
        kind: "transient",
        message: "Failed to start the sync process.",
      };
      return;
    }

    let settled = false;
    let buffer = "";

    // Hard ceiling (CHILD_TIMEOUT_MS) so a hung child can't leave `status`
    // stuck at "running" forever — see that constant's doc comment. Cleared
    // in every settle path below so it never fires after a real completion.
    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill?.("SIGTERM");
      status = {
        status: "error",
        kind: "transient",
        message: "Sync process timed out without completing.",
      };
    }, childTimeoutMs);

    const handleLine = (line: string) => {
      if (settled) return; // Already settled (e.g. by the timeout above) — a late line must not overwrite it.
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return; // Not JSON-shaped output (a log line) — ignore and keep reading.
      }
      if (!isProtocolResultLine(parsed)) return; // JSON-shaped but not the terminal protocol line.

      settled = true;
      clearTimeout(timeoutTimer);
      if (parsed.result === "success") {
        status = { status: "done", files: parsed.files };
      } else {
        status = {
          status: "error",
          kind: parsed.kind,
          message: parsed.message,
          ...(parsed.step !== undefined ? { step: parsed.step } : {}),
        };
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    });

    child.on("error", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutTimer);
        status = {
          status: "error",
          kind: "transient",
          message: "Sync process failed to run.",
        };
      }
    });

    child.on("exit", (code) => {
      if (buffer.trim()) {
        handleLine(buffer);
        buffer = "";
      }
      if (!settled) {
        settled = true;
        clearTimeout(timeoutTimer);
        status = {
          status: "error",
          kind: "transient",
          message: `Sync process exited with code ${code ?? "unknown"} without a result.`,
        };
      }
    });
  }

  return {
    start(): RefreshStatus {
      if (status.status === "running") {
        return status;
      }
      status = { status: "running" };
      runChild();
      return status;
    },
    getStatus(): RefreshStatus {
      return status;
    },
  };
}
