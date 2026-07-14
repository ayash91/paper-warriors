// Broker-neutral row types. No TradingView column names should leak past
// the adapter layer — everything downstream (trades, stats, server, UI)
// consumes only these shapes.

export type Side = "buy" | "sell";
export type TradeDirection = "long" | "short";

export type OrderSource = "orders" | "order-history";

export interface OrderRow {
  source: OrderSource;
  orderId: string;
  symbol: string;
  side: Side;
  type: string;
  quantity: number;
  limitPrice: number | null;
  stopPrice: number | null;
  fillPrice: number | null;
  status: string;
  commission: number | null;
  placingTime: string;
  closingTime: string | null;
  levelId: string | null;
  leverage: string | null;
  margin: number | null;
  takeProfit: number | null;
  stopLoss: number | null;
  instruction: string | null;
  expiry: string | null;
}

export type BalanceActionKind = "close" | "enter" | "commission" | "other";

export interface BalanceActionDetail {
  kind: BalanceActionKind;
  /** For commission rows, which action generated the commission. */
  linkedKind?: "close" | "enter";
  symbol: string | null;
  /** Position direction being closed/entered, when known. */
  direction?: TradeDirection;
  units: number | null;
  price: number | null;
  avgPrice: number | null;
}

export interface BalanceRow {
  time: string;
  balanceBefore: number;
  balanceAfter: number;
  realizedPnl: number;
  currency: string;
  actionText: string;
  action: BalanceActionDetail;
}

export interface JournalRow {
  time: string;
  text: string;
}

export interface PositionRow {
  symbol: string | null;
  side: Side | null;
  quantity: number | null;
  avgPrice: number | null;
  raw: Record<string, string>;
}

export interface ParsedFileSet {
  orders: OrderRow[];
  orderHistory: OrderRow[];
  balanceHistory: BalanceRow[];
  positions: PositionRow[];
  journal: JournalRow[];
}

export function emptyFileSet(): ParsedFileSet {
  return {
    orders: [],
    orderHistory: [],
    balanceHistory: [],
    positions: [],
    journal: [],
  };
}

export type TvFileType =
  | "orders"
  | "order-history"
  | "balance-history"
  | "positions"
  | "trading-journal";

export class CsvParseError extends Error {
  filename: string;

  constructor(filename: string, message: string) {
    super(`${filename}: ${message}`);
    this.name = "CsvParseError";
    this.filename = filename;
  }
}
