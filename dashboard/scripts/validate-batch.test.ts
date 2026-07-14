import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateBatchFiles, type StagedFile } from "./validate-batch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../../paper_trading_data_TV");
const hasFixtures = existsSync(FIXTURES_DIR);

function fixtureFilenames(): string[] {
  return readdirSync(FIXTURES_DIR);
}

function readFixtureAsStagedFile(name: string): StagedFile {
  return { filename: name, content: readFileSync(path.join(FIXTURES_DIR, name), "utf-8") };
}

describe("validateBatchFiles", () => {
  it.skipIf(!hasFixtures)("accepts five real fixture CSVs with no errors", () => {
    const files = fixtureFilenames().map(readFixtureAsStagedFile);
    expect(files).toHaveLength(5);
    expect(validateBatchFiles(files)).toEqual([]);
  });

  it("reports a missing file by name", () => {
    const files: StagedFile[] = [{ filename: "paper-trading-positions-2026-01-01T00_00_00.000Z.csv", content: null }];
    const errors = validateBatchFiles(files);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.filename).toBe("paper-trading-positions-2026-01-01T00_00_00.000Z.csv");
    expect(errors[0]?.message).toMatch(/missing/i);
  });

  it("accepts a genuinely empty file, matching the real dashboard parser (e.g. no open positions)", () => {
    // The positions fixture itself is 0 bytes — TradingView's real export
    // for "no open positions" — and parseFile treats that as valid ([]).
    const files: StagedFile[] = [{ filename: "paper-trading-positions-2026-01-01T00_00_00.000Z.csv", content: "" }];
    expect(validateBatchFiles(files)).toEqual([]);
  });

  it("reports a file whose name detectFileType doesn't recognize", () => {
    const files: StagedFile[] = [{ filename: "mystery-export.csv", content: "a,b\n1,2\n" }];
    const errors = validateBatchFiles(files);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.filename).toBe("mystery-export.csv");
    expect(errors[0]?.message).toMatch(/unrecognized/i);
  });

  it("reports a file with a mangled header, naming the offending file, without duplicating the filename", () => {
    // orders requires ["Symbol","Side","Status","Order ID"] in the header —
    // unlike positions, a present-but-wrong header always throws here.
    const files: StagedFile[] = [
      { filename: "paper-trading-orders-all-2026-01-01T00_00_00.000Z.csv", content: "Not,The,Right,Columns\na,b,c,d\n" },
    ];
    const errors = validateBatchFiles(files);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.filename).toBe("paper-trading-orders-all-2026-01-01T00_00_00.000Z.csv");
    // The CsvParseError's own message already embeds "<filename>: " once;
    // validateBatchFiles must not prepend it a second time.
    expect(errors[0]?.message.startsWith("paper-trading-orders")).toBe(false);
  });

  it.skipIf(!hasFixtures)("validates a batch independently per file, collecting one error per offender", () => {
    const goodFiles = fixtureFilenames().map(readFixtureAsStagedFile);
    const files: StagedFile[] = [
      ...goodFiles,
      { filename: "paper-trading-orders-all-2026-01-01T00_00_01.000Z.csv", content: null },
    ];
    const errors = validateBatchFiles(files);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.filename).toBe("paper-trading-orders-all-2026-01-01T00_00_01.000Z.csv");
  });
});
