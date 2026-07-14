import { Fragment, useMemo, useState } from "react";
import { ClosedTrade } from "../../core/trades.js";
import { displaySymbol, formatMoney, formatNumber } from "../format.js";

export interface TradesTableProps {
  trades: ClosedTrade[];
}

const PAGE_SIZE = 10;

type DirectionFilter = "all" | "long" | "short";

/** First execution's orderId is unique per order and stable across sort/filter. */
function tradeKey(trade: ClosedTrade): string {
  return trade.executions[0]?.orderId ?? trade.closeTime;
}

function sortByCloseTimeDesc(trades: ClosedTrade[]): ClosedTrade[] {
  return [...trades].sort((a, b) => (a.closeTime < b.closeTime ? 1 : a.closeTime > b.closeTime ? -1 : 0));
}

function csvField(value: string | number): string {
  let str = String(value);
  // Neutralize CSV/formula injection (CWE-1236): a symbol from an imported
  // CSV could start with =, +, -, or @, which spreadsheet apps execute as
  // a formula when the exported file is reopened.
  if (/^[=+\-@]/.test(str)) str = `'${str}`;
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** CSV of trade rows (not executions), in the given table order. Exported for unit testing. */
export function buildTradesCsv(trades: ClosedTrade[]): string {
  const header = ["Symbol", "Direction", "Quantity", "Close Time", "Net P&L"];
  const rows = trades.map((t) => [t.symbol, t.direction, t.quantity, t.closeTime, t.netPnl.toFixed(2)]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n");
}

function downloadCsv(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function TradesTable({ trades }: TradesTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [symbolFilter, setSymbolFilter] = useState("all");
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>("all");

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const symbols = useMemo(() => Array.from(new Set(trades.map((t) => t.symbol))).sort(), [trades]);

  const filtered = trades.filter(
    (t) =>
      (symbolFilter === "all" || t.symbol === symbolFilter) &&
      (directionFilter === "all" || t.direction === directionFilter),
  );
  const sorted = sortByCloseTimeDesc(filtered);
  const visible = sorted.slice(0, visibleCount);

  const updateFilter = (update: () => void) => {
    update();
    setVisibleCount(PAGE_SIZE);
  };

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Recent Closed Trades</h2>
        <div className="panel-header-actions">
          <button
            type="button"
            className="btn"
            data-testid="export-trades"
            disabled={sorted.length === 0}
            onClick={() => downloadCsv(buildTradesCsv(sorted), "trades.csv")}
          >
            Export
          </button>
        </div>
      </div>
      {trades.length > 0 && (
        <div className="trades-filter-row">
          <select
            value={symbolFilter}
            onChange={(e) => updateFilter(() => setSymbolFilter(e.target.value))}
            data-testid="filter-symbol"
          >
            <option value="all">All Symbols</option>
            {symbols.map((s) => (
              <option key={s} value={s}>
                {displaySymbol(s)}
              </option>
            ))}
          </select>
          <select
            value={directionFilter}
            onChange={(e) => updateFilter(() => setDirectionFilter(e.target.value as DirectionFilter))}
            data-testid="filter-direction"
          >
            <option value="all">All Directions</option>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
        </div>
      )}
      {trades.length === 0 ? (
        <div className="empty-state" data-testid="trades-table-empty">
          No closed trades yet.
        </div>
      ) : sorted.length === 0 ? (
        <div className="empty-state" data-testid="trades-table-no-matches">
          No trades match the current filters.
        </div>
      ) : (
        <>
          <div className="table-scroll">
          <table className="trades-table" data-testid="trades-table">
            <thead>
              <tr>
                <th></th>
                <th>Symbol</th>
                <th>Direction</th>
                <th className="numeric">Quantity</th>
                <th>Close Time</th>
                <th className="numeric">Net P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((trade) => {
                const key = tradeKey(trade);
                const isExpanded = expanded.has(key);
                return (
                  <Fragment key={`trade-fragment-${key}`}>
                    <tr
                      className="trade-row"
                      key={`trade-${key}`}
                      data-testid={`trade-row-${key}`}
                      onClick={() => toggle(key)}
                    >
                      <td className="trade-expand-cell">
                        <span
                          className={`chevron ${isExpanded ? "expanded" : ""}`}
                          data-testid={`trade-chevron-${key}`}
                          aria-hidden="true"
                        >
                          ▸
                        </span>
                      </td>
                      <td>{displaySymbol(trade.symbol)}</td>
                      <td>
                        <span className={`direction-pill ${trade.direction}`}>{trade.direction}</span>
                      </td>
                      <td className="numeric">{formatNumber(trade.quantity)}</td>
                      <td>{trade.closeTime}</td>
                      <td className={`numeric ${trade.netPnl >= 0 ? "value positive" : "value negative"}`}>
                        {formatMoney(trade.netPnl)}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="executions-row" key={`executions-${key}`}>
                        <td colSpan={6}>
                          <table className="trades-table" data-testid={`executions-${key}`}>
                            <thead>
                              <tr>
                                <th>Order ID</th>
                                <th>Time</th>
                                <th>Side</th>
                                <th className="numeric">Quantity</th>
                                <th className="numeric">Price</th>
                                <th className="numeric">Commission</th>
                              </tr>
                            </thead>
                            <tbody>
                              {trade.executions.map((exec) => (
                                <tr key={exec.orderId}>
                                  <td>{exec.orderId}</td>
                                  <td>{exec.time}</td>
                                  <td>{exec.side}</td>
                                  <td className="numeric">{formatNumber(exec.quantity)}</td>
                                  <td className="numeric">{formatNumber(exec.price)}</td>
                                  <td className="numeric">{exec.commission.toFixed(2)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          </div>
          {visibleCount < sorted.length && (
            <button
              type="button"
              className="btn load-more-btn"
              data-testid="load-more-trades"
              onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            >
              Load more trades
            </button>
          )}
        </>
      )}
    </div>
  );
}
