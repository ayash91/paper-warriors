import { describe, expect, it } from "vitest";
import { detectReset } from "./epochs.js";
import { emptyFileSet, ParsedFileSet } from "./types.js";

function fileSetWithOrdersAndBalance(
  orderIds: string[],
  earliestBalanceBefore: number,
): ParsedFileSet {
  const fs = emptyFileSet();
  fs.orderHistory = orderIds.map((id) => ({
    source: "order-history",
    orderId: id,
    symbol: "TEST:SYM",
    side: "buy",
    type: "Market",
    quantity: 1,
    limitPrice: null,
    stopPrice: null,
    fillPrice: 100,
    status: "Filled",
    commission: 1,
    placingTime: "2026-01-01 00:00:00",
    closingTime: "2026-01-01 00:00:00",
    levelId: null,
    leverage: null,
    margin: null,
    takeProfit: null,
    stopLoss: null,
    instruction: null,
    expiry: null,
  }));
  fs.balanceHistory = [
    {
      time: "2026-01-01 00:00:00",
      balanceBefore: earliestBalanceBefore,
      balanceAfter: earliestBalanceBefore - 1,
      realizedPnl: -1,
      currency: "USD",
      actionText: "Commission for: Enter position for symbol TEST:SYM at price 100 for 1 units",
      action: { kind: "commission", linkedKind: "enter", symbol: "TEST:SYM", units: 1, price: 100, avgPrice: null },
    },
  ];
  return fs;
}

describe("detectReset", () => {
  it("detects a reset when order IDs are disjoint and balance restarts at starting capital (AE2)", () => {
    const priorOrderIds = new Set(["a1", "a2"]);
    const newFileSet = fileSetWithOrdersAndBalance(["b1", "b2"], 100000);
    const decision = detectReset({ priorOrderIds, newFileSet, startingCapital: 100000 });
    expect(decision.isReset).toBe(true);
  });

  it("does not detect a reset when order IDs overlap, even with low balance (AE2)", () => {
    const priorOrderIds = new Set(["a1", "a2"]);
    const newFileSet = fileSetWithOrdersAndBalance(["a2", "b2"], 100000);
    const decision = detectReset({ priorOrderIds, newFileSet, startingCapital: 100000 });
    expect(decision.isReset).toBe(false);
  });

  it("does not detect a reset when order IDs are disjoint but balance does not restart at capital", () => {
    const priorOrderIds = new Set(["a1", "a2"]);
    const newFileSet = fileSetWithOrdersAndBalance(["b1", "b2"], 54321);
    const decision = detectReset({ priorOrderIds, newFileSet, startingCapital: 100000 });
    expect(decision.isReset).toBe(false);
  });

  it("does not detect a reset when there is no prior data", () => {
    const newFileSet = fileSetWithOrdersAndBalance(["b1"], 100000);
    const decision = detectReset({
      priorOrderIds: new Set(),
      newFileSet,
      startingCapital: 100000,
    });
    expect(decision.isReset).toBe(false);
  });
});
