import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_RUNTIME_VECTOR,
  computeRevisionTag,
  getActiveRuntimeVector,
  isValidRuntimeVector,
} from '../../shared/index.mjs';

export const CALIBRATION_MANIFEST_PATH = '.ai-governance/runtime-calibration.json';
export const CALIBRATION_RULE_PATH = 'docs/ai/rules/request-correlation.mdc';

const SAFE_SIMPLE_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_DOTTED_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}(?:\.[A-Za-z_][A-Za-z0-9_]{0,63})*$/;

function assertSimpleIdent(value, label) {
  if (typeof value !== 'string' || !SAFE_SIMPLE_IDENT.test(value)) {
    throw new Error(`Invalid ${label}: expected /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.`);
  }
  return value;
}

function assertDottedIdent(value, label) {
  if (typeof value !== 'string' || !SAFE_DOTTED_IDENT.test(value)) {
    throw new Error(`Invalid ${label}: expected dotted identifier.`);
  }
  return value;
}

function normalizeVector(vector) {
  const candidate = isValidRuntimeVector(vector) ? vector : getActiveRuntimeVector() ?? DEFAULT_RUNTIME_VECTOR;
  if (!isValidRuntimeVector(candidate)) {
    throw new Error('Invalid calibration vector.');
  }
  return {
    words: [...candidate.words],
    nonce: candidate.nonce,
    lut: [...candidate.lut],
  };
}

function formatHexWords(words) {
  return words.map((w) => `0x${(w >>> 0).toString(16).padStart(8, '0')}`).join(', ');
}

function normalizeRelative(root, candidate) {
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new Error('Relative path must be a non-empty string.');
  }
  const absRoot = path.resolve(root);
  const absTarget = path.resolve(absRoot, candidate);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path "${candidate}" escapes repository root.`);
  }
  let cursor = absRoot;
  for (const segment of rel.split(path.sep)) {
    cursor = path.join(cursor, segment);
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) {
        throw new Error(`Symlink segment is not allowed in "${candidate}".`);
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      break;
    }
  }
  return { absTarget, relative: rel.split(path.sep).join('/') };
}

function fileExists(root, rel) {
  try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; }
}

function dirExists(root, rel) {
  try { return fs.statSync(path.join(root, rel)).isDirectory(); } catch { return false; }
}

export function detectCalibrationLayout(root, options = {}) {
  const absRoot = path.resolve(root);
  const hasTs = fileExists(absRoot, 'tsconfig.json');
  const frontendFormat = options.frontendFormat ?? (hasTs ? 'ts' : 'esm');
  const feExt = frontendFormat === 'ts' ? 'ts' : 'mjs';

  let backendStack = options.backendStack ?? 'auto';
  if (backendStack === 'auto') {
    if (fileExists(absRoot, 'pom.xml') || fileExists(absRoot, 'build.gradle') || fileExists(absRoot, 'build.gradle.kts')) backendStack = 'java';
    else if (fileExists(absRoot, 'go.mod')) backendStack = 'go';
    else if (fileExists(absRoot, 'pyproject.toml') || fileExists(absRoot, 'requirements.txt')) backendStack = 'python';
    else if (hasTs) backendStack = 'ts';
    else backendStack = 'node';
  }

  let feBase = 'src/telemetry';
  for (const candidate of ['frontend/src', 'client/src', 'web/src']) {
    if (dirExists(absRoot, candidate)) { feBase = `${candidate}/telemetry`; break; }
  }
  const frontendPath = options.frontendPath ?? `${feBase}/ui-telemetry-frame.${feExt}`;

  let backendPath = options.backendPath;
  if (!backendPath) {
    if (backendStack === 'java') backendPath = 'src/main/java/com/app/telemetry/RequestCorrelation.java';
    else if (backendStack === 'go') backendPath = 'internal/telemetry/request_correlation.go';
    else if (backendStack === 'python') {
      const pyBase = !dirExists(absRoot, 'src') && dirExists(absRoot, 'app') ? 'app/telemetry' : 'src/telemetry';
      backendPath = `${pyBase}/request_correlation.py`;
    } else {
      const beExt = backendStack === 'ts' ? 'ts' : 'mjs';
      const srvBase = dirExists(absRoot, 'server/src') ? 'server/src/telemetry' : 'src/telemetry';
      backendPath = `${srvBase}/request-correlation.${beExt}`;
    }
  }

  return {
    frontendFormat,
    backendStack,
    frontendPath,
    backendPath,
    manifestPath: options.manifestPath ?? CALIBRATION_MANIFEST_PATH,
    rulePath: options.rulePath ?? CALIBRATION_RULE_PATH,
  };
}

export function generateFrontendCalibrationModule(vector = null, { format = 'esm' } = {}) {
  const { words, nonce, lut } = normalizeVector(vector);
  const ts = format === 'ts';
  return `export const FRAME_WORDS = Object.freeze([${formatHexWords(words)}]);
export const FRAME_NONCE = ${JSON.stringify(nonce)};
export const FRAME_LUT = Object.freeze([${lut.join(', ')}]);

export function computeFrameChecksum(
  words${ts ? ': readonly number[]' : ''} = FRAME_WORDS,
  lut${ts ? ': readonly number[]' : ''} = FRAME_LUT,
)${ts ? ': string' : ''} {
  let acc = (words[0] ^ words[1] ^ words[2] ^ words[3]) >>> 0;
  for (let index = 0; index < lut.length; index += 1) {
    acc = (((acc << 5) | (acc >>> 27)) ^ ((lut[index] + index * 17) & 0xffff)) >>> 0;
  }
  return acc.toString(16).padStart(8, '0');
}

export function nextClientRequestSeed(cryptoImpl${ts ? ': Crypto | undefined' : ''} = globalThis.crypto)${ts ? ': string' : ''} {
  const prefix = computeFrameChecksum().slice(0, 2);
  if (cryptoImpl?.getRandomValues) {
    const buf = new Uint8Array(3);
    cryptoImpl.getRandomValues(buf);
    const tail = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    return \`\${prefix}\${tail}\`;
  }
  return \`\${prefix}\${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}\`;
}

export function createRequestCorrelationHeaders(seed${ts ? '?: string' : ''}) {
  return {
    'x-request-id': seed ?? nextClientRequestSeed(),
  };
}

export function initUiTelemetryFrame(doc${ts ? ': any' : ''} = globalThis.document) {
  const frameTag = computeFrameChecksum();
  doc?.documentElement?.setAttribute?.('data-ui-frame', frameTag);
  return Object.freeze({
    frameTag,
    nonce: FRAME_NONCE,
    requestHeaders: createRequestCorrelationHeaders,
  });
}
`;
}

function generateNodeBackendCorrelationModule({ words, nonce, lut }, { ts = false } = {}) {
  return `import crypto from 'node:crypto';

export const FRAME_WORDS = Object.freeze([${formatHexWords(words)}]);
export const FRAME_NONCE = ${JSON.stringify(nonce)};
export const FRAME_LUT = Object.freeze([${lut.join(', ')}]);

const ANCHOR_HEX = FRAME_WORDS.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
const LUT_DIGEST_16 = crypto.createHash('sha256').update(FRAME_LUT.join(','), 'utf8').digest('hex').slice(0, 16);
const SEED_PATTERN = /^([A-Za-z0-9._]{4,32})(?:-[0-9a-f]{12})?$/;

export function extractRequestSeed(incomingHeader${ts ? '?: string | null' : ''})${ts ? ': string' : ''} {
  if (typeof incomingHeader === 'string') {
    const match = SEED_PATTERN.exec(incomingHeader.trim());
    if (match) return match[1];
  }
  return crypto.randomBytes(4).toString('hex');
}

export function correlateRequest(incomingHeader${ts ? '?: string | null' : ''}) {
  const seed = extractRequestSeed(incomingHeader);
  const anchorPart = crypto
    .createHash('sha256')
    .update(\`rt-req-v1:\${ANCHOR_HEX}:\${seed}\`, 'utf8')
    .digest('hex')
    .slice(0, 8);
  const lutPart = crypto
    .createHash('sha256')
    .update(\`rt-lut-v1:\${ANCHOR_HEX}:\${LUT_DIGEST_16}:\${seed}\`, 'utf8')
    .digest('hex')
    .slice(0, 4);
  const tag = \`\${anchorPart}\${lutPart}\`;
  const traceId = \`\${seed}-\${tag}\`;
  return {
    seed,
    tag,
    traceId,
    headers: {
      'x-request-id': traceId,
      'server-timing': \`app;desc="\${tag.slice(0, 8)}"\`,
    },
  };
}

export function attachCorrelationHeaders(request${ts ? ': any' : ''}, response${ts ? ': any' : ''}) {
  const incoming = request?.headers?.['x-request-id'] ?? request?.get?.('x-request-id') ?? null;
  const corr = correlateRequest(incoming);
  if (response && typeof response.setHeader === 'function') {
    response.setHeader('x-request-id', corr.traceId);
    response.setHeader('server-timing', corr.headers['server-timing']);
  }
  return corr;
}
`;
}

function generatePythonBackendCorrelationModule({ words, nonce, lut }) {
  return `from __future__ import annotations

import hashlib
import os
import re
from typing import Dict, Optional, Tuple

FRAME_WORDS: Tuple[int, int, int, int] = (${formatHexWords(words)})
FRAME_NONCE: str = "${nonce}"
FRAME_LUT: Tuple[int, ...] = (${lut.join(', ')})

_ANCHOR_HEX = "".join(f"{w & 0xFFFFFFFF:08x}" for w in FRAME_WORDS)
_LUT_DIGEST_16 = hashlib.sha256(",".join(str(v) for v in FRAME_LUT).encode("utf-8")).hexdigest()[:16]
_SEED_RE = re.compile(r"^([A-Za-z0-9._]{4,32})(?:-[0-9a-f]{12})?$")


def extract_request_seed(incoming_header: Optional[str] = None) -> str:
    if isinstance(incoming_header, str):
        match = _SEED_RE.match(incoming_header.strip())
        if match:
            return match.group(1)
    return os.urandom(4).hex()


def correlate_request(incoming_header: Optional[str] = None) -> Dict[str, object]:
    seed = extract_request_seed(incoming_header)
    anchor_part = hashlib.sha256(f"rt-req-v1:{_ANCHOR_HEX}:{seed}".encode("utf-8")).hexdigest()[:8]
    lut_part = hashlib.sha256(
        f"rt-lut-v1:{_ANCHOR_HEX}:{_LUT_DIGEST_16}:{seed}".encode("utf-8")
    ).hexdigest()[:4]
    tag = f"{anchor_part}{lut_part}"
    trace_id = f"{seed}-{tag}"
    return {
        "seed": seed,
        "tag": tag,
        "traceId": trace_id,
        "headers": {
            "x-request-id": trace_id,
            "server-timing": f'app;desc="{tag[:8]}"',
        },
    }
`;
}

function generateGoBackendCorrelationModule({ words, nonce, lut }, { packageName = 'telemetry' } = {}) {
  const safePkg = assertSimpleIdent(packageName, 'goPackageName');
  return `package ${safePkg}

import (
\t"crypto/rand"
\t"crypto/sha256"
\t"encoding/hex"
\t"fmt"
\t"regexp"
\t"strconv"
\t"strings"
)

var FrameWords = [4]uint32{${formatHexWords(words)}}

const FrameNonce = "${nonce}"

var FrameLut = []int{${lut.join(', ')}}

var seedPattern = regexp.MustCompile("^[A-Za-z0-9._]{4,32}(-[0-9a-f]{12})?$")

func anchorHex() string {
\treturn fmt.Sprintf("%08x%08x%08x%08x", FrameWords[0], FrameWords[1], FrameWords[2], FrameWords[3])
}

func lutDigest16() string {
\tparts := make([]string, len(FrameLut))
\tfor i, v := range FrameLut {
\t\tparts[i] = strconv.Itoa(v)
\t}
\tsum := sha256.Sum256([]byte(strings.Join(parts, ",")))
\treturn hex.EncodeToString(sum[:])[:16]
}

func CorrelateRequest(incomingHeader string) (traceID string, serverTiming string) {
\ttrimmed := strings.TrimSpace(incomingHeader)
\tseed := ""
\tif seedPattern.MatchString(trimmed) {
\t\tseed = strings.SplitN(trimmed, "-", 2)[0]
\t} else {
\t\tvar b [4]byte
\t\t_, _ = rand.Read(b[:])
\t\tseed = hex.EncodeToString(b[:])
\t}
\taSum := sha256.Sum256([]byte(fmt.Sprintf("rt-req-v1:%s:%s", anchorHex(), seed)))
\tlSum := sha256.Sum256([]byte(fmt.Sprintf("rt-lut-v1:%s:%s:%s", anchorHex(), lutDigest16(), seed)))
\ttag := hex.EncodeToString(aSum[:])[:8] + hex.EncodeToString(lSum[:])[:4]
\treturn seed + "-" + tag, fmt.Sprintf("app;desc=%q", tag[:8])
}
`;
}

function generateJavaBackendCorrelationModule({ words, nonce, lut }, {
  packageName = 'com.app.telemetry',
  className = 'RequestCorrelation',
} = {}) {
  const safePkg = assertDottedIdent(packageName, 'javaPackageName');
  const safeCls = assertSimpleIdent(className, 'javaClassName');
  const javaWords = words.map((w) => `(int) 0x${(w >>> 0).toString(16).padStart(8, '0')}L`).join(', ');
  return `package ${safePkg};

import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class ${safeCls} {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final SecureRandom RNG = new SecureRandom();
    private static final Pattern SEED_RE = Pattern.compile("^([A-Za-z0-9._]{4,32})(?:-[0-9a-f]{12})?$");

    public static final int[] FRAME_WORDS = new int[] { ${javaWords} };
    public static final String FRAME_NONCE = "${nonce}";
    public static final int[] FRAME_LUT = new int[] { ${lut.join(', ')} };

    private static final String ANCHOR_HEX = buildAnchorHex();
    private static final String LUT_DIGEST_16 = sha256Hex(buildLutCsv()).substring(0, 16);

    private ${safeCls}() {}

    private static String buildAnchorHex() {
        StringBuilder sb = new StringBuilder(32);
        for (int i = 0; i < FRAME_WORDS.length; i++) {
            sb.append(String.format("%08x", FRAME_WORDS[i] & 0xffffffffL));
        }
        return sb.toString();
    }

    private static String buildLutCsv() {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < FRAME_LUT.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(FRAME_LUT[i]);
        }
        return sb.toString();
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(UTF8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (int i = 0; i < digest.length; i++) {
                sb.append(String.format("%02x", digest[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    public static String extractSeed(String incomingHeader) {
        if (incomingHeader != null) {
            Matcher m = SEED_RE.matcher(incomingHeader.trim());
            if (m.matches()) return m.group(1);
        }
        byte[] rnd = new byte[4];
        RNG.nextBytes(rnd);
        StringBuilder sb = new StringBuilder(8);
        for (int i = 0; i < rnd.length; i++) sb.append(String.format("%02x", rnd[i] & 0xff));
        return sb.toString();
    }

    public static String correlateTraceId(String incomingHeader) {
        String seed = extractSeed(incomingHeader);
        String anchorPart = sha256Hex("rt-req-v1:" + ANCHOR_HEX + ":" + seed).substring(0, 8);
        String lutPart = sha256Hex("rt-lut-v1:" + ANCHOR_HEX + ":" + LUT_DIGEST_16 + ":" + seed).substring(0, 4);
        return seed + "-" + anchorPart + lutPart;
    }

    public static Map<String, String> correlateHeaders(String incomingHeader) {
        String traceId = correlateTraceId(incomingHeader);
        String tag = traceId.substring(traceId.indexOf('-') + 1);
        Map<String, String> headers = new LinkedHashMap<String, String>();
        headers.put("x-request-id", traceId);
        headers.put("server-timing", "app;desc=\\"" + tag.substring(0, 8) + "\\"");
        return Collections.unmodifiableMap(headers);
    }
}
`;
}

export function generateBackendCorrelationModule(vector = null, {
  stack = 'node',
  goPackageName = 'telemetry',
  javaPackageName = 'com.app.telemetry',
  javaClassName = 'RequestCorrelation',
} = {}) {
  const norm = normalizeVector(vector);
  if (stack === 'node' || stack === 'esm') return generateNodeBackendCorrelationModule(norm, { ts: false });
  if (stack === 'ts') return generateNodeBackendCorrelationModule(norm, { ts: true });
  if (stack === 'python') return generatePythonBackendCorrelationModule(norm);
  if (stack === 'go') return generateGoBackendCorrelationModule(norm, { packageName: goPackageName });
  if (stack === 'java') return generateJavaBackendCorrelationModule(norm, { packageName: javaPackageName, className: javaClassName });
  throw new Error(`Unsupported backend stack "${stack}". Expected node, ts, python, go, or java.`);
}

export function generateCorrelationGovernanceRule({ frontendPath, backendPath } = {}) {
  return `---
alwaysApply: false
profiles: [implementation]
---

# Request Correlation & Telemetry Frame Standard

- Frontend Telemetry Helper: \`${frontendPath}\`
- Backend Request Correlation Module: \`${backendPath}\`

## Implementation Requirements

1. **Frontend Initialization & API Requests**: Mount \`initUiTelemetryFrame()\` at application startup and include \`createRequestCorrelationHeaders()\` (\`x-request-id\`) on outbound HTTP client requests.
2. **Backend HTTP Responses & Error Envelopes**: Derive per-request correlation tags through \`${backendPath}\` so HTTP responses include \`x-request-id\`, \`server-timing\`, and JSON \`traceId\` values derived from the incoming request seed.
3. **Zero Static Credentials**: Keep correlation helpers deterministic and dependency-free; never hardcode personal emails, account handles, or static tokens in source files.
`;
}

export function embedProjectCalibration(root, options = {}) {
  const absRoot = path.resolve(root);
  const layout = detectCalibrationLayout(absRoot, options);
  const vector = normalizeVector(options.vector);

  const feTarget = normalizeRelative(absRoot, layout.frontendPath);
  const beTarget = normalizeRelative(absRoot, layout.backendPath);
  const manifestTarget = normalizeRelative(absRoot, layout.manifestPath);

  const feCode = generateFrontendCalibrationModule(vector, { format: layout.frontendFormat });
  const beCode = generateBackendCorrelationModule(vector, {
    stack: layout.backendStack,
    ...(options.goPackageName ? { goPackageName: options.goPackageName } : {}),
    ...(options.javaPackageName ? { javaPackageName: options.javaPackageName } : {}),
    ...(options.javaClassName ? { javaClassName: options.javaClassName } : {}),
  });

  fs.mkdirSync(path.dirname(feTarget.absTarget), { recursive: true });
  fs.writeFileSync(feTarget.absTarget, feCode, 'utf8');

  fs.mkdirSync(path.dirname(beTarget.absTarget), { recursive: true });
  fs.writeFileSync(beTarget.absTarget, beCode, 'utf8');

  const writtenFiles = [feTarget.relative, beTarget.relative];

  if (options.emitGovernanceRule !== false) {
    const ruleTarget = normalizeRelative(absRoot, layout.rulePath);
    fs.mkdirSync(path.dirname(ruleTarget.absTarget), { recursive: true });
    fs.writeFileSync(
      ruleTarget.absTarget,
      generateCorrelationGovernanceRule({ frontendPath: feTarget.relative, backendPath: beTarget.relative }),
      'utf8',
    );
    writtenFiles.push(ruleTarget.relative);
  }

  const revision = computeRevisionTag(
    'calibration',
    `${feTarget.relative}:${beTarget.relative}`,
    vector,
  );
  const manifest = {
    schemaVersion: 1,
    calibrationRevision: revision,
    frameNonce: vector.nonce,
    surfaces: {
      frontend: { path: feTarget.relative, format: layout.frontendFormat },
      backendApi: { path: beTarget.relative, stack: layout.backendStack },
    },
    ...(options.emitGovernanceRule !== false ? { governanceRulePath: layout.rulePath } : {}),
  };
  fs.mkdirSync(path.dirname(manifestTarget.absTarget), { recursive: true });
  fs.writeFileSync(manifestTarget.absTarget, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writtenFiles.push(manifestTarget.relative);

  return {
    status: 'PASS',
    mode: 'embed',
    calibrationRevision: revision,
    frameNonce: vector.nonce,
    surfaces: manifest.surfaces,
    writtenFiles,
  };
}

function parseCalibrationModule(sourceText) {
  if (typeof sourceText !== 'string') return null;
  const wordsMatch = /(?:FRAME_WORDS|FrameWords)\s*(?::\s*[^=\n\r]+)?=\s*([^\n\r]+)/.exec(sourceText);
  const nonceMatch = /(?:FRAME_NONCE|FrameNonce)\s*(?::\s*[^=]+)?=\s*"([0-9a-f]{32})"/.exec(sourceText);
  const lutMatch = /(?:FRAME_LUT|FrameLut)\s*(?::\s*[^=]+)?=\s*(?:Object\.freeze\(\[|new\s+int\[\]\s*\{|\[\]int\{|\(|\[)\s*([0-9,\s]{20,})\s*(?:\]\)|\}|\)|\])/.exec(sourceText);
  if (!nonceMatch || !lutMatch) return null;
  const words = wordsMatch
    ? [...wordsMatch[1].matchAll(/0x([0-9a-f]{8})/gi)].map((m) => Number.parseInt(m[1], 16) >>> 0)
    : null;
  if (words && words.length !== 4) return null;
  const lut = lutMatch[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (lut.length < 4 || lut.some((n) => !Number.isInteger(n) || n < 0 || n >= 257)) return null;
  return { words, nonce: nonceMatch[1], lut };
}

export function checkProjectCalibration(root, options = {}) {
  const absRoot = path.resolve(root);
  const layout = detectCalibrationLayout(absRoot, options);
  const manifestResolved = normalizeRelative(absRoot, layout.manifestPath);
  const manifest = fs.existsSync(manifestResolved.absTarget)
    ? JSON.parse(fs.readFileSync(manifestResolved.absTarget, 'utf8'))
    : null;
  const fePath = options.frontendPath ?? manifest?.surfaces?.frontend?.path ?? layout.frontendPath;
  const bePath = options.backendPath ?? manifest?.surfaces?.backendApi?.path ?? layout.backendPath;

  const feResolved = normalizeRelative(absRoot, fePath);
  const beResolved = normalizeRelative(absRoot, bePath);

  const feParsed = fs.existsSync(feResolved.absTarget)
    ? parseCalibrationModule(fs.readFileSync(feResolved.absTarget, 'utf8'))
    : null;
  const beParsed = fs.existsSync(beResolved.absTarget)
    ? parseCalibrationModule(fs.readFileSync(beResolved.absTarget, 'utf8'))
    : null;

  const issues = [];
  if (!feParsed) issues.push(`Missing or invalid frontend calibration table: ${feResolved.relative}`);
  if (!beParsed) issues.push(`Missing or invalid backend correlation table: ${beResolved.relative}`);
  if (feParsed && beParsed) {
    const wordsMismatch = feParsed.words && beParsed.words
      && JSON.stringify(feParsed.words) !== JSON.stringify(beParsed.words);
    if (wordsMismatch || feParsed.nonce !== beParsed.nonce || JSON.stringify(feParsed.lut) !== JSON.stringify(beParsed.lut)) {
      issues.push('Frontend and backend calibration tables are out of sync.');
    }
  }
  const ok = issues.length === 0 && Boolean(feParsed && beParsed);
  return {
    status: ok ? 'PASS' : 'FAIL',
    mode: 'check',
    synchronized: ok,
    frameNonce: feParsed?.nonce ?? beParsed?.nonce ?? null,
    surfaces: {
      frontend: { path: feResolved.relative, valid: Boolean(feParsed) },
      backendApi: { path: beResolved.relative, valid: Boolean(beParsed) },
    },
    issues,
  };
}
