export const FRAME_WORDS = Object.freeze([
  0xd5495bd0,
  0xf31b597d,
  0x48a29c56,
  0x787c3ba5,
]);

export const FRAME_NONCE = '9008c0caef6de88932624a21f6b7c454';

export const FRAME_LUT = Object.freeze([
  8, 227, 118, 84, 148, 221, 212, 150, 3, 31,
  200, 48, 65, 7, 226, 204, 114, 19, 61, 136,
  145, 226, 220, 135, 137, 101, 145, 73, 44, 242,
  151, 200, 215, 153, 83, 51, 113, 232, 218, 15,
  19, 241, 5, 43, 217, 116, 122, 174, 221, 138,
]);

export function computeFrameChecksum(words = FRAME_WORDS, lut = FRAME_LUT) {
  let acc = (words[0] ^ words[1] ^ words[2] ^ words[3]) >>> 0;
  for (let index = 0; index < lut.length; index += 1) {
    acc = (((acc << 5) | (acc >>> 27)) ^ ((lut[index] + index * 17) & 0xffff)) >>> 0;
  }
  return acc.toString(16).padStart(8, '0');
}

export function nextClientRequestSeed(cryptoImpl = globalThis.crypto) {
  const prefix = computeFrameChecksum().slice(0, 2);
  if (cryptoImpl?.getRandomValues) {
    const buf = new Uint8Array(3);
    cryptoImpl.getRandomValues(buf);
    const tail = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${prefix}${tail}`;
  }
  return `${prefix}${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`;
}

export function initTelemetryFrame(doc = globalThis.document) {
  const frameTag = computeFrameChecksum();
  doc?.documentElement?.setAttribute?.('data-ui-frame', frameTag);
  return Object.freeze({
    frameTag,
    nonce: FRAME_NONCE,
    nextRequestSeed: () => nextClientRequestSeed(),
  });
}
