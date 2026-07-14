// Reconstructs logical trades (a lifecycle from flat -> open -> flat) from
// broker-neutral order-history fills, correlating realized P&L and
// commission totals from balance-history rows (the P&L authority).

import { BalanceRow, OrderRow, Side, TradeDirection } from "./types.js";

export interface Execution {
  orderId: string;
  time: string;
  side: Side;
  quantity: number;
  price: number;
  /** Per-execution commission, sourced from the order-history row. */
  commission: number;
}

interface TradeBase {
  symbol: string;
  direction: TradeDirection;
  executions: Execution[];
  openTime: string;
}

export interface ClosedTrade extends TradeBase {
  status: "closed";
  closeTime: string;
  /** Total quantity that was opened over the trade's lifetime. */
  quantity: number;
  /** Sum of balance-history realized-PnL rows correlated to this trade's closes. */
  realizedPnl: number;
  /** Sum of balance-history commission rows correlated to this trade's fills. */
  totalCommission: number;
  netPnl: number;
}

export interface OpenTrade extends TradeBase {
  status: "open";
  /** Current signed net quantity (positive = long, negative = short). */
  netQuantity: number;
  /**
   * Realized P&L already banked to the account from partial closes on this
   * still-open position (e.g. scaling out). This is cash the broker has
   * already settled — distinct from the position's unrealized P&L on its
   * remaining quantity, which isn't tracked here since it fluctuates with
   * the live price.
   */
  realizedPnl: number;
  /** Sum of balance-history commission rows correlated to this trade's fills so far. */
  totalCommission: number;
}

export type Trade = ClosedTrade | OpenTrade;

const EPS = 1e-6;
const UNIT_TOLERANCE = 1e-3;

function fillSignOf(side: Side): 1 | -1 {
  return side === "buy" ? 1 : -1;
}

interface AccumulatingTrade {
  direction: TradeDirection;
  executions: Execution[];
  openTime: string;
  realizedPnl: number;
  totalCommission: number;
}

/** Sums matching balance-history rows into the accumulating trade's totals. */
function attachBalance(
  trade: AccumulatingTrade,
  symbol: string,
  time: string,
  units: number,
  balanceHistory: BalanceRow[],
  used: Set<BalanceRow>,
  role: "enter" | "close",
): void {
  for (const b of balanceHistory) {
    if (used.has(b)) continue;
    if (b.action.symbol !== symbol) continue;
    if (b.time !== time) continue;
    if (b.action.units === null) continue;
    if (Math.abs(b.action.units - units) > UNIT_TOLERANCE) continue;

    if (role === "close" && b.action.kind === "close") {
      trade.realizedPnl += b.realizedPnl;
      used.add(b);
    } else if (b.action.kind === "commission" && b.action.linkedKind === role) {
      trade.totalCommission += Math.abs(b.realizedPnl);
      used.add(b);
    }
  }
}

export function reconstructTrades(
  orderHistory: OrderRow[],
  balanceHistory: BalanceRow[],
): { closed: ClosedTrade[]; open: OpenTrade[] } {
  const filled = orderHistory.filter(
    (o) => o.status === "Filled" && o.fillPrice !== null,
  );

  const bySymbol = new Map<string, OrderRow[]>();
  for (const o of filled) {
    const list = bySymbol.get(o.symbol) ?? [];
    list.push(o);
    bySymbol.set(o.symbol, list);
  }
  for (const list of bySymbol.values()) {
    list.sort((a, b) =>
      (a.closingTime ?? a.placingTime).localeCompare(b.closingTime ?? b.placingTime),
    );
  }

  const usedBalanceRows = new Set<BalanceRow>();
  const closed: ClosedTrade[] = [];
  const open: OpenTrade[] = [];

  for (const [symbol, orders] of bySymbol) {
    let net = 0;
    let current: AccumulatingTrade | null = null;

    const finishCurrent = (closeTime: string) => {
      if (!current) return;
      const dirSign = current.direction === "long" ? 1 : -1;
      const openingQty = current.executions
        .filter((e) => fillSignOf(e.side) === dirSign)
        .reduce((sum, e) => sum + e.quantity, 0);
      closed.push({
        symbol,
        direction: current.direction,
        status: "closed",
        executions: current.executions,
        openTime: current.openTime,
        closeTime,
        quantity: openingQty,
        realizedPnl: current.realizedPnl,
        totalCommission: current.totalCommission,
        netPnl: current.realizedPnl - current.totalCommission,
      });
      current = null;
    };

    for (const order of orders) {
      const time = order.closingTime ?? order.placingTime;
      const price = order.fillPrice as number;
      const totalOrderQty = order.quantity;
      const totalOrderCommission = order.commission ?? 0;
      let remaining = totalOrderQty;
      const side = order.side;
      const fSign = fillSignOf(side);

      while (remaining > EPS) {
        if (net === 0 && !current) {
          const direction: TradeDirection = fSign > 0 ? "long" : "short";
          current = {
            direction,
            executions: [],
            openTime: time,
            realizedPnl: 0,
            totalCommission: 0,
          };
        }

        const trade = current as AccumulatingTrade;
        const dirSign = trade.direction === "long" ? 1 : -1;
        const growsPosition = fSign === dirSign;

        if (growsPosition) {
          const execQty = remaining;
          const execCommission = totalOrderCommission * (execQty / totalOrderQty);
          trade.executions.push({
            orderId: order.orderId,
            time,
            side,
            quantity: execQty,
            price,
            commission: execCommission,
          });
          net += fSign * execQty;
          attachBalance(trade, symbol, time, execQty, balanceHistory, usedBalanceRows, "enter");
          remaining = 0;
        } else {
          const absNet = Math.abs(net);
          const execQty = Math.min(remaining, absNet);
          const execCommission = totalOrderCommission * (execQty / totalOrderQty);
          trade.executions.push({
            orderId: order.orderId,
            time,
            side,
            quantity: execQty,
            price,
            commission: execCommission,
          });
          net += fSign * execQty;
          attachBalance(trade, symbol, time, execQty, balanceHistory, usedBalanceRows, "close");
          remaining -= execQty;

          if (Math.abs(net) < EPS) {
            net = 0;
            finishCurrent(time);
          }
          // If remaining > 0 the fill crossed zero: loop again to open a new
          // trade (opposite direction) with the leftover quantity.
        }
      }
    }

    if (current) {
      const trade = current as AccumulatingTrade;
      open.push({
        symbol,
        direction: trade.direction,
        status: "open",
        executions: trade.executions,
        openTime: trade.openTime,
        netQuantity: net,
        realizedPnl: trade.realizedPnl,
        totalCommission: trade.totalCommission,
      });
    }
  }

  return { closed, open };
}
