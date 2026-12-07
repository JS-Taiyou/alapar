import { assert, assertEquals, assertNotEquals } from "@test/compat";
import { describe, it } from "@test/compat";
import { generateETag } from "./etag";

describe("generateETag", () => {
  it("is deterministic for the same input", () => {
    assertEquals(generateETag({ a: 1 }), generateETag({ a: 1 }));
  });

  it("returns a quoted string", () => {
    const tag = generateETag({ x: 1 });
    assert(tag.startsWith('"') && tag.endsWith('"'), `expected quoted tag, got: ${tag}`);
    assert(tag.length < 32, `ETag unexpectedly long: ${tag.length}`);
  });

  it("differs for different object contents", () => {
    assertNotEquals(generateETag({ a: 1 }), generateETag({ a: 2 }));
  });
});
