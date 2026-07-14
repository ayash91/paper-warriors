// Counts distinct second-precision timestamps across a run-sync success
// line's `files` array — used by run-tests.sh to assert R2 (one shared
// second, distinct milliseconds).
import { readFileSync } from "node:fs";

const data = JSON.parse(readFileSync(process.argv[2], "utf8"));
const pattern = /-(\d{4}-\d{2}-\d{2}T\d{2}_\d{2}_\d{2})\./;
const seconds = new Set(
  data.files.map((f) => {
    const m = f.match(pattern);
    if (!m) throw new Error(`filename does not match batch timestamp pattern: ${f}`);
    return m[1];
  }),
);
console.log(seconds.size);
