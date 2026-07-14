// Merges multiple parsed TradingView file sets (e.g. successive sync
// runs) into one deduplicated set. Broker-neutral: operates purely on the
// row types from types.ts.

import { BalanceRow, JournalRow, OrderRow, ParsedFileSet, PositionRow } from "./types.js";

/** Dedupe keeping the last occurrence for a given key (stable union). */
function dedupeBy<T>(items: T[], keyFn: (item: T) => string): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(keyFn(item), item);
  }
  return Array.from(map.values());
}

export function mergeOrderRows(sets: OrderRow[][]): OrderRow[] {
  return dedupeBy(sets.flat(), (r) => r.orderId);
}

export function mergeBalanceRows(sets: BalanceRow[][]): BalanceRow[] {
  return dedupeBy(sets.flat(), (r) => `${r.time}|${r.actionText}`);
}

export function mergeJournalRows(sets: JournalRow[][]): JournalRow[] {
  return dedupeBy(sets.flat(), (r) => `${r.time}|${r.text}`);
}

export function mergePositionRows(sets: PositionRow[][]): PositionRow[] {
  // Positions is a point-in-time snapshot rather than an append-only log.
  // The most recently supplied set (last in `sets`) wins per symbol.
  return dedupeBy(sets.flat(), (r) => r.symbol ?? JSON.stringify(r.raw));
}

/**
 * Unions rows across any number of parsed file sets. Passing the same set
 * twice is idempotent (row counts match a single merge); merging a set with
 * a superset of itself yields exactly the superset's rows.
 */
export function mergeFileSets(sets: ParsedFileSet[]): ParsedFileSet {
  return {
    orders: mergeOrderRows(sets.map((s) => s.orders)),
    orderHistory: mergeOrderRows(sets.map((s) => s.orderHistory)),
    balanceHistory: mergeBalanceRows(sets.map((s) => s.balanceHistory)),
    positions: mergePositionRows(sets.map((s) => s.positions)),
    journal: mergeJournalRows(sets.map((s) => s.journal)),
  };
}
