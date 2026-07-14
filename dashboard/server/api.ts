// The dashboard's read/write surface over the `data/` folder. Stateless: no
// DB, no in-memory cache — every `/api/summary` call re-reads the folder,
// re-parses, re-merges, re-checks for a reset, and re-computes stats from
// scratch. Row counts are tiny, so this is cheap.

import { promises as fs } from "node:fs";
import path from "node:path";
import { Hono } from "hono";

import { detectFileType, parseFiles } from "../core/adapter-tv.js";
import { detectReset } from "../core/epochs.js";
import { mergeFileSets } from "../core/merge.js";
import { computeStats, Stats } from "../core/stats.js";
import { ClosedTrade, OpenTrade, reconstructTrades } from "../core/trades.js";
import { ParsedFileSet } from "../core/types.js";
import { createRefreshRunner, RefreshRunner } from "./refresh.js";

export const STARTING_CAPITAL = 100_000;

interface DataFile {
  filename: string;
  content: string;
}

// Files written by one sync run share a timestamp down to the second
// (only their milliseconds differ), so truncating to second-precision
// gives a stable "batch" key identifying which export wave a file
// belongs to.
const BATCH_KEY_RE = /-(\d{4}-\d{2}-\d{2}T\d{2}_\d{2}_\d{2})\.\d+Z\.csv$/i;

function batchKeyFor(filename: string): string | null {
  const m = filename.match(BATCH_KEY_RE);
  return m ? (m[1] as string) : null;
}

async function listCsvFiles(dataDir: string): Promise<DataFile[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dataDir);
  } catch {
    return [];
  }
  const files: DataFile[] = [];
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(".csv")) continue;
    const full = path.join(dataDir, name);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    const content = await fs.readFile(full, "utf-8");
    files.push({ filename: name, content });
  }
  return files;
}

function orderIdsOf(fileSet: ParsedFileSet): Set<string> {
  const ids = new Set<string>();
  for (const o of fileSet.orders) ids.add(o.orderId);
  for (const o of fileSet.orderHistory) ids.add(o.orderId);
  return ids;
}

function archiveTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

export interface SummaryResult {
  stats: Stats;
  closedTrades: ClosedTrade[];
  openTrades: OpenTrade[];
  resetDetected: boolean;
  archivedTo: string | null;
  parseErrors: Array<{ filename: string; message: string }>;
}

/**
 * Reads every CSV currently in `dataDir`, walks its export batches in
 * chronological order to find the most recent reset boundary (there may be
 * more than two batches pending between dashboard reads, and the boundary
 * is not necessarily right before the newest batch), archives everything
 * before that boundary on disk if a reset is found, and returns stats +
 * trades computed from the current epoch only.
 */
export async function buildSummary(dataDir: string): Promise<SummaryResult> {
  const files = await listCsvFiles(dataDir);

  const batches = new Map<string, DataFile[]>();
  const unbatched: DataFile[] = [];
  for (const f of files) {
    const key = batchKeyFor(f.filename);
    if (key === null) {
      unbatched.push(f);
    } else {
      const list = batches.get(key) ?? [];
      list.push(f);
      batches.set(key, list);
    }
  }

  const sortedKeys = Array.from(batches.keys()).sort();

  let resetDetected = false;
  let archivedTo: string | null = null;
  let filesToUse: DataFile[] = files;

  if (sortedKeys.length >= 2) {
    // Walk batches oldest-to-newest, accumulating order IDs for the epoch in
    // progress. Each subsequent batch is tested against everything accumulated
    // so far; a detected reset starts a fresh epoch accumulator from that
    // batch onward. This finds the true (possibly non-final) reset boundary
    // instead of only ever comparing the newest batch against all the rest.
    let epochStartIdx = 0;
    const firstBatch = batches.get(sortedKeys[0] as string) ?? [];
    let epochOrderIds = orderIdsOf(parseFiles(firstBatch).fileSet);

    for (let i = 1; i < sortedKeys.length; i++) {
      const batchFiles = batches.get(sortedKeys[i] as string) ?? [];
      const { fileSet: batchFileSet } = parseFiles(batchFiles);

      const decision = detectReset({
        priorOrderIds: epochOrderIds,
        newFileSet: batchFileSet,
        startingCapital: STARTING_CAPITAL,
      });

      if (decision.isReset) {
        epochStartIdx = i;
        epochOrderIds = orderIdsOf(batchFileSet);
      } else {
        for (const id of orderIdsOf(batchFileSet)) epochOrderIds.add(id);
      }
    }

    if (epochStartIdx > 0) {
      resetDetected = true;
      const priorFiles = sortedKeys.slice(0, epochStartIdx).flatMap((k) => batches.get(k) ?? []);
      const currentFiles = sortedKeys.slice(epochStartIdx).flatMap((k) => batches.get(k) ?? []);

      const archiveDir = path.join(dataDir, "archive", archiveTimestamp());
      await fs.mkdir(archiveDir, { recursive: true });
      for (const f of priorFiles) {
        await fs.rename(path.join(dataDir, f.filename), path.join(archiveDir, f.filename));
      }
      archivedTo = archiveDir;
      filesToUse = [...unbatched, ...currentFiles];
    }
  }

  const { fileSet, errors } = parseFiles(filesToUse);
  const merged = mergeFileSets([fileSet]);
  const { closed, open } = reconstructTrades(merged.orderHistory, merged.balanceHistory);
  const stats = computeStats(closed, merged.balanceHistory, open);

  return {
    stats,
    closedTrades: closed,
    openTrades: open,
    resetDetected,
    archivedTo,
    parseErrors: errors,
  };
}

export interface CreateApiOptions {
  dataDir: string;
  /**
   * Injectable for tests (so a mock `spawn` can be supplied without
   * launching a real browser); defaults to a fresh runner using the real
   * sync engine. One runner is created per `createApi` call, giving R11's
   * single-in-flight guarantee across requests handled by that app instance.
   */
  refreshRunner?: RefreshRunner;
}

export function createApi({ dataDir, refreshRunner = createRefreshRunner() }: CreateApiOptions) {
  const app = new Hono();

  app.get("/summary", async (c) => {
    const result = await buildSummary(dataDir);
    return c.json(result);
  });

  app.post("/upload", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const values = Object.values(body).flat();
    const uploads = values.filter((v): v is File => v instanceof File);

    if (uploads.length === 0) {
      return c.json({ error: "no file uploaded" }, 400);
    }

    for (const file of uploads) {
      if (detectFileType(file.name) === null) {
        return c.json(
          { error: `unrecognized TradingView export filename: ${file.name}` },
          400,
        );
      }
    }

    await fs.mkdir(dataDir, { recursive: true });
    const written: string[] = [];
    for (const file of uploads) {
      // Validation above checks the basename; write using that same basename
      // so a crafted `../` prefix in file.name can't escape dataDir.
      const safeName = path.basename(file.name);
      const buf = Buffer.from(await file.arrayBuffer());
      const dest = path.join(dataDir, safeName);
      await fs.writeFile(dest, buf);
      written.push(safeName);
    }

    return c.json({ written });
  });

  app.post("/refresh", (c) => {
    const status = refreshRunner.start();
    return c.json(status);
  });

  app.get("/refresh/status", (c) => {
    return c.json(refreshRunner.getStatus());
  });

  return app;
}
