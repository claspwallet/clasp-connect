import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ripemd160 } from "./ripemd160";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const utf8 = (s: string) => new TextEncoder().encode(s);

/** The algorithm's published test vectors (Dobbertin, Bosselaers and Preneel, 1996). */
const VECTORS: [string, string][] = [
  ["", "9c1185a5c5e9fc54612808977ee8f548b2258d31"],
  ["a", "0bdc9d2d256b3ee9daae347be6f4dc835a467ffe"],
  ["abc", "8eb208f7e05d987a9b044a8e98c6b087f15a0bfc"],
  ["message digest", "5d0689ef49d2fae572b881b123a85ffa21595f36"],
  ["abcdefghijklmnopqrstuvwxyz", "f71c27109c692c1b56bbdceb5b9d2865b3708dbc"],
  ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "12a053384a9c0c88e405a06c27dcf49ada62eb2b"],
  ["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", "b0e20b6e3116640286ed3a87a5713079b21f5189"],
  ["1234567890".repeat(8), "9b752e45573d4b39f4dbd3323cab82bf63326bfb"],
  ["a".repeat(1_000_000), "52783243c1697bdbe16d37f97f68f08325dc1528"],
];

describe("ripemd160", () => {
  it.each(VECTORS)("matches the published vector for %j", (input, digest) => {
    expect(hex(ripemd160(utf8(input)))).toBe(digest);
  });

  it("returns 20 bytes", () => {
    expect(ripemd160(new Uint8Array(0))).toHaveLength(20);
  });

  it("matches node:crypto on every length around the block boundaries, where padding goes wrong", () => {
    let reference: ((b: Buffer) => string) | null = null;
    try {
      createHash("ripemd160").update("probe").digest();
      reference = (b) => createHash("ripemd160").update(b).digest("hex");
    } catch {
      /* OpenSSL 3 builds without the legacy provider have no ripemd160: the vectors above still stand */
    }
    if (!reference) return;
    for (let len = 0; len <= 200; len++) {
      const input = randomBytes(len);
      expect(hex(ripemd160(input)), `length ${len}`).toBe(reference(input));
    }
  });

  it("does not change its input", () => {
    const input = utf8("abc");
    const copy = input.slice();
    ripemd160(input);
    expect(input).toEqual(copy);
  });
});
