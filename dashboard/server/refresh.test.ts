// @vitest-environment node
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createRefreshRunner } from "./refresh.js";

/**
 * A minimal fake ChildProcess: an EventEmitter with a `.stdout` that is
 * itself an EventEmitter (so `.on("data", ...)` works), enough to satisfy
 * the subset of the node:child_process ChildProcess API refresh.ts uses.
 */
function makeFakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: ReturnType<typeof vi.fn> };
  child.stdout = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

function emitLines(child: ReturnType<typeof makeFakeChild>, lines: string[]) {
  child.stdout.emit("data", Buffer.from(lines.map((l) => l + "\n").join("")));
}

describe("createRefreshRunner", () => {
  it("reports idle before any refresh has been triggered", () => {
    const spawn = vi.fn();
    const runner = createRefreshRunner({ spawn: spawn as any });
    expect(runner.getStatus()).toEqual({ status: "idle" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("start() returns 'running' immediately without waiting for the child to finish", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const repoRoot = "/repo/root";
    const runner = createRefreshRunner({ spawn: spawn as any, repoRoot });

    const result = runner.start();

    expect(result).toEqual({ status: "running" });
    expect(runner.getStatus()).toEqual({ status: "running" });
    expect(spawn).toHaveBeenCalledTimes(1);
    // The command spawned should invoke the sync engine directly.
    const [cmd, args, opts] = spawn.mock.calls[0] as [string, string[], { cwd: string }];
    expect(cmd).toBe("bash");
    expect(args).toEqual(["sync/run-sync.sh"]);
    expect(opts.cwd).toBe(repoRoot);
  });

  it("a second start() while running does not spawn a second child (R11)", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    const first = runner.start();
    const second = runner.start();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).toEqual({ status: "running" });
  });

  it("transitions to done with files on a success protocol line + exit 0", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    emitLines(child, [
      "Chrome launched on debug port 1234 (headless).",
      "Fetch complete. 2 files landed in data/:",
      JSON.stringify({ result: "success", files: ["a.csv", "b.csv"] }),
    ]);
    child.emit("exit", 0);

    expect(runner.getStatus()).toEqual({ status: "done", files: ["a.csv", "b.csv"] });
  });

  it("transitions to error(session-expired) on the matching protocol line", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    emitLines(child, [
      "Re-login needed — run setup.",
      JSON.stringify({ result: "error", kind: "session-expired", message: "Session expired." }),
    ]);
    child.emit("exit", 2);

    expect(runner.getStatus()).toEqual({
      status: "error",
      kind: "session-expired",
      message: "Session expired.",
    });
  });

  it("ignores unrecognized JSON-shaped lines before the real terminal line", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    emitLines(child, [
      JSON.stringify({ phase: "progress" }), // forward-compat: not a terminal line
      JSON.stringify({ result: "success", files: ["c.csv"] }),
    ]);
    child.emit("exit", 0);

    expect(runner.getStatus()).toEqual({ status: "done", files: ["c.csv"] });
  });

  it("resolves to error(transient) when the child exits nonzero with no matching JSON line", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    emitLines(child, ["garbage output, not JSON", "still not JSON"]);
    child.emit("exit", 1);

    const status = runner.getStatus();
    expect(status.status).toBe("error");
    expect((status as any).kind).toBe("transient");
  });

  it("resolves to error(transient) when the child emits nothing at all and exits nonzero", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    child.emit("exit", 1);

    expect(runner.getStatus()).toEqual({
      status: "error",
      kind: "transient",
      message: "Sync process exited with code 1 without a result.",
    });
  });

  it("resolves to error(transient) when the child process errors (fails to launch)", () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    child.emit("error", new Error("ENOENT"));

    const status = runner.getStatus();
    expect(status.status).toBe("error");
    expect((status as any).kind).toBe("transient");
  });

  it("kills a hung child and resolves to error(transient) once childTimeoutMs elapses, instead of staying 'running' forever", () => {
    vi.useFakeTimers();
    try {
      const child = makeFakeChild();
      const spawn = vi.fn().mockReturnValue(child);
      const runner = createRefreshRunner({ spawn: spawn as any, childTimeoutMs: 1_000 });

      runner.start();
      expect(runner.getStatus()).toEqual({ status: "running" });

      vi.advanceTimersByTime(1_000);

      const status = runner.getStatus();
      expect(status.status).toBe("error");
      expect((status as any).kind).toBe("transient");
      expect(child.kill).toHaveBeenCalled();

      // A late exit/data event after the timeout must not overwrite the
      // already-settled timeout status.
      child.emit("exit", 0);
      expect(runner.getStatus()).toEqual(status);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows a new run to start after a prior run finished (done/error is not in-flight)", () => {
    const child1 = makeFakeChild();
    const child2 = makeFakeChild();
    const spawn = vi.fn().mockReturnValueOnce(child1).mockReturnValueOnce(child2);
    const runner = createRefreshRunner({ spawn: spawn as any });

    runner.start();
    emitLines(child1, [JSON.stringify({ result: "success", files: ["a.csv"] })]);
    child1.emit("exit", 0);
    expect(runner.getStatus()).toEqual({ status: "done", files: ["a.csv"] });

    runner.start();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(runner.getStatus()).toEqual({ status: "running" });
  });
});
