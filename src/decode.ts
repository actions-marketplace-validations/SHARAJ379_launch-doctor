/**
 * The text of a project file. Windows PowerShell 5.1 writes UTF-16 by default (`echo KEY=... > .env`), which read as
 * UTF-8 is a NUL byte between every character, so no pattern matches and the file looked clean.
 */
export interface Decoded {
  text: string;
  utf16: boolean;
}

/** How much of a file without a byte-order mark is looked at to tell its encoding. */
const SAMPLE = 4096;

const utf16 = (bytes: Buffer, bigEndian: boolean): Decoded => {
  const even = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  if (bigEndian) even.swap16();
  return { text: even.toString('utf16le'), utf16: true };
};

/** Null when the bytes are not text that can be read: UTF-32, or binary data behind a text file name. */
export function decodeText(bytes: Buffer): Decoded | null {
  const [a, b, c, d] = bytes;
  if ((a === 0xff && b === 0xfe && c === 0 && d === 0) || (a === 0 && b === 0 && c === 0xfe && d === 0xff)) return null;
  if (a === 0xff && b === 0xfe) return utf16(bytes.subarray(2), false);
  if (a === 0xfe && b === 0xff) return utf16(bytes.subarray(2), true);

  const sample = bytes.subarray(0, SAMPLE);
  let atEven = 0;
  let atOdd = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] !== 0) continue;
    if (i % 2) atOdd++;
    else atEven++;
  }
  const half = sample.length / 2;
  // Mostly Latin text in UTF-16 has a zero in every other byte, nearly always on the same side.
  if (atOdd > half * 0.3 && atEven < atOdd / 10) return utf16(bytes, false);
  if (atEven > half * 0.3 && atOdd < atEven / 10) return utf16(bytes, true);
  // A stray NUL in a source file is normal; many of them mean it is not text.
  if (atEven + atOdd > sample.length / 10) return null;
  // The UTF-8 byte-order mark some Windows editors add would break JSON.parse.
  return { text: bytes.toString('utf8').replace(/^﻿/, ''), utf16: false };
}
