import { describe, expect, it } from "vitest";
import { dataUrlToBlob } from "@/lib/dataUrlBlob";

// The app CSP has no `data:` in connect-src, so the form must decode the
// compressed photo itself instead of `fetch(dataUrl)`.
describe("dataUrlToBlob", () => {
  it("decodes a base64 data URL with its mime type", async () => {
    const blob = dataUrlToBlob("data:image/jpeg;base64,/9j/AAE=");
    expect(blob.type).toBe("image/jpeg");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0x00, 0x01]);
  });

  it("rejects anything that is not a base64 data URL", () => {
    expect(() => dataUrlToBlob("https://example.com/a.jpg")).toThrow();
    expect(() => dataUrlToBlob("data:image/jpeg,plain")).toThrow();
  });
});
