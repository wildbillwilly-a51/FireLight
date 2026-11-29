// Builds small text PDFs in memory for tests (no real book text): pages of
// lines in a standard font, with optional running headers, page numbers,
// indented paragraph starts, an outline, and standard (RC4, revision 2)
// encryption with an empty or a real user password.

import { createHash } from "node:crypto";

export type PdfLine = { text: string; x?: number; size?: number };
export type PdfPage = PdfLine[];

export type PdfOptions = {
  pages: PdfPage[];
  title?: string;
  author?: string;
  /** Running header on every page (top) and page numbers (bottom). */
  header?: string;
  pageNumbers?: boolean;
  /** Outline entries: title and 0-based page. */
  outline?: Array<{ title: string; page: number }>;
  /** An image-only page set: no text at all. */
  noText?: boolean;
  /** Standard security handler, revision 2: "" opens without a password (permissions only). */
  encrypt?: { userPassword: string };
};

const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const padded = (password: string) => Buffer.concat([Buffer.from(password, "latin1"), PAD]).subarray(0, 32);

function escape(text: string): string {
  // WinAnsi: keep ASCII and Latin-1; escape the string delimiters.
  return text.replace(/[\\()]/g, (char) => `\\${char}`).replace(/[^\x20-\xff]/g, "?");
}

export function makePdf(options: PdfOptions): Buffer {
  const id = md5(Buffer.from(JSON.stringify(options.pages).slice(0, 64)));
  let fileKey: Buffer | null = null;
  let encryptDict = "";
  if (options.encrypt) {
    const o = rc4(md5(padded("owner-secret")).subarray(0, 5), padded(options.encrypt.userPassword));
    const p = Buffer.alloc(4);
    p.writeInt32LE(-4);
    fileKey = md5(padded(options.encrypt.userPassword), o, p, id).subarray(0, 5);
    const u = rc4(fileKey, PAD);
    encryptDict = `<< /Filter /Standard /V 1 /R 2 /O <${o.toString("hex")}> /U <${u.toString("hex")}> /P -4 >>`;
  }
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add("");
  const pagesId = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");
  const pageIds: number[] = [];
  options.pages.forEach((lines, index) => {
    const ops: string[] = [];
    if (!options.noText) {
      ops.push("BT /F1 11 Tf");
      let y = 740;
      if (options.header) ops.push(`1 0 0 1 200 770 Tm (${escape(options.header)}) Tj`);
      for (const line of lines) {
        ops.push(`/F1 ${line.size ?? 11} Tf 1 0 0 1 ${line.x ?? 72} ${y} Tm (${escape(line.text)}) Tj`);
        y -= (line.size ?? 11) + 4;
      }
      if (options.pageNumbers) ops.push(`/F1 11 Tf 1 0 0 1 300 40 Tm (${index + 1}) Tj`);
      ops.push("ET");
    } else {
      ops.push("0.5 g 72 72 400 600 re f");
    }
    let stream = ops.join("\n");
    if (fileKey) {
      // Each object's stream is encrypted with its own key (its number, generation 0).
      const number = objects.length + 1;
      const objectKey = md5(fileKey, Buffer.from([number & 255, (number >> 8) & 255, (number >> 16) & 255, 0, 0])).subarray(0, 10);
      stream = rc4(objectKey, Buffer.from(stream, "latin1")).toString("latin1");
    }
    const content = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  });
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((pageId) => `${pageId} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let outlines = "";
  if (options.outline?.length && !fileKey) {
    const outlineId = add("");
    const itemIds = options.outline.map(() => add(""));
    options.outline.forEach((item, index) => {
      const parts = [`/Title (${escape(item.title)})`, `/Parent ${outlineId} 0 R`, `/Dest [${pageIds[item.page]} 0 R /XYZ 0 792 0]`];
      if (index > 0) parts.push(`/Prev ${itemIds[index - 1]} 0 R`);
      if (index < itemIds.length - 1) parts.push(`/Next ${itemIds[index + 1]} 0 R`);
      objects[itemIds[index] - 1] = `<< ${parts.join(" ")} >>`;
    });
    objects[outlineId - 1] = `<< /Type /Outlines /First ${itemIds[0]} 0 R /Last ${itemIds[itemIds.length - 1]} 0 R /Count ${itemIds.length} >>`;
    outlines = ` /Outlines ${outlineId} 0 R`;
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R${outlines} >>`;
  // Encrypted files carry no Info strings (they would need encrypting too).
  const info = fileKey ? add("<< >>") : add(`<< /Title (${escape(options.title ?? "")}) /Author (${escape(options.author ?? "")}) >>`);
  const encryptId = encryptDict ? add(encryptDict) : 0;

  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  const extra = encryptId ? ` /Encrypt ${encryptId} 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>]` : "";
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R${extra} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** Generated prose lines: paragraphs of filler, each paragraph's first line indented. */
export function proseLines(marker: string, paragraphs: number, lineWords = 11, linesPer = 4): PdfLine[] {
  const words = ["lantern", "harbour", "quiet", "river", "stone", "window", "morning", "letter", "garden", "candle", "road", "evening"];
  const lines: PdfLine[] = [];
  for (let p = 0; p < paragraphs; p += 1) {
    for (let l = 0; l < linesPer; l += 1) {
      const list: string[] = [];
      for (let w = 0; w < lineWords; w += 1) list.push(words[(p * 5 + l * 3 + w) % words.length]);
      if (l === 0) list[0] = `${marker}${p}`;
      lines.push({ text: list.join(" ") + (l === linesPer - 1 ? "." : ""), x: l === 0 ? 90 : 72 });
    }
  }
  return lines;
}
