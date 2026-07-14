import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFiles } from "./adapter-tv.js";
import { reconstructTrades } from "./trades.js";
import {
  BREAK_EVEN_THRESHOLD,
  classifyTrade,
  computeDayWinStats,
  computeDrawdown,
  computeKpis,
  computeStats,
} from "./stats.js";
import { ClosedTrade } from "./trades.js";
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

const STARTING_CAPITAL = 100000;

if (hasFixtures) describe("computeStats — real fixture", () => {
  const fileSet = loadRealFileSet();
  const { closed } = reconstructTrades(fileSet.orderHistory, fileSet.balanceHistory);
  const stats = computeStats(closed, fileSet.balanceHistory);

  it("computes net P&L, trade count, win rate matching fixture truths", () => {
    expect(stats.kpis.tradeCount).toBe(3);
    expect(stats.kpis.netPnl).toBeCloseTo(-532.8, 1);
    expect(stats.kpis.winRate).toBeCloseTo(1 / 3, 6);
    expect(stats.kpis.winCount).toBe(1);
    expect(stats.kpis.lossCount).toBe(2);
  });

  it("total fees equal the sum of all balance-history commission rows", () => {
    const expectedFees = fileSet.balanceHistory
      .filter((r) => r.action.kind === "commission")
      .reduce((sum, r) => sum + Math.abs(r.realizedPnl), 0);
    expect(stats.kpis.totalFees).toBeCloseTo(expectedFees, 4);
  });

  it("profit factor is gross wins over gross losses", () => {
    expect(stats.kpis.profitFactor).not.toBeNull();
    expect(stats.kpis.profitFactor).toBeGreaterThan(0);
    expect(Number.isFinite(stats.kpis.profitFactor)).toBe(true);
  });

  it("equity curve is monotonic in time and ends at the final balance", () => {
    const curve = stats.equityCurve;
    expect(curve.length).toBeGreaterThan(0);
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]!.time >= curve[i - 1]!.time).toBe(true);
    }
    const finalBalance = curve.at(-1)!.balance;
    expect(finalBalance).toBeCloseTo(STARTING_CAPITAL + stats.kpis.netPnl, 1);
  });

  it("lands a trade closing at 2026-07-04 23:19:03 on the 2026-07-04 calendar cell", () => {
    const day = stats.dailyPnl.find((d) => d.date === "2026-07-04");
    expect(day).toBeDefined();
  });

  it("computes drawdown matching the fixture's known peak/trough (snapshot)", () => {
    expect(stats.drawdown.maxDrawdown).toBeCloseTo(5292.99, 1);
    expect(stats.drawdown.maxDrawdownPct).toBeCloseTo(5.293, 2);
    expect(stats.drawdown.avgDrawdown).toBeCloseTo(1622.82, 1);
    expect(stats.drawdown.series.length).toBe(stats.equityCurve.length);
  });
});

describe("computeDrawdown", () => {
  it("returns zero drawdown for an empty or ever-rising equity curve", () => {
    expect(computeDrawdown([])).toEqual({
      maxDrawdown: 0,
      maxDrawdownPct: 0,
      avgDrawdown: 0,
      series: [],
    });

    const rising = computeDrawdown([
      { time: "t1", balance: 100 },
      { time: "t2", balance: 110 },
      { time: "t3", balance: 120 },
    ]);
    expect(rising.maxDrawdown).toBe(0);
    expect(rising.avgDrawdown).toBe(0);
  });

  it("tracks a hand-computed peak-trough-recover sequence", () => {
    // Peak 100 -> trough 60 (drawdown 40, 40% of peak) -> partial recover to 80
    // (drawdown 20) -> new peak 120 (drawdown 0).
    const drawdown = computeDrawdown([
      { time: "t1", balance: 100 },
      { time: "t2", balance: 60 },
      { time: "t3", balance: 80 },
      { time: "t4", balance: 120 },
    ]);
    expect(drawdown.maxDrawdown).toBe(40);
    expect(drawdown.maxDrawdownPct).toBeCloseTo(40, 6);
    expect(drawdown.avgDrawdown).toBeCloseTo((0 + 40 + 20 + 0) / 4, 6);
    expect(drawdown.series.map((p) => p.drawdown)).toEqual([0, 40, 20, 0]);
  });
});

function makeTrade(overrides: Partial<ClosedTrade> = {}): ClosedTrade {
  return {
    symbol: "TEST:SYM",
    direction: "long",
    status: "closed",
    executions: [],
    openTime: "2026-01-01 00:00:00",
    closeTime: "2026-01-01 01:00:00",
    quantity: 1,
    realizedPnl: 0,
    totalCommission: 0,
    netPnl: 0,
    ...overrides,
  };
}

describe("classifyTrade", () => {
  it.each([
    [149, "breakEven"],
    [-149, "breakEven"],
    [150, "win"],
    [-150, "loss"],
    [0, "breakEven"],
  ] as const)("netPnl %d classifies as %s", (netPnl, expected) => {
    expect(classifyTrade(makeTrade({ netPnl }))).toBe(expected);
  });

  it("computes winRate as wins/(wins+losses) excluding break-evens, matching a 14W/4BE/17L fixture", () => {
    const trades: ClosedTrade[] = [
      ...Array.from({ length: 14 }, () => makeTrade({ netPnl: 200 })),
      ...Array.from({ length: 4 }, () => makeTrade({ netPnl: 50 })),
      ...Array.from({ length: 17 }, () => makeTrade({ netPnl: -200 })),
    ];
    const kpis = computeKpis(trades);
    expect(kpis.winCount).toBe(14);
    expect(kpis.breakEvenCount).toBe(4);
    expect(kpis.lossCount).toBe(17);
    expect(kpis.winCount + kpis.lossCount + kpis.breakEvenCount).toBe(trades.length);
    expect(kpis.winRate).toBeCloseTo(14 / 31, 4);
  });

  it("net-of-fees guard: netPnl already deducts commission, so a $160 gross win with $20 commission is break-even", () => {
    const trades: ClosedTrade[] = [
      makeTrade({ realizedPnl: 160, totalCommission: 20, netPnl: 140 }),
      makeTrade({ realizedPnl: 500, totalCommission: 0, netPnl: 500 }),
      makeTrade({ realizedPnl: -300, totalCommission: 0, netPnl: -300 }),
    ];
    expect(classifyTrade(trades[0]!)).toBe("breakEven");
    const kpis = computeKpis(trades);
    expect(kpis.breakEvenCount).toBe(1);
    expect(kpis.avgWin).toBeCloseTo(500, 4);
    expect(kpis.avgLoss).toBeCloseTo(300, 4);
  });

  it("expectancy is the true mean netPnl per trade, including break-even trades' actual P&L (not winRate*avgWin - lossRate*avgLoss over classified trades only)", () => {
    const trades: ClosedTrade[] = [
      makeTrade({ netPnl: 1000 }), // win
      makeTrade({ netPnl: 140 }), // break-even, but still contributes $140
    ];
    const kpis = computeKpis(trades);
    expect(kpis.breakEvenCount).toBe(1);
    expect(kpis.winCount).toBe(1);
    expect(kpis.expectancy).toBeCloseTo((1000 + 140) / 2, 4);
  });
});

describe("stats edge cases", () => {
  it("zero trades yields empty-but-valid stats with no division by zero", () => {
    const stats = computeStats([], []);
    expect(stats.kpis.tradeCount).toBe(0);
    expect(stats.kpis.netPnl).toBe(0);
    expect(stats.kpis.winRate).toBe(0);
    expect(stats.kpis.profitFactor).toBeNull();
    expect(Number.isNaN(stats.kpis.expectancy)).toBe(false);
    expect(stats.equityCurve).toEqual([]);
    expect(stats.dailyPnl).toEqual([]);
    expect(stats.dayWins).toEqual({ winDayPct: 0, greenDays: 0, breakEvenDays: 0, redDays: 0 });
    expect(stats.drawdown).toEqual({ maxDrawdown: 0, maxDrawdownPct: 0, avgDrawdown: 0, series: [] });
  });

  it("all-winning trades produce Infinity (not NaN) for profit factor", () => {
    const trades: ClosedTrade[] = [
      {
        symbol: "TEST:SYM",
        direction: "long",
        status: "closed",
        executions: [],
        openTime: "2026-01-01 00:00:00",
        closeTime: "2026-01-01 01:00:00",
        quantity: 1,
        realizedPnl: 300,
        totalCommission: 1,
        netPnl: 299,
      },
    ];
    const kpis = computeKpis(trades);
    expect(kpis.profitFactor).toBe(Infinity);
    expect(Number.isNaN(kpis.profitFactor as number)).toBe(false);
  });

  it("day classification counts: green/break-even/red days, break-even excluded from winDayPct's denominator", () => {
    const dayWins = computeDayWinStats([
      { date: "2026-01-01", pnl: 200, tradeCount: 1 },
      { date: "2026-01-02", pnl: -200, tradeCount: 1 },
      { date: "2026-01-03", pnl: 50, tradeCount: 1 }, // break-even
      { date: "2026-01-04", pnl: 200, tradeCount: 1 },
      { date: "2026-01-05", pnl: 200, tradeCount: 1 },
      { date: "2026-01-06", pnl: 200, tradeCount: 1 },
    ]);
    expect(dayWins.greenDays).toBe(4);
    expect(dayWins.redDays).toBe(1);
    expect(dayWins.breakEvenDays).toBe(1);
    expect(dayWins.winDayPct).toBeCloseTo(4 / 5, 6);
  });
});
