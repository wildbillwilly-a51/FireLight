// The importer child process (docs/architecture.md, "The importer and its
// limits"). Started by src/lib/books/child.ts with one JSON request as its
// argument; writes one JSON result to stdout and exits. Uses only relative
// imports and Node built-ins, so Node runs this file directly.

import { importFile, type ImportRequest, type ImportResult } from "./import-file.ts";

let result: ImportResult;
try {
  result = await importFile(JSON.parse(process.argv[2] ?? "") as ImportRequest);
} catch {
  result = { ok: false, code: "crashed", message: "The importer was started incorrectly.", transient: false };
}
process.stdout.write(JSON.stringify(result), () => process.exit(0));
