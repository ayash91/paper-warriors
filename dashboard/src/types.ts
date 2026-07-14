// Client-side mirror of server/api.ts's SummaryResult response shape.
// Defined independently (not imported from server/) so the client bundle
// never pulls in server/node-only code.

import { Stats } from "../core/stats.js";
import { ClosedTrade, OpenTrade } from "../core/trades.js";

export interface SummaryResponse {
  stats: Stats;
  closedTrades: ClosedTrade[];
  openTrades: OpenTrade[];
  resetDetected: boolean;
  archivedTo: string | null;
  parseErrors: Array<{ filename: string; message: string }>;
}
