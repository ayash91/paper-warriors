import { useEffect, useRef, useState } from "react";
import { classifyTrade, dayOutcome, DailyPnl } from "../../core/stats.js";
import { ClosedTrade } from "../../core/trades.js";
import { displaySymbol, formatMoney, formatMoneyCompact, formatNumber, moneyClass } from "../format.js";

export interface PnlCalendarProps {
  dailyPnl: DailyPnl[];
  closedTrades: ClosedTrade[];
}

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Week"];

interface DayCell {
  date: string;
  pnl: number;
  tradeCount: number;
}

interface WeekStats {
  pnl: number;
  tradedDays: number;
  winTrades: number;
  totalTrades: number;
}

interface MonthGrid {
  monthLabel: string;
  /** 7 weekday cells (or null for days outside the month) plus a trailing weekly summary card. */
  weeks: Array<Array<DayCell | null>>;
  weekStats: WeekStats[];
  monthPnl: number;
  monthTradedDays: number;
}

function buildMonthGrids(dailyPnl: DailyPnl[], closedTrades: ClosedTrade[]): MonthGrid[] {
  const byDate = new Map(dailyPnl.map((d) => [d.date, d]));
  const months = Array.from(new Set(dailyPnl.map((d) => d.date.slice(0, 7)))).sort();

  // Weekly win rate = winning closed trades / (winning + losing) closed trades
  // closing that week; break-even trades are excluded from both sides. "—"
  // when zero classified trades (covers partial-close cases where dailyPnl is
  // populated but no trade's closeTime falls in the week).
  const tradeStatsByDate = new Map<string, { wins: number; total: number }>();
  for (const t of closedTrades) {
    const date = t.closeTime.slice(0, 10);
    const s = tradeStatsByDate.get(date) ?? { wins: 0, total: 0 };
    const outcome = classifyTrade(t);
    if (outcome === "breakEven") continue;
    s.total += 1;
    if (outcome === "win") s.wins += 1;
    tradeStatsByDate.set(date, s);
  }

  return months.map((month) => {
    const [yearStr, monthStr] = month.split("-") as [string, string];
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7;

    const cells: Array<DayCell | null> = Array(firstWeekday).fill(null);
    for (let day = 1; day <= daysInMonth; day++) {
      const date = `${month}-${String(day).padStart(2, "0")}`;
      const entry = byDate.get(date);
      cells.push({ date, pnl: entry?.pnl ?? 0, tradeCount: entry?.tradeCount ?? 0 });
    }
    while (cells.length % 7 !== 0) cells.push(null);

    const weeks: MonthGrid["weeks"] = [];
    const weekStats: WeekStats[] = [];
    let monthPnl = 0;
    let monthTradedDays = 0;
    for (let i = 0; i < cells.length; i += 7) {
      const week = cells.slice(i, i + 7);
      weeks.push(week);

      let pnl = 0;
      let tradedDays = 0;
      let winTrades = 0;
      let totalTrades = 0;
      for (const cell of week) {
        if (!cell) continue;
        pnl += cell.pnl;
        if (cell.tradeCount > 0 || cell.pnl !== 0) tradedDays += 1;
        const ts = tradeStatsByDate.get(cell.date);
        if (ts) {
          winTrades += ts.wins;
          totalTrades += ts.total;
        }
      }
      weekStats.push({ pnl, tradedDays, winTrades, totalTrades });
      monthPnl += pnl;
      monthTradedDays += tradedDays;
    }

    const monthLabel = new Date(year, monthIndex, 1).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });

    return { monthLabel, weeks, weekStats, monthPnl, monthTradedDays };
  });
}

function dayLabel(date: string): string {
  const [, month, day] = date.split("-") as [string, string, string];
  return new Date(Number(date.slice(0, 4)), Number(month) - 1, Number(day)).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

interface DayDetailProps {
  cell: DayCell;
  trades: ClosedTrade[];
  onClose: () => void;
}

function DayDetail({ cell, trades, onClose }: DayDetailProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [onClose]);

  return (
    <div className="pnl-day-popover" ref={ref} data-testid={`pnl-day-popover-${cell.date}`}>
      <div className="pnl-day-popover-header">
        {dayLabel(cell.date)} — {formatMoney(cell.pnl, { decimals: 2 })} · {cell.tradeCount}{" "}
        {cell.tradeCount === 1 ? "trade" : "trades"}
      </div>
      {trades.length === 0 ? (
        <div className="pnl-day-popover-empty">P&amp;L from partial closes</div>
      ) : (
        <div className="pnl-day-popover-list">
          {trades.map((trade) => (
            <div className="pnl-day-popover-row" key={trade.executions[0]?.orderId ?? trade.closeTime}>
              <span>{displaySymbol(trade.symbol)}</span>
              <span className={`direction-pill ${trade.direction}`}>{trade.direction}</span>
              <span>{formatNumber(trade.quantity)}</span>
              <span className={trade.netPnl >= 0 ? "value positive" : "value negative"}>
                {formatMoney(trade.netPnl)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PnlCalendar({ dailyPnl, closedTrades }: PnlCalendarProps) {
  const months = buildMonthGrids(dailyPnl, closedTrades);
  const latestIndex = months.length - 1;
  const [monthIndex, setMonthIndex] = useState(latestIndex);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const hadDataRef = useRef(latestIndex >= 0);

  // Data can arrive after mount (e.g. a first-ever CSV import while this
  // component is already rendered with no data) -- jump to the new latest
  // month instead of staying pinned to the stale initial index.
  useEffect(() => {
    if (!hadDataRef.current && latestIndex >= 0) {
      setMonthIndex(latestIndex);
    }
    hadDataRef.current = latestIndex >= 0;
  }, [latestIndex]);

  const activeIndex = Math.max(0, Math.min(monthIndex, latestIndex));

  if (dailyPnl.length === 0) {
    return (
      <div className="panel panel-calendar">
        <h2>Daily P&amp;L</h2>
        <div className="empty-state" data-testid="pnl-calendar-empty">
          No trading days yet.
        </div>
      </div>
    );
  }

  const month = months[activeIndex]!;
  const canGoPrev = activeIndex > 0;
  const canGoNext = activeIndex < latestIndex;

  return (
    <div className="panel panel-calendar">
      <div className="panel-header">
        <h2>Daily P&amp;L</h2>
      </div>
      <div className="calendar-nav">
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => setMonthIndex((i) => i - 1)}
          disabled={!canGoPrev}
          data-testid="calendar-prev"
          aria-label="Previous month"
        >
          ‹
        </button>
        <div className="pnl-month-label">{month.monthLabel}</div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => setMonthIndex((i) => i + 1)}
          disabled={!canGoNext}
          data-testid="calendar-next"
          aria-label="Next month"
        >
          ›
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setMonthIndex(latestIndex)}
          disabled={!canGoNext}
          data-testid="calendar-today"
        >
          Today
        </button>
        <div className="calendar-month-stats" data-testid="calendar-month-stats">
          <span className="calendar-month-stats-label">Monthly stats:</span>
          <span className={`calendar-badge ${month.monthPnl >= 0 ? "calendar-badge-green" : "calendar-badge-red"}`}>
            {formatMoneyCompact(month.monthPnl)}
          </span>
          <span className="calendar-badge calendar-badge-accent">
            {month.monthTradedDays} {month.monthTradedDays === 1 ? "day" : "days"}
          </span>
        </div>
      </div>
      <div data-testid="pnl-calendar" className="pnl-calendar-scroll">
        <div className="pnl-month" key={month.monthLabel}>
          <div className="pnl-calendar-grid pnl-calendar-header">
            {WEEKDAY_LABELS.map((label) => (
              <div key={label} className="pnl-weekday-label">
                {label}
              </div>
            ))}
          </div>
          {month.weeks.map((week, weekIdx) => (
            <div className="pnl-calendar-grid" key={weekIdx}>
              {week.map((cell, cellIdx) => {
                if (cell === null) return <div key={cellIdx} className="pnl-day pnl-day-empty" />;
                const qualified = cell.pnl !== 0 || cell.tradeCount > 0;
                const outcome = qualified ? dayOutcome(cell.pnl) : "flat";
                return (
                  <div
                    key={cell.date}
                    className={`pnl-day ${outcome === "breakEven" ? "break-even" : outcome}`}
                    data-testid={`pnl-day-${cell.date}`}
                    data-outcome={outcome}
                    role={qualified ? "button" : undefined}
                    tabIndex={qualified ? 0 : undefined}
                    aria-expanded={qualified ? selectedDate === cell.date : undefined}
                    onClick={qualified ? () => setSelectedDate((d) => (d === cell.date ? null : cell.date)) : undefined}
                    style={{ position: "relative" }}
                  >
                    <span className="pnl-day-date">{cell.date.slice(8)}</span>
                    <span className="pnl-day-amount">{formatMoney(cell.pnl, { decimals: 0 })}</span>
                    {cell.tradeCount > 0 && (
                      <span className="pnl-day-trades">
                        {cell.tradeCount} {cell.tradeCount === 1 ? "trade" : "trades"}
                      </span>
                    )}
                    {selectedDate === cell.date && (
                      <DayDetail
                        cell={cell}
                        trades={closedTrades.filter((t) => t.closeTime.slice(0, 10) === cell.date)}
                        onClose={() => setSelectedDate(null)}
                      />
                    )}
                  </div>
                );
              })}
              {(() => {
                const ws = month.weekStats[weekIdx]!;
                return (
                  <div className="pnl-week-card" data-testid={`pnl-week-card-${weekIdx}`}>
                    <span className="pnl-week-card-label">Week {weekIdx + 1}</span>
                    <span className={`pnl-week-card-pnl ${moneyClass(ws.pnl)}`}>
                      {formatMoney(ws.pnl, { decimals: 0 })}
                    </span>
                    <span className="pnl-week-card-meta">
                      <span className="pnl-week-card-days">
                        {ws.tradedDays} {ws.tradedDays === 1 ? "day" : "days"}
                      </span>
                      <span className="pnl-week-card-winrate">
                        {ws.totalTrades > 0 ? `${Math.round((ws.winTrades / ws.totalTrades) * 100)}%` : "—"}
                      </span>
                    </span>
                  </div>
                );
              })()}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
