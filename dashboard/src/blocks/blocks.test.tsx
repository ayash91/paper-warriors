import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom does not implement ResizeObserver, which recharts' ResponsiveContainer
// requires. A minimal no-op polyfill is enough for rendering in tests.
class ResizeObserverPolyfill {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverPolyfill;
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseFiles } from "../../core/adapter-tv.js";
import { mergeFileSets } from "../../core/merge.js";
import { reconstructTrades } from "../../core/trades.js";
import { computeStats } from "../../core/stats.js";
import { ClosedTrade } from "../../core/trades.js";

import { KpiRow } from "./KpiRow.js";
import { EquityCurve, windowByRange } from "./EquityCurve.js";
import { PnlCalendar } from "./PnlCalendar.js";
import { DayWins } from "./DayWins.js";
import { Breakdowns } from "./Breakdowns.js";
import { TradesTable, buildTradesCsv } from "./TradesTable.js";
import { WinLossStats } from "./WinLossStats.js";
import { ImportCsvButton } from "./ImportCsvButton.js";
import { RefreshButton } from "./RefreshButton.js";
import { ThemeToggle } from "./ThemeToggle.js";
import { displaySymbol, formatMoneyCompact } from "../format.js";

afterEach(() => {
  cleanup();
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../../../paper_trading_data_TV");
const hasFixtures = existsSync(FIXTURES_DIR);

function makeTrade(i: number, overrides: Partial<ClosedTrade> = {}): ClosedTrade {
  const day = String((i % 27) + 1).padStart(2, "0");
  return {
    status: "closed",
    symbol: "TEST:SYM",
    direction: i % 2 === 0 ? "long" : "short",
    openTime: `2026-01-${day} 09:00:00`,
    closeTime: `2026-01-${day} 10:00:00`,
    quantity: 1,
    realizedPnl: 10,
    totalCommission: 0,
    netPnl: 10,
    executions: [{ orderId: `order-${i}`, time: `2026-01-${day} 09:00:00`, side: "buy", quantity: 1, price: 1, commission: 0 }],
    ...overrides,
  };
}

function loadFixtureSummary() {
  const files = readdirSync(FIXTURES_DIR).map((filename) => ({
    filename,
    content: readFileSync(path.join(FIXTURES_DIR, filename), "utf-8"),
  }));
  const { fileSet } = parseFiles(files);
  const merged = mergeFileSets([fileSet]);
  const { closed, open } = reconstructTrades(merged.orderHistory, merged.balanceHistory);
  const stats = computeStats(closed, merged.balanceHistory);
  return { stats, closed, open };
}

if (hasFixtures) describe("blocks — happy path against fixture summary", () => {
  const { stats, closed } = loadFixtureSummary();

  it("KpiRow renders KPI values", () => {
    render(<KpiRow kpis={stats.kpis} />);
    const row = screen.getByTestId("kpi-row");
    expect(within(row).getByText("-$532.80")).toBeTruthy(); // net P&L
    expect(within(row).getByText("3")).toBeTruthy(); // trade count
    expect(row.querySelectorAll(".kpi-tile")).toHaveLength(5);
    expect(within(row).queryByText("Win rate")).toBeNull();
    expect(within(row).queryByText("Avg win")).toBeNull();
    expect(within(row).queryByText("Avg loss")).toBeNull();
  });

  it("EquityCurve renders a chart container with points", () => {
    render(
      <EquityCurve equityCurve={stats.equityCurve} drawdown={stats.drawdown} tradeCount={stats.kpis.tradeCount} />,
    );
    expect(screen.getByTestId("equity-curve")).toBeTruthy();
  });

  it("TradesTable renders quantities, prices, and commission rounded to at most 2 decimals", () => {
    const trade = makeTrade(0, {
      quantity: 0.13724681,
      executions: [
        {
          orderId: "order-0",
          time: "2026-01-01 09:00:00",
          side: "buy",
          quantity: 0.13724681,
          price: 42123.456789,
          commission: 1.23456,
        },
      ],
    });
    render(<TradesTable trades={[trade]} />);
    fireEvent.click(screen.getByTestId(`trade-row-${trade.executions[0]!.orderId}`));
    const executions = screen.getByTestId(`executions-${trade.executions[0]!.orderId}`);
    expect(within(executions).getByText("0.14")).toBeTruthy();
    expect(within(executions).getByText("42,123.46")).toBeTruthy();
    expect(within(executions).getByText("1.23")).toBeTruthy();
  });

  describe("EquityCurve range toggle", () => {
    const points = [
      { time: "2026-01-15 10:00:00", balance: 1000 },
      { time: "2026-02-15 10:00:00", balance: 1100 },
      { time: "2026-04-01 10:00:00", balance: 1200 },
      { time: "2026-06-15 10:00:00", balance: 1300 },
      { time: "2026-07-01 10:00:00", balance: 1400 },
    ];
    const drawdownSeries = points.map((p) => ({ time: p.time, drawdown: 0 }));

    it("1M keeps only trailing-month points; 3M is wider; All restores everything", () => {
      expect(windowByRange(points, drawdownSeries, "1M").equity).toEqual([points[3], points[4]]);
      expect(windowByRange(points, drawdownSeries, "3M").equity).toEqual([points[2], points[3], points[4]]);
      expect(windowByRange(points, drawdownSeries, "All").equity).toEqual(points);
    });

    it("renders all points when data is shorter than the selected window, with no crash", () => {
      const short = [points[4]!];
      const shortDrawdown = [drawdownSeries[4]!];
      expect(windowByRange(short, shortDrawdown, "1M").equity).toEqual(short);
      expect(windowByRange(short, shortDrawdown, "3M").equity).toEqual(short);
    });

    it("handles a single-point series without crashing", () => {
      const single = [points[0]!];
      expect(() => windowByRange(single, [drawdownSeries[0]!], "1M")).not.toThrow();
    });

    it("does not overflow into the wrong month when the latest point falls on a month-end date", () => {
      const monthEndPoints = [
        { time: "2026-02-28 10:00:00", balance: 900 },
        { time: "2026-03-15 10:00:00", balance: 1000 },
        { time: "2026-03-31 10:00:00", balance: 1100 },
      ];
      const monthEndDrawdown = monthEndPoints.map((p) => ({ time: p.time, drawdown: 0 }));
      // 1M back from Mar 31 must land at/after Feb 28, not roll over into early March.
      expect(windowByRange(monthEndPoints, monthEndDrawdown, "1M").equity).toEqual(monthEndPoints);
    });

    it("clicking a range pill updates the active pill", () => {
      render(<EquityCurve equityCurve={points} drawdown={{ ...stats.drawdown, series: drawdownSeries }} tradeCount={5} />);
      const allPill = screen.getByTestId("equity-range-All");
      const oneMonthPill = screen.getByTestId("equity-range-1M");
      expect(allPill.className).toContain("active");
      fireEvent.click(oneMonthPill);
      expect(oneMonthPill.className).toContain("active");
      expect(allPill.className).not.toContain("active");
    });
  });

  it("WinLossStats renders the win % and win/loss count badges from fixture KPIs, with no break-even badge since the fixture has zero break-even trades", () => {
    render(<WinLossStats kpis={stats.kpis} />);
    const section = screen.getByTestId("winloss-trade-win-pct");
    expect(within(section).getByText(`${(stats.kpis.winRate * 100).toFixed(2)}%`)).toBeTruthy();
    const badges = screen.getByTestId("winloss-count-badges");
    expect(stats.kpis.breakEvenCount).toBe(0);
    expect(within(badges).getByText(String(stats.kpis.winCount))).toBeTruthy();
    expect(within(badges).getByText(String(stats.kpis.lossCount))).toBeTruthy();
    expect(within(badges).queryByText("0")).toBeNull();
  });

  it("WinLossStats shows the break-even count badge once there's at least one break-even trade", () => {
    const trades = [
      makeTrade(0, { netPnl: 500 }),
      makeTrade(1, { netPnl: 600 }),
      makeTrade(2, { netPnl: 50 }), // break-even
    ];
    const kpis = computeStats(trades, []).kpis;
    expect(kpis.winCount).toBe(2);
    expect(kpis.breakEvenCount).toBe(1);
    render(<WinLossStats kpis={kpis} />);
    const badges = screen.getByTestId("winloss-count-badges");
    expect(within(badges).getByText("2")).toBeTruthy();
    expect(within(badges).getByText("1")).toBeTruthy();
  });

  it("WinLossStats renders the avg win/loss ratio and dollar labels", () => {
    render(<WinLossStats kpis={stats.kpis} />);
    const section = screen.getByTestId("winloss-avg-win-loss");
    const ratio = stats.kpis.avgLoss === 0 ? "—" : (stats.kpis.avgWin / stats.kpis.avgLoss).toFixed(2);
    expect(within(section).getByText(ratio)).toBeTruthy();
    expect(within(section).getByText(formatMoneyCompact(stats.kpis.avgWin))).toBeTruthy();
    expect(within(section).getByText(`-${formatMoneyCompact(stats.kpis.avgLoss)}`)).toBeTruthy();
  });

  it("WinLossStats shows an empty-state dash for zero trades", () => {
    const emptyKpis = computeStats([], []).kpis;
    render(<WinLossStats kpis={emptyKpis} />);
    const section = screen.getByTestId("winloss-trade-win-pct");
    expect(within(section).getByText("—")).toBeTruthy();
  });

  it("WinLossStats shows a dash (not a misleading 0.00%) when every trade is break-even", () => {
    const allBreakEvenTrades = [
      makeTrade(0, { netPnl: 50 }),
      makeTrade(1, { netPnl: -50 }),
    ];
    const kpis = computeStats(allBreakEvenTrades, []).kpis;
    expect(kpis.winCount).toBe(0);
    expect(kpis.lossCount).toBe(0);
    expect(kpis.breakEvenCount).toBe(2);
    render(<WinLossStats kpis={kpis} />);
    const section = screen.getByTestId("winloss-trade-win-pct");
    expect(within(section).getByText("—")).toBeTruthy();
    expect(within(section).queryByText("0.00%")).toBeNull();
  });

  it("PnlCalendar colors a win day green and a loss day red, with weekly subtotals, and no legend", () => {
    render(<PnlCalendar dailyPnl={stats.dailyPnl} closedTrades={closed} />);
    const grid = screen.getByTestId("pnl-calendar");
    const wins = grid.querySelectorAll('[data-outcome="win"]');
    const losses = grid.querySelectorAll('[data-outcome="loss"]');
    expect(wins.length).toBeGreaterThan(0);
    expect(losses.length).toBeGreaterThan(0);
    expect(grid.querySelectorAll(".pnl-week-card").length).toBeGreaterThan(0);
    expect(screen.queryByText("Green Day")).toBeNull();
  });

  describe("PnlCalendar month navigation", () => {
    const twoMonths = [
      { date: "2026-05-04", pnl: 100, tradeCount: 1 },
      { date: "2026-05-11", pnl: -50, tradeCount: 1 },
      { date: "2026-06-08", pnl: 200, tradeCount: 1 },
      { date: "2026-06-15", pnl: -30, tradeCount: 1 },
    ];

    it("renders the latest month by default; prev shows the earlier month; Today returns to latest", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      expect(screen.getByText("June 2026")).toBeTruthy();
      expect((screen.getByTestId("calendar-next") as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(screen.getByTestId("calendar-prev"));
      expect(screen.getByText("May 2026")).toBeTruthy();
      expect((screen.getByTestId("calendar-prev") as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(screen.getByTestId("calendar-today"));
      expect(screen.getByText("June 2026")).toBeTruthy();
    });

    it("disables prev/next for single-month data", () => {
      render(<PnlCalendar dailyPnl={[twoMonths[0]!, twoMonths[1]!]} closedTrades={[]} />);
      expect((screen.getByTestId("calendar-prev") as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId("calendar-next") as HTMLButtonElement).disabled).toBe(true);
    });

    it("empty dailyPnl keeps the existing empty state", () => {
      render(<PnlCalendar dailyPnl={[]} closedTrades={[]} />);
      expect(screen.getByTestId("pnl-calendar-empty")).toBeTruthy();
    });

    it("does not crash when dailyPnl transitions from empty to populated without remounting (e.g. after first CSV import)", () => {
      const { rerender } = render(<PnlCalendar dailyPnl={[]} closedTrades={[]} />);
      expect(screen.getByTestId("pnl-calendar-empty")).toBeTruthy();
      rerender(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      expect(screen.getByText("June 2026")).toBeTruthy();
    });

    it("weekday header is Monday-first and May 2026 (starts on a Friday) gets 4 leading empty cells", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      fireEvent.click(screen.getByTestId("calendar-prev"));
      expect(screen.getByText("May 2026")).toBeTruthy();
      const grid = screen.getByTestId("pnl-calendar");
      const headers = within(grid).getAllByText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Week)$/);
      expect(headers.map((h) => h.textContent)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Week"]);
      const firstWeekRow = grid.querySelector(".pnl-calendar-grid:not(.pnl-calendar-header)")!;
      const emptyCells = firstWeekRow.querySelectorAll(".pnl-day-empty");
      expect(emptyCells.length).toBe(4);
    });

    it("day classification and weekly subtotals within the visible month match the raw data", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      const grid = screen.getByTestId("pnl-calendar");
      // June 8 pnl 200 clears the $150 break-even band -> win.
      expect(within(grid).getByTestId("pnl-day-2026-06-08").dataset.outcome).toBe("win");
      // June 15 pnl -30 is within the break-even band -> breakEven, not loss.
      const breakEvenCell = within(grid).getByTestId("pnl-day-2026-06-15");
      expect(breakEvenCell.dataset.outcome).toBe("breakEven");
      expect(breakEvenCell.className).toContain("break-even");
      expect(grid.querySelectorAll(".pnl-week-card").length).toBeGreaterThan(0);
    });

    it("shows a trade-count line on qualified days and opens a detail popover on click", () => {
      const trades = [
        makeTrade(0, {
          symbol: "AAA",
          direction: "long",
          closeTime: "2026-06-08 10:00:00",
          netPnl: 200,
          executions: [{ orderId: "day-trade-1", time: "2026-06-08 09:00:00", side: "buy", quantity: 2, price: 10, commission: 0 }],
        }),
      ];
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={trades} />);
      const cell = screen.getByTestId("pnl-day-2026-06-08");
      expect(within(cell).getByText("1 trade")).toBeTruthy();

      expect(screen.queryByTestId("pnl-day-popover-2026-06-08")).toBeNull();
      fireEvent.click(cell);
      const popover = screen.getByTestId("pnl-day-popover-2026-06-08");
      expect(within(popover).getByText("AAA")).toBeTruthy();
    });

    it("shows a partial-close fallback message when a qualified day has no matching closed trades", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      const cell = screen.getByTestId("pnl-day-2026-06-08");
      fireEvent.click(cell);
      const popover = screen.getByTestId("pnl-day-popover-2026-06-08");
      expect(within(popover).getByText("P&L from partial closes")).toBeTruthy();
    });

    it("clicking outside the popover closes it", () => {
      render(
        <div>
          <div data-testid="outside">outside</div>
          <PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />
        </div>,
      );
      fireEvent.click(screen.getByTestId("pnl-day-2026-06-08"));
      expect(screen.getByTestId("pnl-day-popover-2026-06-08")).toBeTruthy();
      fireEvent.mouseDown(screen.getByTestId("outside"));
      expect(screen.queryByTestId("pnl-day-popover-2026-06-08")).toBeNull();
    });

    it("weekly card shows the week label, P&L, traded days, and win rate (break-even trades excluded from the denominator)", () => {
      const trades = [
        makeTrade(0, {
          closeTime: "2026-06-08 10:00:00",
          netPnl: 200,
          executions: [{ orderId: "wk-trade-1", time: "2026-06-08 09:00:00", side: "buy", quantity: 1, price: 10, commission: 0 }],
        }),
        makeTrade(1, {
          closeTime: "2026-06-08 11:00:00",
          netPnl: -30, // within the $150 break-even band -> excluded from win rate
          executions: [{ orderId: "wk-trade-2", time: "2026-06-08 09:30:00", side: "sell", quantity: 1, price: 10, commission: 0 }],
        }),
      ];
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={trades} />);
      const card = screen.getByTestId("pnl-week-card-1");
      expect(within(card).getByText("Week 2")).toBeTruthy();
      expect(within(card).getByText("+$200")).toBeTruthy();
      expect(within(card).getByText("1 day")).toBeTruthy();
      expect(within(card).getByText("100%")).toBeTruthy();
    });

    it("weekly card falls back to — when no closed trades match the traded week", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      const card = screen.getByTestId("pnl-week-card-1");
      expect(within(card).getByText("—")).toBeTruthy();
    });

    it("monthly stats show the month total and traded days, and update on prev navigation", () => {
      render(<PnlCalendar dailyPnl={twoMonths} closedTrades={[]} />);
      const stats = screen.getByTestId("calendar-month-stats");
      expect(within(stats).getByText("$170")).toBeTruthy();
      expect(within(stats).getByText("2 days")).toBeTruthy();

      fireEvent.click(screen.getByTestId("calendar-prev"));
      const statsAfter = screen.getByTestId("calendar-month-stats");
      expect(within(statsAfter).getByText("$50")).toBeTruthy();
      expect(within(statsAfter).getByText("2 days")).toBeTruthy();
    });
  });

  it("DayWins renders the win-days ring, sessions, best/worst day, and weekday chart cards", () => {
    render(
      <DayWins dayWins={stats.dayWins} weekdayStats={stats.weekdayStats} sessionStats={stats.sessionStats} />,
    );
    expect(screen.getByTestId("day-wins")).toBeTruthy();
    expect(screen.getByTestId("windays-card")).toBeTruthy();
    expect(screen.getByTestId("sessions-card")).toBeTruthy();
    expect(screen.getByTestId("bestworst-card")).toBeTruthy();
    expect(screen.getByTestId("weekday-chart")).toBeTruthy();
  });

  it("Breakdowns renders per-symbol and per-direction rows, with the broker prefix stripped from the symbol", () => {
    render(<Breakdowns bySymbol={stats.bySymbol} byDirection={stats.byDirection} />);
    expect(screen.getByTestId("breakdown-by-symbol")).toBeTruthy();
    expect(screen.getByTestId("breakdown-by-direction")).toBeTruthy();
    expect(screen.getByText("BTCUSDT")).toBeTruthy();
    expect(screen.getByText("DJ30")).toBeTruthy();
    expect(screen.queryByText(/BINANCE:BTCUSDT/)).toBeNull();
  });

  it("TradesTable shows the 3 fixture trade rows", () => {
    render(<TradesTable trades={closed} />);
    const table = screen.getByTestId("trades-table");
    for (const trade of closed) {
      expect(within(table).getByTestId(`trade-row-${trade.executions[0]!.orderId}`)).toBeTruthy();
    }
  });

  it("expanding the BTCUSDT long row reveals its 4 executions and rotates its chevron (AE1)", () => {
    const longTrade = closed.find((t) => t.symbol === "BINANCE:BTCUSDT" && t.direction === "long");
    expect(longTrade).toBeTruthy();
    const key = longTrade!.executions[0]!.orderId;
    render(<TradesTable trades={closed} />);
    const row = screen.getByTestId(`trade-row-${key}`);
    const chevron = screen.getByTestId(`trade-chevron-${key}`);
    expect(chevron.className).not.toContain("expanded");
    fireEvent.click(row);
    expect(chevron.className).toContain("expanded");
    const executions = screen.getByTestId(`executions-${key}`);
    const bodyRows = within(executions).getAllByRole("row").slice(1); // drop header row
    expect(bodyRows).toHaveLength(4);
  });

  describe("TradesTable pagination", () => {
    it("shows 10 rows plus a Load more button for 25 trades; loading more grows to 20, then all 25 with no button", () => {
      const trades = Array.from({ length: 25 }, (_, i) => makeTrade(i));
      render(<TradesTable trades={trades} />);
      const table = screen.getByTestId("trades-table");
      expect(within(table).getAllByTestId(/^trade-row-/)).toHaveLength(10);

      fireEvent.click(screen.getByTestId("load-more-trades"));
      expect(within(screen.getByTestId("trades-table")).getAllByTestId(/^trade-row-/)).toHaveLength(20);

      fireEvent.click(screen.getByTestId("load-more-trades"));
      expect(within(screen.getByTestId("trades-table")).getAllByTestId(/^trade-row-/)).toHaveLength(25);
      expect(screen.queryByTestId("load-more-trades")).toBeNull();
    });

    it("shows no Load more button for 10 or fewer trades", () => {
      const trades = Array.from({ length: 8 }, (_, i) => makeTrade(i));
      render(<TradesTable trades={trades} />);
      expect(screen.queryByTestId("load-more-trades")).toBeNull();
    });

    it("keeps an expanded row's executions visible after Load more", () => {
      const trades = Array.from({ length: 15 }, (_, i) => makeTrade(i));
      render(<TradesTable trades={trades} />);
      const firstKey = "order-14"; // most recent close time sorts first
      fireEvent.click(screen.getByTestId(`trade-row-${firstKey}`));
      expect(screen.getByTestId(`executions-${firstKey}`)).toBeTruthy();
      fireEvent.click(screen.getByTestId("load-more-trades"));
      expect(screen.getByTestId(`executions-${firstKey}`)).toBeTruthy();
    });
  });

  describe("TradesTable filter and export", () => {
    const trades = [
      makeTrade(0, { symbol: "AAA", direction: "long" }),
      makeTrade(1, { symbol: "AAA", direction: "short" }),
      makeTrade(2, { symbol: "BBB", direction: "long" }),
    ];

    it("filtering by symbol shows only that symbol's trades and resets pagination", () => {
      render(<TradesTable trades={trades} />);
      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "AAA" } });
      const table = screen.getByTestId("trades-table");
      expect(within(table).getAllByTestId(/^trade-row-/)).toHaveLength(2);
    });

    it("actually resets an expanded page count when a filter changes", () => {
      // 15 AAA trades (so "Load more" grows past PAGE_SIZE) plus 1 BBB trade.
      const manyTrades = [
        ...Array.from({ length: 15 }, (_, i) => makeTrade(i, { symbol: "AAA", direction: "long" })),
        makeTrade(15, { symbol: "BBB", direction: "long" }),
      ];
      render(<TradesTable trades={manyTrades} />);
      fireEvent.click(screen.getByTestId("load-more-trades"));
      expect(within(screen.getByTestId("trades-table")).getAllByTestId(/^trade-row-/)).toHaveLength(16);

      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "BBB" } });
      // If the visibleCount reset were removed, the previously-expanded page size (15)
      // would still be applied, but there's only 1 BBB row to show either way -- so
      // assert against AAA (16 rows) to prove the reset actually fires.
      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "AAA" } });
      expect(within(screen.getByTestId("trades-table")).getAllByTestId(/^trade-row-/)).toHaveLength(10);
    });

    it("direction filter composes with symbol filter", () => {
      render(<TradesTable trades={trades} />);
      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "AAA" } });
      fireEvent.change(screen.getByTestId("filter-direction"), { target: { value: "short" } });
      const table = screen.getByTestId("trades-table");
      const rows = within(table).getAllByTestId(/^trade-row-/);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textContent).toContain("short");
    });

    it("zero matches shows an empty message and disables Export", () => {
      render(<TradesTable trades={trades} />);
      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "BBB" } });
      fireEvent.change(screen.getByTestId("filter-direction"), { target: { value: "short" } });
      expect(screen.getByTestId("trades-table-no-matches")).toBeTruthy();
      expect((screen.getByTestId("export-trades") as HTMLButtonElement).disabled).toBe(true);
    });

    it("Export generates a CSV of exactly the filtered rows in table order", () => {
      const csv = buildTradesCsv([trades[0]!, trades[1]!]);
      const lines = csv.split("\n");
      expect(lines[0]).toBe("Symbol,Direction,Quantity,Close Time,Net P&L");
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain("AAA");
      expect(lines[1]).toContain("long");
      expect(lines[2]).toContain("AAA");
      expect(lines[2]).toContain("short");
    });

    it("neutralizes formula-injection prefixes in exported fields", () => {
      const csv = buildTradesCsv([makeTrade(0, { symbol: "=1+1", direction: "long" })]);
      const lines = csv.split("\n");
      expect(lines[1]!.startsWith("'=1+1")).toBe(true);
    });

    it("clicking Export triggers a Blob download with the filtered CSV content", () => {
      const createObjectURL = vi.fn().mockReturnValue("blob:mock");
      const revokeObjectURL = vi.fn();
      const parts: unknown[][] = [];
      class SpyBlob {
        constructor(blobParts: unknown[]) {
          parts.push(blobParts);
        }
      }
      vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
      vi.stubGlobal("Blob", SpyBlob);
      // jsdom attempts real navigation on an <a> click; the component's download link
      // is never meant to actually navigate under test, so no-op it here.
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

      render(<TradesTable trades={trades} />);
      fireEvent.change(screen.getByTestId("filter-symbol"), { target: { value: "AAA" } });
      fireEvent.click(screen.getByTestId("export-trades"));

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const csvText = parts[0]![0] as string;
      expect(csvText.split("\n")).toHaveLength(3); // header + 2 AAA rows

      clickSpy.mockRestore();
      vi.unstubAllGlobals();
    });
  });
});

describe("ImportCsvButton", () => {
  function selectFile() {
    const input = screen.getByTestId("upload-input") as HTMLInputElement;
    const file = new File(["a,b\n1,2"], "trades.csv", { type: "text/csv" });
    Object.defineProperty(input, "files", { value: [file] });
    fireEvent.change(input);
  }

  it("uploads the chosen file and refreshes the summary", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const onUploaded = vi.fn();

    render(<ImportCsvButton onUploaded={onUploaded} />);
    selectFile();

    await vi.waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith("/api/upload", expect.objectContaining({ method: "POST" }));

    vi.unstubAllGlobals();
  });

  it("disables the button and shows an activity label while the upload is pending", async () => {
    let resolveFetch!: (value: unknown) => void;
    const fetchMock = vi.fn().mockReturnValue(new Promise((resolve) => (resolveFetch = resolve)));
    vi.stubGlobal("fetch", fetchMock);

    render(<ImportCsvButton onUploaded={() => {}} />);
    selectFile();

    const button = await screen.findByText("Uploading…");
    expect((button as HTMLButtonElement).disabled).toBe(true);

    resolveFetch({ ok: true, json: async () => ({}) });
    await vi.waitFor(() => expect(screen.getByTestId("import-csv-button").textContent).toBe("Import CSV"));

    vi.unstubAllGlobals();
  });

  it("surfaces a failed upload as an error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "boom" }) });
    vi.stubGlobal("fetch", fetchMock);

    render(<ImportCsvButton onUploaded={() => {}} />);
    selectFile();

    expect(await screen.findByTestId("upload-error")).toHaveProperty("textContent", "boom");

    vi.unstubAllGlobals();
  });
});

describe("RefreshButton", () => {
  function jsonResponse(body: unknown) {
    return { ok: true, json: async () => body };
  }

  it("clicking fires POST /api/refresh and shows the Refreshing… label while status is running", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "running" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<RefreshButton onRefreshed={() => {}} />);
    fireEvent.click(screen.getByTestId("refresh-button"));

    const button = await screen.findByText("Refreshing…");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/refresh", expect.objectContaining({ method: "POST" }));

    vi.unstubAllGlobals();
  });

  it("done status triggers onRefreshed and shows a success indicator", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ status: "running" }))
      .mockResolvedValueOnce(jsonResponse({ status: "done", files: ["a.csv"] }));
    vi.stubGlobal("fetch", fetchMock);
    const onRefreshed = vi.fn();

    render(<RefreshButton onRefreshed={onRefreshed} />);
    fireEvent.click(screen.getByTestId("refresh-button"));
    await screen.findByText("Refreshing…");

    await screen.findByText("Success", {}, { timeout: 3000 });
    expect(onRefreshed).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it("shows distinct re-login copy for a session-expired error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ status: "running" }))
      .mockResolvedValueOnce(
        jsonResponse({ status: "error", kind: "session-expired", message: "session expired" }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<RefreshButton onRefreshed={() => {}} />);
    fireEvent.click(screen.getByTestId("refresh-button"));
    await screen.findByText("Refreshing…");

    const errorEl = await screen.findByTestId("refresh-error-session-expired", {}, { timeout: 3000 });
    expect(errorEl.textContent).toContain("npm run setup");
    expect(screen.queryByTestId("refresh-error")).toBeNull();

    vi.unstubAllGlobals();
  });

  it("shows generic failure copy (distinct from session-expired) for a non-session-expired error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ status: "running" }))
      .mockResolvedValueOnce(
        jsonResponse({ status: "error", kind: "ui-changed", message: "the export button moved" }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<RefreshButton onRefreshed={() => {}} />);
    fireEvent.click(screen.getByTestId("refresh-button"));
    await screen.findByText("Refreshing…");

    const errorEl = await screen.findByTestId("refresh-error", {}, { timeout: 3000 });
    expect(errorEl.textContent).toBe("the export button moved");
    expect(screen.queryByTestId("refresh-error-session-expired")).toBeNull();

    vi.unstubAllGlobals();
  });

  it("is disabled while running and does not fire a second POST on a second click", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "running" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<RefreshButton onRefreshed={() => {}} />);
    const button = screen.getByTestId("refresh-button");
    fireEvent.click(button);
    await screen.findByText("Refreshing…");

    const callsAfterFirstClick = fetchMock.mock.calls.length;
    fireEvent.click(button);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirstClick);

    vi.unstubAllGlobals();
  });
});

describe("blocks — empty state", () => {
  it("all blocks render sensibly with zero trades", () => {
    const stats = computeStats([], []);
    render(
      <div>
        <KpiRow kpis={stats.kpis} />
        <WinLossStats kpis={stats.kpis} />
        <EquityCurve equityCurve={stats.equityCurve} drawdown={stats.drawdown} tradeCount={stats.kpis.tradeCount} />
        <PnlCalendar dailyPnl={stats.dailyPnl} closedTrades={[]} />
        <DayWins dayWins={stats.dayWins} weekdayStats={stats.weekdayStats} sessionStats={stats.sessionStats} />
        <Breakdowns bySymbol={stats.bySymbol} byDirection={stats.byDirection} />
        <TradesTable trades={[]} />
      </div>,
    );
    expect(screen.getByTestId("kpi-row")).toBeTruthy();
    expect(screen.getByTestId("winloss-stats")).toBeTruthy();
    expect(screen.getByTestId("equity-curve-empty")).toBeTruthy();
    expect(screen.getByTestId("pnl-calendar-empty")).toBeTruthy();
    expect(screen.getByTestId("day-wins")).toBeTruthy();
    expect(screen.getByTestId("trades-table-empty")).toBeTruthy();
  });
});

describe("ThemeToggle", () => {
  // jsdom's window.localStorage getter is unreliable under this Node/vitest
  // combo (shadowed by Node's own experimental global), so stub a minimal
  // in-memory Storage for these tests.
  function makeMemoryStorage(): Storage {
    const store = new Map<string, string>();
    return {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
  }

  beforeEach(() => {
    vi.stubGlobal("localStorage", makeMemoryStorage());
  });

  afterEach(() => {
    delete document.documentElement.dataset.theme;
    vi.unstubAllGlobals();
  });

  it("toggles data-theme and persists the choice, flipping glyph and aria-label", () => {
    render(<ThemeToggle />);
    const btn = screen.getByTestId("theme-toggle");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(btn.textContent).toBe("☀");
    expect(btn.getAttribute("aria-label")).toBe("Switch to light theme");

    fireEvent.click(btn);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("pw-theme")).toBe("light");
    expect(btn.textContent).toBe("☾");
    expect(btn.getAttribute("aria-label")).toBe("Switch to dark theme");

    fireEvent.click(btn);
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem("pw-theme")).toBe("dark");
  });

  it("initializes in light state when dataset.theme is already light (simulating the inline bootstrap script)", () => {
    document.documentElement.dataset.theme = "light";
    render(<ThemeToggle />);
    const btn = screen.getByTestId("theme-toggle");
    expect(btn.textContent).toBe("☾");
    expect(btn.getAttribute("aria-label")).toBe("Switch to dark theme");
  });
});

describe("formatMoneyCompact", () => {
  it.each([
    [22600, "$22.6K"],
    [-532.8, "-$533"],
    [999, "$999"],
  ])("formats %d as %s", (n, expected) => {
    expect(formatMoneyCompact(n)).toBe(expected);
  });
});

describe("displaySymbol", () => {
  it.each([
    ["BINANCE:BTCUSDT", "BTCUSDT"],
    ["VANTAGE:DJ30", "DJ30"],
    ["AAPL", "AAPL"],
  ])("strips the broker prefix from %s -> %s", (raw, expected) => {
    expect(displaySymbol(raw)).toBe(expected);
  });

  it("TradesTable filter dropdown shows stripped symbols while the option value stays raw", () => {
    const trades = [makeTrade(0, { symbol: "BINANCE:BTCUSDT" })];
    render(<TradesTable trades={trades} />);
    const select = screen.getByTestId("filter-symbol") as HTMLSelectElement;
    const option = within(select).getByText("BTCUSDT") as HTMLOptionElement;
    expect(option.value).toBe("BINANCE:BTCUSDT");
  });
});
