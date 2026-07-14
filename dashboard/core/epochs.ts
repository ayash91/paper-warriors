// Reset detection: decides (does not act on) whether a newly imported file
// set represents a fresh paper-trading epoch (account reset) versus more
// data appended to the same epoch. Actual archiving I/O belongs to the
// server layer.

import { ParsedFileSet } from "./types.js";

export interface EpochDecisionInput {
  /** Order IDs already known from previously imported data. */
  priorOrderIds: ReadonlySet<string>;
  /** The newly parsed file set being considered for import. */
  newFileSet: ParsedFileSet;
  /** The paper-trading account's starting capital (e.g. 100000). */
  startingCapital: number;
  /** Allowed absolute deviation when comparing against startingCapital. */
  tolerance?: number;
}

export interface EpochDecision {
  isReset: boolean;
  reason: string;
}

function collectNewOrderIds(fileSet: ParsedFileSet): Set<string> {
  const ids = new Set<string>();
  for (const o of fileSet.orders) ids.add(o.orderId);
  for (const o of fileSet.orderHistory) ids.add(o.orderId);
  return ids;
}

/**
 * Dual-signal reset detection: a reset is declared only when the new file
 * set's order IDs are entirely disjoint from prior data AND its balance
 * history's earliest row starts at (approximately) the account's starting
 * capital.
 */
export function detectReset(input: EpochDecisionInput): EpochDecision {
  const { priorOrderIds, newFileSet, startingCapital, tolerance = 1 } = input;
  const newOrderIds = collectNewOrderIds(newFileSet);

  if (priorOrderIds.size === 0) {
    return { isReset: false, reason: "no prior data to compare against" };
  }
  if (newOrderIds.size === 0) {
    return { isReset: false, reason: "new file set has no orders to compare" };
  }

  const overlaps = [...newOrderIds].some((id) => priorOrderIds.has(id));
  if (overlaps) {
    return { isReset: false, reason: "new order IDs overlap with prior data" };
  }

  const sortedBalances = [...newFileSet.balanceHistory].sort((a, b) =>
    a.time.localeCompare(b.time),
  );
  const oldest = sortedBalances[0];
  if (!oldest) {
    return {
      isReset: false,
      reason: "order IDs are disjoint but no balance history to confirm a capital restart",
    };
  }

  const restartsAtCapital =
    Math.abs(oldest.balanceBefore - startingCapital) <= tolerance ||
    Math.abs(oldest.balanceAfter - startingCapital) <= tolerance;

  if (!restartsAtCapital) {
    return {
      isReset: false,
      reason: "order IDs are disjoint but balance history does not restart at starting capital",
    };
  }

  return {
    isReset: true,
    reason: "disjoint order IDs and balance history restarts at starting capital",
  };
}
