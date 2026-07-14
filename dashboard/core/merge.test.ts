import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFiles } from "./adapter-tv.js";
import { mergeFileSets } from "./merge.js";
import { ParsedFileSet } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../../paper_trading_data_TV");
const hasFixtures = existsSync(FIXTURES_DIR);

function loadRealFileSet(): ParsedFileSet {
  const files = readdirSync(FIXTURES_DIR).map((filename) => ({
    filename,
    content: readFileSync(path.join(FIXTURES_DIR, filename), "utf-8"),
  }));
  const { fileSet, errors } = parseFiles(files);
  expect(errors).toEqual([]);
  return fileSet;
}

describe.skipIf(!hasFixtures)("mergeFileSets", () => {
  it("merging the same file set twice yields identical row counts to merging once (idempotency, AE3)", () => {
    const set = loadRealFileSet();
    const mergedOnce = mergeFileSets([set]);
    const mergedTwice = mergeFileSets([set, set]);

    expect(mergedTwice.orders.length).toBe(mergedOnce.orders.length);
    expect(mergedTwice.orderHistory.length).toBe(mergedOnce.orderHistory.length);
    expect(mergedTwice.balanceHistory.length).toBe(mergedOnce.balanceHistory.length);
    expect(mergedTwice.journal.length).toBe(mergedOnce.journal.length);
  });

  it("unions two file sets where one is a superset of the other, with no duplicates", () => {
    const set = loadRealFileSet();
    const subset: ParsedFileSet = {
      orders: set.orders.slice(0, 0),
      orderHistory: set.orderHistory.slice(0, 5),
      balanceHistory: set.balanceHistory.slice(0, 5),
      positions: [],
      journal: set.journal.slice(0, 5),
    };

    const merged = mergeFileSets([subset, set]);

    expect(merged.orderHistory.length).toBe(set.orderHistory.length);
    expect(merged.balanceHistory.length).toBe(set.balanceHistory.length);
    expect(merged.journal.length).toBe(set.journal.length);

    const ids = merged.orderHistory.map((r) => r.orderId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("dedupes order rows by Order ID across sets", () => {
    const set = loadRealFileSet();
    const merged = mergeFileSets([set, set, set]);
    const ids = merged.orderHistory.map((r) => r.orderId);
    expect(new Set(ids).size).toBe(set.orderHistory.length);
  });
});
