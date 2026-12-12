import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAudiobookProbe } from "../src/lib/books/audiobook-media.ts";

const aac = { codec_type: "audio", codec_name: "aac", codec_tag_string: "mp4a" };
const cover = { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } };

test("an M4B single AAC track can use chapter markers, artwork, or a default chapter", () => {
  const result = parseAudiobookProbe({ format: { duration: "60.2", tags: { title: "Title", NARRATOR: "Voice" } }, streams: [aac, cover] });
  assert.deepEqual(result, { title: "Title", author: null, narrator: "Voice", chapters: [{ title: "Start", start: 0 }], duration: 60.2 });
  const timed = parseAudiobookProbe({ format: { duration: "60" }, streams: [aac],
    chapters: [{ start_time: "0", tags: { title: "First" } }, { start_time: "30" }] });
  assert.deepEqual(timed.chapters, [{ title: "First", start: 0 }, { title: "Chapter 2", start: 30 }]);
});

test("the M4B importer rejects multiple recordings, encrypted audio, plain MP3 and invalid timelines", () => {
  const format = { duration: "10" };
  for (const streams of [[aac, aac], [{ ...aac, codec_tag_string: "enca" }], [{ ...aac, codec_name: "mp3" }],
      [aac, { codec_type: "video", disposition: { attached_pic: 0 } }]]) {
    assert.throws(() => parseAudiobookProbe({ format, streams }), /one unencrypted AAC/);
  }
  assert.throws(() => parseAudiobookProbe({ format, streams: [aac], chapters: [{ start_time: "0" }, { start_time: "10" }] }),
    /invalid chapter markers/);
});
