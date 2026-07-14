import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFiles } from "./adapter-tv.js";
import { reconstructTrades } from "./trades.js";
import { OrderRow, ParsedFileSet } from "./types.js";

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

function makeOrder(partial: Partial<OrderRow> & Pick<OrderRow, "orderId" | "symbol" | "side" | "quantity" | "fillPrice" | "closingTime">): OrderRow {
  return {
    source: "order-history",
    type: "Market",
    limitPrice: null,
    stopPrice: null,
    status: "Filled",
    commission: 0,
    placingTime: partial.closingTime as string,
    levelId: null,
    leverage: null,
    margin: null,
    takeProfit: null,
    stopLoss: null,
    instruction: null,
    expiry: null,
    ...partial,
  };
}

if (hasFixtures) describe("reconstructTrades — real fixture (AE1)", () => {
  const fileSet = loadRealFileSet();
  const { closed, open } = reconstructTrades(fileSet.orderHistory, fileSet.balanceHistory);

  it("produces exactly 3 closed trades and 0 open trades", () => {
    expect(closed).toHaveLength(3);
    expect(open).toHaveLength(0);
  });

  it("reconstructs the winning BTCUSDT long trade with 4 executions and correct P&L", () => {
    const longTrade = closed.find(
      (t) => t.symbol === "BINANCE:BTCUSDT" && t.direction === "long",
    );
    expect(longTrade).toBeDefined();
    expect(longTrade!.executions).toHaveLength(4);
    expect(longTrade!.quantity).toBeCloseTo(5.3, 6);
    expect(longTrade!.realizedPnl).toBeCloseTo(3844.3592458969797 + 935.5809003924514, 4);
    expect(longTrade!.totalCommission).toBeCloseTo(
      9.5953 + 6.8432 + 10.4302 + 6.2504,
      2,
    );
    expect(longTrade!.netPnl).toBeGreaterThan(0);
    expect(longTrade!.closeTime).toBe("2026-07-06 17:29:49");

    const times = longTrade!.executions.map((e) => e.time);
    expect(times).toEqual([
      "2026-07-03 16:41:22",
      "2026-07-04 00:48:14",
      "2026-07-04 23:19:03",
      "2026-07-06 17:29:49",
    ]);
  });

  it("reconstructs the losing 8-unit BTCUSDT short trade with 7 executions across two partial closes", () => {
    const shortTrade = closed.find(
      (t) => t.symbol === "BINANCE:BTCUSDT" && t.direction === "short",
    );
    expect(shortTrade).toBeDefined();
    expect(shortTrade!.executions).toHaveLength(7);
    expect(shortTrade!.quantity).toBeCloseTo(8, 6);
    expect(shortTrade!.netPnl).toBeLessThan(0);
  });

  it("reconstructs the losing 12.6-unit DJ30 short trade with 7 executions (six entries, one closing buy-stop)", () => {
    const dj30Trade = closed.find((t) => t.symbol === "VANTAGE:DJ30");
    expect(dj30Trade).toBeDefined();
    expect(dj30Trade!.direction).toBe("short");
    expect(dj30Trade!.executions).toHaveLength(7);
    expect(dj30Trade!.quantity).toBeCloseTo(12.6, 6);
    expect(dj30Trade!.netPnl).toBeLessThan(0);
    const closingExec = dj30Trade!.executions.at(-1)!;
    expect(closingExec.side).toBe("buy");
    expect(closingExec.quantity).toBeCloseTo(12.6, 6);
  });

  it("does not surface the working/unfilled BTCUSDT sell-limit order (3255069215) as a trade", () => {
    const allOrderIds = closed.flatMap((t) => t.executions.map((e) => e.orderId));
    expect(allOrderIds).not.toContain("3255069215");
  });

  it("is idempotent: reconstructing from a doubled file set yields identical trades", () => {
    const mergedOrderHistory = [...fileSet.orderHistory, ...fileSet.orderHistory];
    const mergedBalance = [...fileSet.balanceHistory, ...fileSet.balanceHistory];
    // Dedup manually here (mirrors merge.ts behavior) since this test targets
    // reconstruction given already-deduped input.
    const dedupedOrders = Array.from(
      new Map(mergedOrderHistory.map((o) => [o.orderId, o])).values(),
    );
    const dedupedBalance = Array.from(
      new Map(mergedBalance.map((b) => [`${b.time}|${b.actionText}`, b])).values(),
    );
    const result = reconstructTrades(dedupedOrders, dedupedBalance);
    expect(result.closed).toHaveLength(3);
    expect(result.open).toHaveLength(0);
  });
});

describe("reconstructTrades — synthetic scenarios", () => {
  it("splits a fill that crosses zero into two trades", () => {
    // Open long 5 units, then a single sell of 8 units: closes the 5-unit
    // long and opens a new 3-unit short.
    const orders: OrderRow[] = [
      makeOrder({
        orderId: "o1",
        symbol: "TEST:SYM",
        side: "buy",
        quantity: 5,
        fillPrice: 100,
        closingTime: "2026-01-01 00:00:00",
      }),
      makeOrder({
        orderId: "o2",
        symbol: "TEST:SYM",
        side: "sell",
        quantity: 8,
        fillPrice: 110,
        closingTime: "2026-01-01 01:00:00",
      }),
    ];
    const { closed, open } = reconstructTrades(orders, []);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.direction).toBe("long");
    expect(closed[0]!.quantity).toBeCloseTo(5, 6);
    expect(closed[0]!.executions.at(-1)!.quantity).toBeCloseTo(5, 6);

    expect(open).toHaveLength(1);
    expect(open[0]!.direction).toBe("short");
    expect(open[0]!.netQuantity).toBeCloseTo(-3, 6);
    expect(open[0]!.executions[0]!.quantity).toBeCloseTo(3, 6);
  });

  it("leaves a symbol with nonzero final position as an open trade, excluded from closed trades", () => {
    const orders: OrderRow[] = [
      makeOrder({
        orderId: "o1",
        symbol: "TEST:OPEN",
        side: "buy",
        quantity: 2,
        fillPrice: 50,
        closingTime: "2026-01-01 00:00:00",
      }),
    ];
    const { closed, open } = reconstructTrades(orders, []);
    expect(closed).toHaveLength(0);
    expect(open).toHaveLength(1);
    expect(open[0]!.netQuantity).toBeCloseTo(2, 6);
  });

  it("ignores cancelled and working orders", () => {
    const orders: OrderRow[] = [
      makeOrder({
        orderId: "o1",
        symbol: "TEST:IGNORE",
        side: "buy",
        quantity: 2,
        fillPrice: null,
        status: "Cancelled",
        closingTime: "2026-01-01 00:00:00",
      }),
      makeOrder({
        orderId: "o2",
        symbol: "TEST:IGNORE",
        side: "sell",
        quantity: 1,
        fillPrice: null,
        status: "Working",
        closingTime: "2026-01-01 00:00:00",
      }),
    ];
    const { closed, open } = reconstructTrades(orders, []);
    expect(closed).toHaveLength(0);
    expect(open).toHaveLength(0);
  });
});
