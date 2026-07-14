import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectFileType,
  parseActionText,
  parseCsv,
  parseFile,
  parseFiles,
  parseOrderHistoryFile,
  parseOrdersFile,
  parseBalanceHistoryFile,
  parsePositionsFile,
  parseJournalFile,
} from "./adapter-tv.js";
import { CsvParseError } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../../paper_trading_data_TV");
const hasFixtures = existsSync(FIXTURES_DIR);

function readFixture(name: string): string {
  const full = path.join(FIXTURES_DIR, name);
  return readFileSync(full, "utf-8");
}

function fixtureFilenames(): string[] {
  return readdirSync(FIXTURES_DIR);
}

function findFixture(substr: string): string {
  const name = fixtureFilenames().find((f) => f.includes(substr));
  if (!name) throw new Error(`no fixture matching ${substr}`);
  return name;
}

describe("detectFileType", () => {
  it("distinguishes orders-all from order-history-all", () => {
    expect(detectFileType("paper-trading-orders-all-2026-01-01T00_00_00.000Z.csv")).toBe(
      "orders",
    );
    expect(
      detectFileType("paper-trading-order-history-all-2026-01-01T00_00_00.000Z.csv"),
    ).toBe("order-history");
  });

  it("detects balance-history, positions, trading-journal", () => {
    expect(detectFileType("paper-trading-balance-history-x.csv")).toBe("balance-history");
    expect(detectFileType("paper-trading-positions-x.csv")).toBe("positions");
    expect(detectFileType("paper-trading-trading-journal-x.csv")).toBe("trading-journal");
  });

  it("returns null for unrecognized filenames", () => {
    expect(detectFileType("random-file.csv")).toBeNull();
  });
});

describe("parseCsv", () => {
  it("handles quoted fields containing commas", () => {
    const rows = parseCsv('a,b,c\n1,"2,000.50 USD",3');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["1", "2,000.50 USD", "3"],
    ]);
  });

  it("handles a final row with no trailing newline", () => {
    const rows = parseCsv("a,b\n1,2");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe.skipIf(!hasFixtures)("real fixture parsing", () => {
  it("parses orders-all (working order) file", () => {
    const filename = findFixture("orders-all");
    const rows = parseOrdersFile(filename, readFixture(filename));
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.orderId).toBe("3255069215");
    expect(row.symbol).toBe("BINANCE:BTCUSDT");
    expect(row.side).toBe("sell");
    expect(row.status).toBe("Working");
    expect(row.margin).toBeCloseTo(6417.88, 2);
  });

  it("parses order-history-all file and spot-checks a known fill", () => {
    const filename = findFixture("order-history-all");
    const rows = parseOrderHistoryFile(filename, readFixture(filename));
    expect(rows).toHaveLength(24);
    const order = rows.find((r) => r.orderId === "3253318394");
    expect(order).toBeDefined();
    expect(order!.fillPrice).toBeCloseTo(63264.92, 2);
    expect(order!.commission).toBeCloseTo(10.4302, 4);
    expect(order!.status).toBe("Filled");
  });

  it("parses quoted-comma margin fields correctly", () => {
    const filename = findFixture("order-history-all");
    const rows = parseOrderHistoryFile(filename, readFixture(filename));
    const withMargin = rows.find((r) => r.orderId === "3253318394");
    expect(withMargin!.margin).toBeCloseTo(20842.88, 2);
  });

  it("parses the empty (0 byte) positions file to an empty list without error", () => {
    const filename = findFixture("positions");
    const content = readFixture(filename);
    expect(content.length).toBe(0);
    const rows = parsePositionsFile(filename, content);
    expect(rows).toEqual([]);
  });

  it("parses real open-position rows, mapping Long/Short to buy/sell", () => {
    // Positions use "Long"/"Short" (net position direction) where
    // orders/order-history use "Buy"/"Sell" — a live export with actual
    // open positions surfaced this (the checked-in fixture is 0 bytes,
    // i.e. no open positions, so it never exercised this column).
    const content =
      "Symbol,Side,Quantity,Avg fill price,Take profit,Stop loss,Last price,Unrealized PnL (value),Unrealized PnL (currency),Unrealized PnL %,Trade value,Market value,Leverage,Margin,Expiration date\n" +
      'BINANCE:BTCUSDT,Long,1,63932.1736,66407.22,62945.64,64038.88,106.638107904,USD,+0.17%,"63,891.26 USD","63,997.90 USD",10:1,"6,399.79 USD",\n' +
      'CMCMARKETS:USDJPY,Short,620000,162.37191379310346,160.525,161.876,161.702,2568.5925450776444,USD,+0.41%,"620,000.00 USD","622,568.59 USD",50:1,"12,451.37 USD",\n';
    const rows = parsePositionsFile("paper-trading-positions-2026-01-01T00_00_00.000Z.csv", content);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.side).toBe("buy");
    expect(rows[1]!.side).toBe("sell");
  });

  it("parses balance-history file", () => {
    const filename = findFixture("balance-history");
    const rows = parseBalanceHistoryFile(filename, readFixture(filename));
    expect(rows).toHaveLength(23);
  });

  it("parses trading-journal file", () => {
    const filename = findFixture("trading-journal");
    const rows = parseJournalFile(filename, readFixture(filename));
    expect(rows).toHaveLength(50);
    expect(rows[0]!.text).toContain("Order 3253317420");
  });
});

describe("balance action-text parsing", () => {
  it("parses a close action", () => {
    const text =
      "Close long position for symbol BINANCE:BTCUSDT at price 62567.27 for 2 units. Position AVG Price was 62099.006604, currency: USDT, rate: 0.998990, point value: 1.000000";
    const detail = parseActionText(text);
    expect(detail.kind).toBe("close");
    expect(detail.symbol).toBe("BINANCE:BTCUSDT");
    expect(detail.units).toBe(2);
    expect(detail.price).toBeCloseTo(62567.27, 2);
    expect(detail.avgPrice).toBeCloseTo(62099.006604, 6);
    expect(detail.direction).toBe("long");
  });

  it("parses a commission-on-close action, linked to close", () => {
    const text =
      "Commission for: Close long position for symbol BINANCE:BTCUSDT at price 62567.27 for 2 units. Position AVG Price was 62099.006604, currency: USDT, rate: 0.998990, point value: 1.000000";
    const detail = parseActionText(text);
    expect(detail.kind).toBe("commission");
    expect(detail.linkedKind).toBe("close");
    expect(detail.symbol).toBe("BINANCE:BTCUSDT");
    expect(detail.units).toBe(2);
    expect(detail.price).toBeCloseTo(62567.27, 2);
  });

  it("parses a commission-on-enter action, linked to enter", () => {
    const text =
      "Commission for: Enter position for symbol BINANCE:BTCUSDT at price 62272.32 for 2.2 units";
    const detail = parseActionText(text);
    expect(detail.kind).toBe("commission");
    expect(detail.linkedKind).toBe("enter");
    expect(detail.symbol).toBe("BINANCE:BTCUSDT");
    expect(detail.units).toBeCloseTo(2.2, 6);
    expect(detail.price).toBeCloseTo(62272.32, 2);
  });
});

describe("parseFiles error handling", () => {
  it("reports a clear per-file error for malformed CSV instead of crashing", () => {
    const badFilename = "paper-trading-order-history-all-bad.csv";
    const badContent = "Symbol,Side,Type\nonly,two"; // wrong column count, missing required cols
    const { fileSet, errors } = parseFiles([{ filename: badFilename, content: badContent }]);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.filename).toBe(badFilename);
    expect(errors[0]!.message).toContain(badFilename);
    expect(fileSet.orderHistory).toEqual([]);
  });

  it("throws a CsvParseError naming the file for an unrecognized filename", () => {
    expect(() => parseFile("not-a-tv-file.csv", "a,b\n1,2")).toThrow(CsvParseError);
  });

  it.skipIf(!hasFixtures)("parses a good file alongside a bad one, keeping the good rows and reporting the bad one", () => {
    const goodFilename = findFixture("balance-history");
    const goodContent = readFixture(goodFilename);
    const badFilename = "paper-trading-trading-journal-bad.csv";
    const badContent = "Time,Text\n2026-01-01 00:00:00"; // missing Text column value -> row length mismatch
    const { fileSet, errors } = parseFiles([
      { filename: goodFilename, content: goodContent },
      { filename: badFilename, content: badContent },
    ]);
    expect(fileSet.balanceHistory.length).toBeGreaterThan(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.filename).toBe(badFilename);
  });
});
