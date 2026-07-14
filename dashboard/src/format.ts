/** Shared money formatting for dashboard blocks. */
export function formatMoney(
  n: number,
  opts: { decimals?: number; showPlus?: boolean } = {},
): string {
  const { decimals = 2, showPlus = true } = opts;
  const sign = n < 0 ? "-" : showPlus ? "+" : "";
  return `${sign}$${Math.abs(n).toFixed(decimals)}`;
}

/** CSS class for a signed value: green/red for positive/negative, neutral otherwise. */
export function moneyClass(n: number): string {
  if (n > 0) return "value positive";
  if (n < 0) return "value negative";
  return "value";
}

const numberFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** At most 2 decimals; integers stay clean (50, not 50.00). */
export function formatNumber(n: number): string {
  return numberFmt.format(n);
}

/** Compact money for stat lines: $22.6K above 1000, plain dollars below. */
export function formatMoneyCompact(n: number): string {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

/** Profit factor: "—" when undefined (no trades), "∞" when unbounded (zero gross loss). */
export function formatProfitFactor(pf: number | null): string {
  if (pf === null) return "—";
  if (!Number.isFinite(pf)) return "∞";
  return pf.toFixed(2);
}

/** "BINANCE:BTCUSDT" -> "BTCUSDT". Display only; raw symbol stays the data key. */
export function displaySymbol(symbol: string): string {
  const colonIndex = symbol.indexOf(":");
  return colonIndex === -1 ? symbol : symbol.slice(colonIndex + 1);
}
