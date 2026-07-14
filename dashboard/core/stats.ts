// Pure stats-computation functions over reconstructed closed trades and
// balance-history rows. No I/O, no TradingView-specific shapes.

import { ClosedTrade, OpenTrade } from "./trades.js";
import { BalanceRow, TradeDirection } from "./types.js";

export interface Kpis {
  netPnl: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  breakEvenCount: number;
  /** Echoes BREAK_EVEN_THRESHOLD so the UI can display it in tooltips. */
  breakEvenThreshold: number;
  /** wins / (wins + losses); break-even trades excluded from both sides. */
  winRate: number;
  /** Infinity when there are wins and zero gross loss; null when there are no trades at all. */
  profitFactor: number | null;
  expectancy: number;
  /** Net of fees (avg netPnl of winning trades). */
  avgWin: number;
  /** Net of fees (avg |netPnl| of losing trades). */
  avgLoss: number;
  totalFees: number;
}

export interface EquityPoint {
  time: string;
  balance: number;
}

export interface DailyPnl {
  date: string;
  pnl: number;
  tradeCount: number;
}

export interface DayWinStats {
  winDayPct: number;
  greenDays: number;
  breakEvenDays: number;
  redDays: number;
}

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export interface WeekdayStats {
  weekday: (typeof WEEKDAY_LABELS)[number];
  tradeCount: number;
  netPnl: number;
  /** Close-time ascending; first trade renders at the bar's bottom. */
  trades: Array<{ netPnl: number }>;
}

export type TradeSession = "EU session" | "US session" | "Gap time";

export interface SessionStats {
  session: TradeSession;
  tradeCount: number;
  netPnl: number;
}

export interface SymbolBreakdown {
  symbol: string;
  count: number;
  netPnl: number;
  winRate: number;
}

export interface DirectionBreakdown {
  direction: TradeDirection;
  count: number;
  netPnl: number;
  winRate: number;
}

export interface DrawdownPoint {
  time: string;
  /** Positive number: running peak balance minus balance at this point. */
  drawdown: number;
}

export interface DrawdownStats {
  maxDrawdown: number;
  /** maxDrawdown as a percentage of the running peak at the point it occurred. */
  maxDrawdownPct: number;
  avgDrawdown: number;
  series: DrawdownPoint[];
}

export interface Stats {
  kpis: Kpis;
  equityCurve: EquityPoint[];
  dailyPnl: DailyPnl[];
  dayWins: DayWinStats;
  weekdayStats: WeekdayStats[];
  sessionStats: SessionStats[];
  bySymbol: SymbolBreakdown[];
  byDirection: DirectionBreakdown[];
  drawdown: DrawdownStats;
}

export type TradeOutcome = "win" | "loss" | "breakEven";

/**
 * Fixed break-even band: |netPnl| under this is neither a win nor a loss.
 * Net of fees — netPnl already has commissions deducted (core/trades.ts).
 * A fixed constant (not derived from average loss) so historical
 * classifications never drift as new trades arrive.
 */
export const BREAK_EVEN_THRESHOLD = 150;

export function classifyTrade(t: ClosedTrade): TradeOutcome {
  if (Math.abs(t.netPnl) < BREAK_EVEN_THRESHOLD) return "breakEven";
  return t.netPnl > 0 ? "win" : "loss";
}

function isWin(t: ClosedTrade): boolean {
  return classifyTrade(t) === "win";
}
function isLoss(t: ClosedTrade): boolean {
  return classifyTrade(t) === "loss";
}

export function computeKpis(trades: ClosedTrade[], openTrades: OpenTrade[] = []): Kpis {
  const tradeCount = trades.length;
  // Open positions can carry realized P&L already banked to the account from
  // partial closes (scaling out) even though the position itself isn't flat
  // yet — that cash is real and must count toward net P&L, unlike the
  // position's unrealized P&L on its remaining quantity, which isn't
  // included here since it fluctuates with the live price (core/trades.ts).
  const openRealizedPnl = openTrades.reduce((sum, t) => sum + t.realizedPnl, 0);
  const openCommission = openTrades.reduce((sum, t) => sum + t.totalCommission, 0);
  const netPnl = trades.reduce((sum, t) => sum + t.netPnl, 0) + openRealizedPnl - openCommission;
  const totalFees = trades.reduce((sum, t) => sum + t.totalCommission, 0) + openCommission;

  const wins = trades.filter(isWin);
  const losses = trades.filter(isLoss);
  const breakEvenCount = tradeCount - wins.length - losses.length;
  // Fee-inclusive netPnl sums (not gross-of-fees P&L) for win/loss trades.
  const sumWinPnl = wins.reduce((sum, t) => sum + t.netPnl, 0);
  const sumLossPnl = Math.abs(losses.reduce((sum, t) => sum + t.netPnl, 0));

  const classifiedCount = wins.length + losses.length;
  const winRate = classifiedCount === 0 ? 0 : wins.length / classifiedCount;
  const avgWin = wins.length === 0 ? 0 : sumWinPnl / wins.length;
  const avgLoss = losses.length === 0 ? 0 : sumLossPnl / losses.length;

  let profitFactor: number | null;
  if (tradeCount === 0) {
    profitFactor = null;
  } else if (sumLossPnl === 0) {
    profitFactor = sumWinPnl === 0 ? null : Infinity;
  } else {
    profitFactor = sumWinPnl / sumLossPnl;
  }

  // Mean netPnl per trade (not winRate*avgWin - lossRate*avgLoss): that formula
  // would silently drop break-even trades' actual P&L now that winRate/lossRate
  // are computed over classifiedCount (wins+losses) rather than tradeCount.
  const expectancy = tradeCount === 0 ? 0 : netPnl / tradeCount;

  return {
    netPnl,
    tradeCount,
    winCount: wins.length,
    lossCount: losses.length,
    breakEvenCount,
    breakEvenThreshold: BREAK_EVEN_THRESHOLD,
    winRate,
    profitFactor,
    expectancy,
    avgWin,
    avgLoss,
    totalFees,
  };
}

export function computeEquityCurve(balanceHistory: BalanceRow[]): EquityPoint[] {
  const sorted = [...balanceHistory].sort((a, b) => a.time.localeCompare(b.time));
  return sorted.map((row) => ({ time: row.time, balance: row.balanceAfter }));
}

function toCalendarDate(timestamp: string): string {
  // Timestamps have no timezone marker; treat as-is, no conversion.
  return timestamp.slice(0, 10);
}

/**
 * Daily P&L is aggregated from balance-history rows (the P&L authority),
 * grouped by calendar day of each row's own timestamp — not by a trade's
 * overall close time. This matters for trades that close in multiple
 * partial fills on different days: each partial close (and its commission)
 * lands on its own day, e.g. a trade whose first partial close posts on
 * 2026-07-04 contributes to the 2026-07-04 calendar cell even though the
 * trade's final close happens later. Summing every balance row's realized
 * P&L (both close gains and commission costs, which are already signed)
 * per day yields that day's net P&L directly.
 */
export function computeDailyPnl(balanceHistory: BalanceRow[]): DailyPnl[] {
  const byDate = new Map<string, { pnl: number; closeCount: number }>();
  for (const row of balanceHistory) {
    const date = toCalendarDate(row.time);
    const entry = byDate.get(date) ?? { pnl: 0, closeCount: 0 };
    entry.pnl += row.realizedPnl;
    if (row.action.kind === "close") entry.closeCount += 1;
    byDate.set(date, entry);
  }
  return Array.from(byDate.entries())
    .map(([date, v]) => ({ date, pnl: v.pnl, tradeCount: v.closeCount }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function dayOutcome(pnl: number): TradeOutcome {
  if (Math.abs(pnl) < BREAK_EVEN_THRESHOLD) return "breakEven";
  return pnl > 0 ? "win" : "loss";
}

/** Break-even days are excluded from winDayPct's denominator. */
export function computeDayWinStats(dailyPnl: DailyPnl[]): DayWinStats {
  if (dailyPnl.length === 0) {
    return { winDayPct: 0, greenDays: 0, breakEvenDays: 0, redDays: 0 };
  }
  const classified = dailyPnl.map((d) => dayOutcome(d.pnl));
  const greenDays = classified.filter((o) => o === "win").length;
  const redDays = classified.filter((o) => o === "loss").length;
  const breakEvenDays = classified.filter((o) => o === "breakEven").length;
  const winDayPct = greenDays + redDays === 0 ? 0 : greenDays / (greenDays + redDays);

  return { winDayPct, greenDays, breakEvenDays, redDays };
}

/**
 * Weekday from a trade's close timestamp, built from the raw date-part
 * numbers (not `new Date(dateOnlyString)`, which JS parses as UTC and can
 * shift the calendar day) — same local-date convention the calendar uses.
 */
function weekdayIndexMondayFirst(timestamp: string): number {
  const [y, m, d] = timestamp.slice(0, 10).split("-").map(Number);
  const jsDay = new Date(y!, m! - 1, d!).getDay(); // 0=Sun..6=Sat, local
  return (jsDay + 6) % 7; // 0=Mon..6=Sun
}

export function computeWeekdayStats(closedTrades: ClosedTrade[]): WeekdayStats[] {
  const sorted = [...closedTrades].sort((a, b) => a.closeTime.localeCompare(b.closeTime));
  const buckets: Array<{ netPnl: number; trades: Array<{ netPnl: number }> }> = Array.from(
    { length: 7 },
    () => ({ netPnl: 0, trades: [] }),
  );
  for (const t of sorted) {
    const bucket = buckets[weekdayIndexMondayFirst(t.closeTime)]!;
    bucket.netPnl += t.netPnl;
    bucket.trades.push({ netPnl: t.netPnl });
  }
  return WEEKDAY_LABELS.map((weekday, i) => ({
    weekday,
    tradeCount: buckets[i]!.trades.length,
    netPnl: buckets[i]!.netPnl,
    trades: buckets[i]!.trades,
  }));
}

/**
 * Classifies a trade's open time into a fixed IST session. Raw timestamps
 * are UTC instants (no zone marker); converted via Intl with an explicit
 * Asia/Kolkata timeZone rather than hand-adding +5:30, so DST-free IST is
 * always correct regardless of the host machine's timezone.
 */
function classifySession(openTime: string): TradeSession {
  const utcDate = new Date(`${openTime.replace(" ", "T")}Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(utcDate);
  const hh = Number(parts.find((p) => p.type === "hour")!.value);
  const mm = Number(parts.find((p) => p.type === "minute")!.value);
  const minuteOfDay = hh * 60 + mm;

  if (minuteOfDay >= 12 * 60 + 30 && minuteOfDay < 15 * 60 + 30) return "EU session";
  if (minuteOfDay >= 19 * 60 && minuteOfDay < 21 * 60 + 30) return "US session";
  return "Gap time";
}

export function computeSessionStats(closedTrades: ClosedTrade[]): SessionStats[] {
  const sessions: TradeSession[] = ["EU session", "US session", "Gap time"];
  const agg = new Map<TradeSession, { tradeCount: number; netPnl: number }>(
    sessions.map((s) => [s, { tradeCount: 0, netPnl: 0 }]),
  );
  for (const t of closedTrades) {
    const entry = agg.get(classifySession(t.openTime))!;
    entry.tradeCount += 1;
    entry.netPnl += t.netPnl;
  }
  return sessions.map((session) => ({ session, ...agg.get(session)! }));
}

export function computeSymbolBreakdown(trades: ClosedTrade[]): SymbolBreakdown[] {
  const bySymbol = new Map<string, ClosedTrade[]>();
  for (const t of trades) {
    const list = bySymbol.get(t.symbol) ?? [];
    list.push(t);
    bySymbol.set(t.symbol, list);
  }
  return Array.from(bySymbol.entries()).map(([symbol, list]) => {
    const wins = list.filter(isWin).length;
    const losses = list.filter(isLoss).length;
    return {
      symbol,
      count: list.length,
      netPnl: list.reduce((sum, t) => sum + t.netPnl, 0),
      winRate: wins + losses === 0 ? 0 : wins / (wins + losses),
    };
  });
}

export function computeDirectionBreakdown(trades: ClosedTrade[]): DirectionBreakdown[] {
  const directions: TradeDirection[] = ["long", "short"];
  return directions.map((direction) => {
    const list = trades.filter((t) => t.direction === direction);
    const wins = list.filter(isWin).length;
    const losses = list.filter(isLoss).length;
    return {
      direction,
      count: list.length,
      netPnl: list.reduce((sum, t) => sum + t.netPnl, 0),
      winRate: wins + losses === 0 ? 0 : wins / (wins + losses),
    };
  });
}

/**
 * Walks the equity curve tracking a running peak balance; drawdown at each
 * point is peak minus current balance. maxDrawdownPct is expressed against
 * the peak in force at the point the max drawdown occurred (not the account's
 * starting capital), matching how drawdown is conventionally quoted.
 */
export function computeDrawdown(equityCurve: EquityPoint[]): DrawdownStats {
  if (equityCurve.length === 0) {
    return { maxDrawdown: 0, maxDrawdownPct: 0, avgDrawdown: 0, series: [] };
  }

  let peak = equityCurve[0]!.balance;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let sumDrawdown = 0;
  const series: DrawdownPoint[] = [];

  for (const point of equityCurve) {
    peak = Math.max(peak, point.balance);
    const drawdown = peak - point.balance;
    sumDrawdown += drawdown;
    series.push({ time: point.time, drawdown });
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
      maxDrawdownPct = peak === 0 ? 0 : (drawdown / peak) * 100;
    }
  }

  return { maxDrawdown, maxDrawdownPct, avgDrawdown: sumDrawdown / equityCurve.length, series };
}

export function computeStats(
  trades: ClosedTrade[],
  balanceHistory: BalanceRow[],
  openTrades: OpenTrade[] = [],
): Stats {
  const dailyPnl = computeDailyPnl(balanceHistory);
  const kpis = computeKpis(trades, openTrades);
  const equityCurve = computeEquityCurve(balanceHistory);
  const drawdown = computeDrawdown(equityCurve);
  return {
    kpis,
    equityCurve,
    dailyPnl,
    dayWins: computeDayWinStats(dailyPnl),
    weekdayStats: computeWeekdayStats(trades),
    sessionStats: computeSessionStats(trades),
    bySymbol: computeSymbolBreakdown(trades),
    byDirection: computeDirectionBreakdown(trades),
    drawdown,
  };
}
