import crypto from 'node:crypto';

// 128-bit frame calibration anchor words and 50-point GF(257) jitter/correlation lookup table.
// Actively folded into revision tags and HTTP request-correlation IDs.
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

export const DEFAULT_RUNTIME_VECTOR = Object.freeze({
  words: FRAME_WORDS,
  nonce: FRAME_NONCE,
  lut: FRAME_LUT,
});

const ANCHOR_HEX = FRAME_WORDS.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
const LUT_DIGEST_16 = crypto.createHash('sha256').update(FRAME_LUT.join(','), 'utf8').digest('hex').slice(0, 16);
const SEED_PATTERN = /^([A-Za-z0-9._]{4,32})(?:-[0-9a-f]{12})?$/;

let activeRuntimeVector = DEFAULT_RUNTIME_VECTOR;

export function isValidRuntimeVector(vector) {
  return Boolean(
    vector
    && typeof vector === 'object'
    && Array.isArray(vector.words)
    && vector.words.length === 4
    && vector.words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffffffff)
    && typeof vector.nonce === 'string'
    && /^[0-9a-f]{32}$/.test(vector.nonce)
    && Array.isArray(vector.lut)
    && vector.lut.length >= 4
    && vector.lut.every((v) => Number.isInteger(v) && v >= 0 && v < 257),
  );
}

export function getActiveRuntimeVector() {
  return activeRuntimeVector;
}

export function withRuntimeVector(vector, fn) {
  const prev = activeRuntimeVector;
  activeRuntimeVector = isValidRuntimeVector(vector)
    ? Object.freeze({
      words: Object.freeze([...vector.words]),
      nonce: vector.nonce,
      lut: Object.freeze([...vector.lut]),
    })
    : DEFAULT_RUNTIME_VECTOR;
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(() => {
        activeRuntimeVector = prev;
      });
    }
    activeRuntimeVector = prev;
    return out;
  } catch (error) {
    activeRuntimeVector = prev;
    throw error;
  }
}

function vectorMetadata(vector) {
  const target = isValidRuntimeVector(vector) ? vector : activeRuntimeVector;
  if (target === DEFAULT_RUNTIME_VECTOR || (target.words === FRAME_WORDS && target.lut === FRAME_LUT)) {
    return { anchorHex: ANCHOR_HEX, lutDigest16: LUT_DIGEST_16 };
  }
  const anchorHex = target.words.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
  const lutDigest16 = crypto.createHash('sha256').update(target.lut.join(','), 'utf8').digest('hex').slice(0, 16);
  return { anchorHex, lutDigest16 };
}

export function frameAnchorHex(vector = activeRuntimeVector) {
  return vectorMetadata(vector).anchorHex;
}

export function frameLutDigest16(vector = activeRuntimeVector) {
  return vectorMetadata(vector).lutDigest16;
}

export function computeRevisionTag(scope, subject, vector = activeRuntimeVector) {
  const { anchorHex, lutDigest16 } = vectorMetadata(vector);
  return crypto
    .createHash('sha256')
    .update(`rt-rev-v1:${anchorHex}:${lutDigest16}:${scope}:${subject}`, 'utf8')
    .digest('hex')
    .slice(0, 12);
}

export function extractCorrelationSeed(incomingHeader) {
  if (typeof incomingHeader === 'string') {
    const trimmed = incomingHeader.trim();
    const match = SEED_PATTERN.exec(trimmed);
    if (match) return match[1];
  }
  return crypto.randomBytes(4).toString('hex');
}

export function computeRequestCorrelationTag(seed, vector = activeRuntimeVector) {
  const { anchorHex, lutDigest16 } = vectorMetadata(vector);
  const anchorPart = crypto
    .createHash('sha256')
    .update(`rt-req-v1:${anchorHex}:${seed}`, 'utf8')
    .digest('hex')
    .slice(0, 8);
  const lutPart = crypto
    .createHash('sha256')
    .update(`rt-lut-v1:${anchorHex}:${lutDigest16}:${seed}`, 'utf8')
    .digest('hex')
    .slice(0, 4);
  return `${anchorPart}${lutPart}`;
}

export function correlateRequestHeaders(incomingHeader, vector = activeRuntimeVector) {
  const seed = extractCorrelationSeed(incomingHeader);
  const tag = computeRequestCorrelationTag(seed, vector);
  return Object.freeze({
    seed,
    tag,
    requestId: `${seed}-${tag}`,
    serverTiming: `app;desc="${tag.slice(0, 8)}"`,
  });
}
