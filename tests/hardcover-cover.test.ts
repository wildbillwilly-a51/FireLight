import assert from "node:assert/strict";
import test from "node:test";
import { hardcoverCoverUrl } from "../src/lib/hardcover-cover.ts";

test("catalog artwork accepts only public HTTPS URLs on Hardcover's image host", () => {
  const cover = "https://assets.hardcover.app/editions/42/cover.jpg";
  assert.equal(hardcoverCoverUrl(cover), cover);
  for (const value of [
    null, "not a URL", cover.replace("https:", "http:"), `blob:${cover}`,
    cover.replace("/editions", ":444/editions"), cover.replace("assets.", "reader."),
    `${cover}?signature=secret`, `${cover}#fragment`, cover.replace("//", "//name:password@"),
  ]) assert.equal(hardcoverCoverUrl(value), undefined);
});
