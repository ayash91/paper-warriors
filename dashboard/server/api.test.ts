// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "./api.js";
import { createRefreshRunner } from "./refresh.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_FIXTURES_DIR = path.resolve(__dirname, "../../paper_trading_data_TV");
const hasFixtures = existsSync(REAL_FIXTURES_DIR);

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dashboard-api-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function copyRealFixturesInto(dir: string): Promise<void> {
  const names = await fs.readdir(REAL_FIXTURES_DIR);
  for (const name of names) {
    const content = await fs.readFile(path.join(REAL_FIXTURES_DIR, name));
    await fs.writeFile(path.join(dir, name), content);
  }
}

function makeMultipartFile(filename: string, content: string): File {
  return new File([content], filename, { type: "text/csv" });
}

describe("GET /api/summary", () => {
  it.skipIf(!hasFixtures)("returns stats matching the U4 fixture truths for a fixture data dir", async () => {
    await copyRealFixturesInto(tmpDir);
    const app = createApi({ dataDir: tmpDir });
    const res = await app.request("/summary");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.stats.kpis.tradeCount).toBe(3);
    expect(body.stats.kpis.netPnl).toBeCloseTo(-532.8, 1);
    expect(body.stats.kpis.winRate).toBeCloseTo(1 / 3, 6);
    expect(body.closedTrades).toHaveLength(3);
    expect(body.openTrades).toHaveLength(0);
    expect(body.resetDetected).toBe(false);
  });

  it("returns valid empty-state JSON for an empty data folder", async () => {
    const app = createApi({ dataDir: tmpDir });
    const res = await app.request("/summary");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.stats.kpis.tradeCount).toBe(0);
    expect(body.stats.kpis.netPnl).toBe(0);
    expect(body.closedTrades).toEqual([]);
    expect(body.openTrades).toEqual([]);
  });

  it("detects a reset, archives the prior batch, and returns current-epoch-only stats", async () => {
    // Prior epoch: one order, balance starting from 100000 down a bit.
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-order-history-all-2026-01-01T00_00_00.000Z.csv"),
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
        "BINANCE:BTCUSDT,Buy,Market,1,,,100,Filled,1,2026-01-01 00:00:00,2026-01-01 00:00:00,OLD1,,,\n",
    );
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-balance-history-2026-01-01T00_00_00.000Z.csv"),
      "Time,Balance before,Balance after,Realized PnL (value),Realized PnL (currency),Action\n" +
        '2026-01-01 00:00:00,100000,99999,-1,USD,"Commission for: Enter position for symbol BINANCE:BTCUSDT at price 100 for 1 units"\n',
    );

    // New epoch: disjoint order ID, balance restarts at 100000.
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-order-history-all-2026-02-01T00_00_00.000Z.csv"),
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
        "BINANCE:BTCUSDT,Buy,Market,1,,,200,Filled,2,2026-02-01 00:00:00,2026-02-01 00:00:00,NEW1,,,\n",
    );
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-balance-history-2026-02-01T00_00_00.000Z.csv"),
      "Time,Balance before,Balance after,Realized PnL (value),Realized PnL (currency),Action\n" +
        '2026-02-01 00:00:00,100000,99998,-2,USD,"Commission for: Enter position for symbol BINANCE:BTCUSDT at price 200 for 1 units"\n',
    );

    const app = createApi({ dataDir: tmpDir });
    const res = await app.request("/summary");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.resetDetected).toBe(true);
    expect(body.archivedTo).not.toBeNull();

    // Prior epoch's files should have been moved out of the data dir.
    const remaining = await fs.readdir(tmpDir);
    expect(remaining.some((f) => f.includes("2026-01-01"))).toBe(false);
    expect(remaining.some((f) => f.includes("2026-02-01"))).toBe(true);

    // Archive directory should contain the prior epoch's files.
    const archiveRoot = path.join(tmpDir, "archive");
    const archiveDirs = await fs.readdir(archiveRoot);
    expect(archiveDirs.length).toBe(1);
    const archivedFiles = await fs.readdir(path.join(archiveRoot, archiveDirs[0] as string));
    expect(archivedFiles.some((f) => f.includes("2026-01-01"))).toBe(true);
  });

  it("finds a reset boundary that isn't right before the newest batch (3+ pending batches)", async () => {
    // Old epoch, batch 1: order OLD1.
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-order-history-all-2026-01-01T00_00_00.000Z.csv"),
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
        "BINANCE:BTCUSDT,Buy,Market,1,,,100,Filled,1,2026-01-01 00:00:00,2026-01-01 00:00:00,OLD1,,,\n",
    );
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-balance-history-2026-01-01T00_00_00.000Z.csv"),
      "Time,Balance before,Balance after,Realized PnL (value),Realized PnL (currency),Action\n" +
        '2026-01-01 00:00:00,100000,99999,-1,USD,"Commission for: Enter position for symbol BINANCE:BTCUSDT at price 100 for 1 units"\n',
    );

    // Reset happens here, batch 2: disjoint order NEW1, balance restarts at 100000.
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-order-history-all-2026-02-01T00_00_00.000Z.csv"),
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
        "BINANCE:BTCUSDT,Buy,Market,1,,,200,Filled,2,2026-02-01 00:00:00,2026-02-01 00:00:00,NEW1,,,\n",
    );
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-balance-history-2026-02-01T00_00_00.000Z.csv"),
      "Time,Balance before,Balance after,Realized PnL (value),Realized PnL (currency),Action\n" +
        '2026-02-01 00:00:00,100000,99998,-2,USD,"Commission for: Enter position for symbol BINANCE:BTCUSDT at price 200 for 1 units"\n',
    );

    // Same (new) epoch continues, batch 3: order NEW2, no capital restart, no order overlap with OLD1.
    // A naive "newest vs all-prior-combined" check would see NEW2 disjoint from
    // {OLD1, NEW1} and no capital restart here, concluding no reset at all and
    // silently merging the pre-reset OLD1 trade into the current epoch.
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-order-history-all-2026-03-01T00_00_00.000Z.csv"),
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
        "BINANCE:BTCUSDT,Buy,Market,1,,,300,Filled,3,2026-03-01 00:00:00,2026-03-01 00:00:00,NEW2,,,\n",
    );
    await fs.writeFile(
      path.join(tmpDir, "paper-trading-balance-history-2026-03-01T00_00_00.000Z.csv"),
      "Time,Balance before,Balance after,Realized PnL (value),Realized PnL (currency),Action\n" +
        '2026-03-01 00:00:00,99998,99995,-3,USD,"Commission for: Enter position for symbol BINANCE:BTCUSDT at price 300 for 1 units"\n',
    );

    const app = createApi({ dataDir: tmpDir });
    const res = await app.request("/summary");
    const body = (await res.json()) as any;

    expect(body.resetDetected).toBe(true);

    // Only the pre-reset (2026-01-01) batch should be archived; the two
    // post-reset batches (2026-02-01, 2026-03-01) both remain live.
    const remaining = await fs.readdir(tmpDir);
    expect(remaining.some((f) => f.includes("2026-01-01"))).toBe(false);
    expect(remaining.some((f) => f.includes("2026-02-01"))).toBe(true);
    expect(remaining.some((f) => f.includes("2026-03-01"))).toBe(true);

    const archiveRoot = path.join(tmpDir, "archive");
    const archiveDirs = await fs.readdir(archiveRoot);
    const filesInArchive = await fs.readdir(path.join(archiveRoot, archiveDirs[0] as string));
    expect(filesInArchive.some((f) => f.includes("2026-01-01"))).toBe(true);
    expect(filesInArchive.some((f) => f.includes("2026-02-01"))).toBe(false);
    expect(filesInArchive.some((f) => f.includes("2026-03-01"))).toBe(false);
  });
});

describe("POST /api/upload", () => {
  it("lands a valid export file in the data dir and the next summary reflects it", async () => {
    const app = createApi({ dataDir: tmpDir });

    const filename = "paper-trading-order-history-all-2026-03-01T00_00_00.000Z.csv";
    const content =
      "Symbol,Side,Type,Quantity,Limit price,Stop price,Fill price,Status,Commission,Placing time,Closing time,Order ID,Level ID,Leverage,Margin\n" +
      "BINANCE:BTCUSDT,Buy,Market,1,,,100,Filled,1,2026-03-01 00:00:00,2026-03-01 00:00:00,UP1,,,\n";

    const formData = new FormData();
    formData.set("file", makeMultipartFile(filename, content));

    const uploadRes = await app.request("/upload", { method: "POST", body: formData });
    expect(uploadRes.status).toBe(200);

    const written = await fs.readdir(tmpDir);
    expect(written).toContain(filename);

    const summaryRes = await app.request("/summary");
    const body = (await summaryRes.json()) as any;
    expect(body.openTrades.length).toBeGreaterThan(0);
  });

  it("returns 4xx and writes nothing for a non-CSV/unrecognized filename", async () => {
    const app = createApi({ dataDir: tmpDir });
    const formData = new FormData();
    formData.set("file", makeMultipartFile("random-notes.txt", "hello"));

    const res = await app.request("/upload", { method: "POST", body: formData });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);

    const files = await fs.readdir(tmpDir).catch(() => []);
    expect(files).toEqual([]);
  });
});

function makeFakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter };
  child.stdout = new EventEmitter();
  return child;
}

describe("POST /api/refresh + GET /api/refresh/status", () => {
  it("GET /refresh/status reflects idle before any refresh has been triggered", async () => {
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: vi.fn() as any }) });
    const res = await app.request("/refresh/status");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "idle" });
  });

  it("POST /refresh starts a job and returns immediately with a running status", async () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: spawn as any }) });

    const res = await app.request("/refresh", { method: "POST" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "running" });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("a second POST /refresh while one is in flight returns the in-flight status without a second spawn (AE5/R11)", async () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: spawn as any }) });

    const first = await app.request("/refresh", { method: "POST" });
    const second = await app.request("/refresh", { method: "POST" });

    expect(await first.json()).toEqual({ status: "running" });
    expect(await second.json()).toEqual({ status: "running" });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("reflects done with files after the child emits a success protocol line", async () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: spawn as any }) });

    await app.request("/refresh", { method: "POST" });
    child.stdout.emit("data", Buffer.from(JSON.stringify({ result: "success", files: ["x.csv"] }) + "\n"));
    child.emit("exit", 0);

    const res = await app.request("/refresh/status");
    expect(await res.json()).toEqual({ status: "done", files: ["x.csv"] });
  });

  it("reflects error(session-expired) after the child emits that protocol line", async () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: spawn as any }) });

    await app.request("/refresh", { method: "POST" });
    child.stdout.emit(
      "data",
      Buffer.from(JSON.stringify({ result: "error", kind: "session-expired", message: "Session expired." }) + "\n"),
    );
    child.emit("exit", 2);

    const res = await app.request("/refresh/status");
    expect(await res.json()).toEqual({
      status: "error",
      kind: "session-expired",
      message: "Session expired.",
    });
  });

  it("reflects error(transient) when the child produces no matching protocol line", async () => {
    const child = makeFakeChild();
    const spawn = vi.fn().mockReturnValue(child);
    const app = createApi({ dataDir: tmpDir, refreshRunner: createRefreshRunner({ spawn: spawn as any }) });

    await app.request("/refresh", { method: "POST" });
    child.stdout.emit("data", Buffer.from("not json at all\n"));
    child.emit("exit", 1);

    const res = await app.request("/refresh/status");
    const body = (await res.json()) as any;
    expect(body.status).toBe("error");
    expect(body.kind).toBe("transient");
  });
});
