// Deep validation for one export batch: proves every staged file both has a
// recognized TradingView filename AND parses cleanly, using the exact same
// adapter the dashboard reads with — so validation and the dashboard can
// never disagree about what a "good" file is (U3 KTD).
//
// Usage: tsx scripts/validate-batch.ts <file1.csv> [file2.csv ...]
// Exits 0 if every file parses without error; exits 1 with one message per
// offending file on stderr otherwise.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { detectFileType, parseFile } from "../core/adapter-tv.js";
import { CsvParseError } from "../core/types.js";

export interface StagedFile {
  filename: string;
  content: string | null;
}

export interface BatchValidationError {
  filename: string;
  message: string;
}

/** Strips a CsvParseError's built-in `"<filename>: "` prefix so the message doesn't duplicate the filename it's already reported under. */
function csvParseErrorReason(err: CsvParseError, filename: string): string {
  const prefix = `${filename}: `;
  return err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
}

export function validateBatchFiles(files: StagedFile[]): BatchValidationError[] {
  const errors: BatchValidationError[] = [];
  for (const file of files) {
    if (file.content === null) {
      errors.push({ filename: file.filename, message: "file missing" });
      continue;
    }
    // Deliberately no blanket "empty content is an error" rule: a 0-byte
    // export is valid TradingView output for an empty state (e.g. no open
    // positions), and parseFile already treats it as such. Rejecting it here
    // would put validation out of sync with what the dashboard actually
    // accepts — the one thing this validator exists to prevent.
    const type = detectFileType(file.filename);
    if (type === null) {
      errors.push({ filename: file.filename, message: "unrecognized TradingView export filename" });
      continue;
    }
    try {
      parseFile(file.filename, file.content);
    } catch (err) {
      if (err instanceof CsvParseError) {
        errors.push({ filename: file.filename, message: csvParseErrorReason(err, file.filename) });
      } else {
        errors.push({ filename: file.filename, message: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return errors;
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error("Usage: validate-batch.ts <file1.csv> [file2.csv ...]");
    process.exit(1);
  }

  const files: StagedFile[] = paths.map((p) => {
    const filename = path.basename(p);
    if (!existsSync(p)) {
      return { filename, content: null };
    }
    return { filename, content: readFileSync(p, "utf-8") };
  });

  const errors = validateBatchFiles(files);
  if (errors.length > 0) {
    for (const e of errors) {
      console.error(`${e.filename}: ${e.message}`);
    }
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
