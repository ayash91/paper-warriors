// TradingView paper-trading CSV adapter.
//
// Responsible for: filename-pattern detection, RFC4180-ish CSV parsing
// (quoted fields containing commas), and mapping each of the five
// TradingView export types into broker-neutral row shapes (types.ts).

import {
  BalanceActionDetail,
  BalanceRow,
  CsvParseError,
  JournalRow,
  OrderRow,
  ParsedFileSet,
  PositionRow,
  Side,
  TvFileType,
  emptyFileSet,
} from "./types.js";

// ---------------------------------------------------------------------------
// Filename detection
// ---------------------------------------------------------------------------

const FILENAME_PATTERNS: Array<[TvFileType, RegExp]> = [
  // order-history must be checked before "orders" since both start with
  // "paper-trading-order".
  [
    "order-history",
    /^paper-trading-order-history-all-.*\.csv$/i,
  ],
  ["orders", /^paper-trading-orders-all-.*\.csv$/i],
  ["balance-history", /^paper-trading-balance-history-.*\.csv$/i],
  ["positions", /^paper-trading-positions-.*\.csv$/i],
  ["trading-journal", /^paper-trading-trading-journal-.*\.csv$/i],
];

export function detectFileType(filename: string): TvFileType | null {
  const base = filename.split("/").pop() ?? filename;
  for (const [type, pattern] of FILENAME_PATTERNS) {
    if (pattern.test(base)) return type;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Generic CSV tokenizer (handles quoted fields containing commas/newlines)
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let sawAnyField = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
    sawAnyField = false;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }

    if (c === '"') {
      inQuotes = true;
      sawAnyField = true;
    } else if (c === ",") {
      sawAnyField = true;
      pushField();
    } else if (c === "\n") {
      pushRow();
    } else if (c === "\r") {
      // ignore; \n handles the row break
    } else {
      field += c;
      sawAnyField = true;
    }
  }

  if (sawAnyField || field.length > 0) {
    pushRow();
  }

  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

interface CsvTable {
  header: string[];
  rows: string[][];
}

function parseCsvTable(filename: string, text: string): CsvTable {
  const raw = parseCsv(text);
  if (raw.length === 0) {
    return { header: [], rows: [] };
  }
  const header = raw[0] as string[];
  const rows = raw.slice(1);
  return { header, rows };
}

function rowToRecord(
  filename: string,
  header: string[],
  row: string[],
): Record<string, string> {
  if (row.length !== header.length) {
    throw new CsvParseError(
      filename,
      `expected ${header.length} columns, got ${row.length} (row: ${JSON.stringify(row)})`,
    );
  }
  const record: Record<string, string> = {};
  for (let i = 0; i < header.length; i++) {
    record[header[i] as string] = (row[i] ?? "").trim();
  }
  return record;
}

function requireColumns(
  filename: string,
  header: string[],
  required: string[],
): void {
  for (const col of required) {
    if (!header.includes(col)) {
      throw new CsvParseError(
        filename,
        `missing expected column "${col}" in header [${header.join(", ")}]`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Value coercion helpers
// ---------------------------------------------------------------------------

function toNullableFloat(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isNaN(n) ? null : n;
}

/** Parses money-like strings such as `"20,842.88 USD"` or `526.66 USD`. */
function toNullableMoney(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const cleaned = trimmed.replace(/,/g, "").replace(/[A-Za-z]+\s*$/, "").trim();
  if (cleaned === "") return null;
  const n = Number(cleaned);
  return Number.isNaN(n) ? null : n;
}

function toNullableString(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Orders/order-history use "Buy"/"Sell"; positions use "Long"/"Short" (net
 * position direction, not an individual fill). Both map onto the same
 * `Side` type — nothing downstream distinguishes order-side from
 * position-side — so long/short normalize onto buy/sell here rather than
 * widening `Side` for a distinction no consumer needs.
 */
function toSide(raw: string): Side {
  const lower = raw.trim().toLowerCase();
  if (lower === "buy" || lower === "long") return "buy";
  if (lower === "sell" || lower === "short") return "sell";
  throw new Error(`unrecognized side "${raw}"`);
}

// ---------------------------------------------------------------------------
// Balance action-text parsing
// ---------------------------------------------------------------------------

const CLOSE_RE =
  /^Close (long|short) position for symbol (\S+) at price ([\d.]+) for ([\d.]+) units\.(?: Position AVG Price was ([\d.]+),)?/;
const ENTER_RE =
  /^Enter position for symbol (\S+) at price ([\d.]+) for ([\d.]+) units/;
const COMMISSION_RE = /^Commission for: (.+)$/s;

export function parseActionText(text: string): BalanceActionDetail {
  const commissionMatch = text.match(COMMISSION_RE);
  const isCommission = !!commissionMatch;
  const body = commissionMatch ? (commissionMatch[1] as string) : text;

  const closeMatch = body.match(CLOSE_RE);
  if (closeMatch) {
    const [, direction, symbol, price, units, avgPrice] = closeMatch;
    return {
      kind: isCommission ? "commission" : "close",
      linkedKind: isCommission ? "close" : undefined,
      symbol: symbol as string,
      direction: direction === "long" ? "long" : "short",
      units: Number(units),
      price: Number(price),
      avgPrice: avgPrice ? Number(avgPrice) : null,
    };
  }

  const enterMatch = body.match(ENTER_RE);
  if (enterMatch) {
    const [, symbol, price, units] = enterMatch;
    return {
      kind: isCommission ? "commission" : "enter",
      linkedKind: isCommission ? "enter" : undefined,
      symbol: symbol as string,
      units: Number(units),
      price: Number(price),
      avgPrice: null,
    };
  }

  return { kind: "other", symbol: null, units: null, price: null, avgPrice: null };
}

// ---------------------------------------------------------------------------
// Per-file-type parsers
// ---------------------------------------------------------------------------

function buildOrderRow(
  filename: string,
  rec: Record<string, string>,
  source: "orders" | "order-history",
): OrderRow {
  const orderId = rec["Order ID"];
  if (!orderId) {
    throw new CsvParseError(filename, `row missing Order ID: ${JSON.stringify(rec)}`);
  }
  return {
    source,
    orderId,
    symbol: rec["Symbol"] ?? "",
    side: toSide(rec["Side"] ?? ""),
    type: rec["Type"] ?? "",
    quantity: toNullableFloat(rec["Quantity"]) ?? 0,
    limitPrice: toNullableFloat(rec["Limit price"]),
    stopPrice: toNullableFloat(rec["Stop price"]),
    fillPrice: toNullableFloat(rec["Fill price"]),
    status: rec["Status"] ?? "",
    commission: toNullableFloat(rec["Commission"]),
    placingTime: rec["Placing time"] ?? "",
    closingTime: toNullableString(rec["Closing time"]),
    levelId: toNullableString(rec["Level ID"]),
    leverage: toNullableString(rec["Leverage"]),
    margin: toNullableMoney(rec["Margin"]),
    takeProfit: toNullableFloat(rec["Take profit"]),
    stopLoss: toNullableFloat(rec["Stop loss"]),
    instruction: toNullableString(rec["Instruction"]),
    expiry: toNullableString(rec["Expiry"]),
  };
}

export function parseOrdersFile(filename: string, text: string): OrderRow[] {
  const { header, rows } = parseCsvTable(filename, text);
  if (rows.length === 0 && header.length === 0) return [];
  requireColumns(filename, header, ["Symbol", "Side", "Status", "Order ID"]);
  return rows.map((row) => {
    const rec = rowToRecord(filename, header, row);
    try {
      return buildOrderRow(filename, rec, "orders");
    } catch (err) {
      if (err instanceof CsvParseError) throw err;
      throw new CsvParseError(filename, (err as Error).message);
    }
  });
}

export function parseOrderHistoryFile(filename: string, text: string): OrderRow[] {
  const { header, rows } = parseCsvTable(filename, text);
  if (rows.length === 0 && header.length === 0) return [];
  requireColumns(filename, header, ["Symbol", "Side", "Status", "Order ID", "Commission"]);
  return rows.map((row) => {
    const rec = rowToRecord(filename, header, row);
    try {
      return buildOrderRow(filename, rec, "order-history");
    } catch (err) {
      if (err instanceof CsvParseError) throw err;
      throw new CsvParseError(filename, (err as Error).message);
    }
  });
}

export function parseBalanceHistoryFile(filename: string, text: string): BalanceRow[] {
  const { header, rows } = parseCsvTable(filename, text);
  if (rows.length === 0 && header.length === 0) return [];
  requireColumns(filename, header, [
    "Time",
    "Balance before",
    "Balance after",
    "Realized PnL (value)",
    "Action",
  ]);
  return rows.map((row) => {
    const rec = rowToRecord(filename, header, row);
    const actionText = rec["Action"] ?? "";
    return {
      time: rec["Time"] ?? "",
      balanceBefore: toNullableFloat(rec["Balance before"]) ?? 0,
      balanceAfter: toNullableFloat(rec["Balance after"]) ?? 0,
      realizedPnl: toNullableFloat(rec["Realized PnL (value)"]) ?? 0,
      currency: rec["Realized PnL (currency)"] ?? "",
      actionText,
      action: parseActionText(actionText),
    };
  });
}

export function parsePositionsFile(filename: string, text: string): PositionRow[] {
  if (text.trim() === "") return [];
  const { header, rows } = parseCsvTable(filename, text);
  if (rows.length === 0) return [];
  return rows.map((row) => {
    const rec = rowToRecord(filename, header, row);
    return {
      symbol: toNullableString(rec["Symbol"]),
      side: rec["Side"] ? toSide(rec["Side"]) : null,
      quantity: toNullableFloat(rec["Quantity"]),
      avgPrice: toNullableFloat(rec["Avg Price"] ?? rec["Average price"]),
      raw: rec,
    };
  });
}

export function parseJournalFile(filename: string, text: string): JournalRow[] {
  const { header, rows } = parseCsvTable(filename, text);
  if (rows.length === 0 && header.length === 0) return [];
  requireColumns(filename, header, ["Time", "Text"]);
  return rows.map((row) => {
    const rec = rowToRecord(filename, header, row);
    return { time: rec["Time"] ?? "", text: rec["Text"] ?? "" };
  });
}

// ---------------------------------------------------------------------------
// Batch entry point
// ---------------------------------------------------------------------------

export interface RawFile {
  filename: string;
  content: string;
}

export interface ParseFilesResult {
  fileSet: ParsedFileSet;
  errors: Array<{ filename: string; message: string }>;
}

export function parseFile(filename: string, content: string): ParsedFileSet {
  const type = detectFileType(filename);
  const fileSet = emptyFileSet();
  switch (type) {
    case "orders":
      fileSet.orders = parseOrdersFile(filename, content);
      break;
    case "order-history":
      fileSet.orderHistory = parseOrderHistoryFile(filename, content);
      break;
    case "balance-history":
      fileSet.balanceHistory = parseBalanceHistoryFile(filename, content);
      break;
    case "positions":
      fileSet.positions = parsePositionsFile(filename, content);
      break;
    case "trading-journal":
      fileSet.journal = parseJournalFile(filename, content);
      break;
    default:
      throw new CsvParseError(filename, "unrecognized TradingView export filename");
  }
  return fileSet;
}

/**
 * Parses a batch of files, collecting per-file errors instead of throwing
 * for the whole batch. A malformed or unrecognized file is reported in
 * `errors` (identified by filename) and simply excluded from `fileSet`.
 */
export function parseFiles(files: RawFile[]): ParseFilesResult {
  const errors: Array<{ filename: string; message: string }> = [];
  let fileSet = emptyFileSet();

  for (const file of files) {
    try {
      const parsed = parseFile(file.filename, file.content);
      fileSet = {
        orders: [...fileSet.orders, ...parsed.orders],
        orderHistory: [...fileSet.orderHistory, ...parsed.orderHistory],
        balanceHistory: [...fileSet.balanceHistory, ...parsed.balanceHistory],
        positions: [...fileSet.positions, ...parsed.positions],
        journal: [...fileSet.journal, ...parsed.journal],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ filename: file.filename, message });
    }
  }

  return { fileSet, errors };
}
