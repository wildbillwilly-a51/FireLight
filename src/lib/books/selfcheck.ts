// Proves the importer runs from where it is installed (the image's
// /app/importer, or the CI smoke test's standalone copy): writes a small text
// book and a small PDF to a temporary folder, imports both through the child
// process (the PDF needs pdf.js, packaged beside the importer), and prints the
// result. Exit code 0 on success.
//   node /app/importer/books/selfcheck.ts

import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { childImporter } from "./child.ts";
import { coverThumbnail } from "./cover.ts";

/** A one-page PDF ("Chapter 1" / "The PDF importer works."), made by tests/fixtures/pdf-builder.ts. */
const PDF =
  "JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFs1IDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvVGltZXMtUm9tYW4gL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAxMTYgPj4Kc3RyZWFtCkJUIC9GMSAxMSBUZgovRjEgMTggVGYgMSAwIDAgMSAyMjAgNzQwIFRtIChDaGFwdGVyIDEpIFRqCi9GMSAxMSBUZiAxIDAgMCAxIDkwIDcxOCBUbSAoVGhlIFBERiBpbXBvcnRlciB3b3Jrcy4pIFRqCkVUCmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+IC9Db250ZW50cyA0IDAgUiA+PgplbmRvYmoKNiAwIG9iago8PCAvVGl0bGUgKENoZWNrKSAvQXV0aG9yIChGaXJlTGlnaHQpID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA2NCAwMDAwMCBuIAowMDAwMDAwMTIxIDAwMDAwIG4gCjAwMDAwMDAyMjAgMDAwMDAgbiAKMDAwMDAwMDM4NyAwMDAwMCBuIAowMDAwMDAwNTEzIDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNyAvUm9vdCAxIDAgUiAvSW5mbyA2IDAgUiA+PgpzdGFydHhyZWYKNTY5CiUlRU9GCg==";

const dir = mkdtempSync(path.join(tmpdir(), "firelight-selfcheck-"));
const importer = childImporter(path.join(import.meta.dirname, "worker.ts"));

async function check(name: string, data: Buffer, format: "txt" | "pdf") {
  const file = path.join(dir, name);
  writeFileSync(file, data);
  const stat = statSync(file, { bigint: true });
  return importer({ path: file, root: realpathSync.native(dir), format, size: Number(stat.size), mtimeMs: Number(stat.mtimeMs), dev: String(stat.dev), ino: String(stat.ino) });
}

const text = await check("Check - FireLight.txt", Buffer.from("Chapter 1\n\nThe importer works.\n\nChapter 2\n\nIt still works.\n"), "txt");
const pdf = await check("Check.pdf", Buffer.from(PDF, "base64"), "pdf");
rmSync(dir, { recursive: true, force: true });
const textOk = text.ok && text.book.chapters.length === 2 && text.book.metadata.title === "Check";
const pdfOk = pdf.ok && pdf.book.chapters.some((chapter) => chapter.text.includes("The PDF importer works."));
const coverOk = Boolean(await coverThumbnail(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICTAEAOw==", "base64")));
if (textOk && pdfOk && coverOk) {
  process.stdout.write("importer ok: text, pdf and cover art\n");
  process.exit(0);
}
process.stdout.write(`importer failed: text ${JSON.stringify(text).slice(0, 200)} pdf ${JSON.stringify(pdf).slice(0, 200)} cover ${coverOk}\n`);
process.exit(1);
