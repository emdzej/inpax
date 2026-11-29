/**
 * Windows-1252 codec. BMW `.ips` / `.h` sources are cp1252 (German
 * umlauts in comments and strings); browsers decode it natively via
 * `TextDecoder` but `TextEncoder` only writes UTF-8, so saving back
 * needs this encoder. Characters cp1252 can't represent become `?`.
 */

const decoder = new TextDecoder("windows-1252");

export function decodeCp1252(bytes: ArrayBuffer | Uint8Array): string {
  return decoder.decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

/** cp1252 bytes 0x80–0x9F → Unicode (the block where it differs from Latin-1). */
const HIGH: ReadonlyArray<number | undefined> = [
  0x20ac, undefined, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, undefined, 0x017d, undefined,
  undefined, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, undefined, 0x017e, 0x0178,
];
const REVERSE = new Map<number, number>();
HIGH.forEach((cp, i) => {
  if (cp !== undefined) REVERSE.set(cp, 0x80 + i);
});

export function encodeCp1252(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) out[n++] = cp;
    else out[n++] = REVERSE.get(cp) ?? 0x3f;
  }
  return out.subarray(0, n);
}
