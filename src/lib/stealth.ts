import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

// secp256k1 domain parameters (SEC 2)
const P =
  0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX =
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY =
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

interface CurvePoint {
  x: bigint;
  y: bigint;
  infinity?: boolean;
}

const POINT_INFINITY: CurvePoint = { x: 0n, y: 0n, infinity: true };
const G_POINT: CurvePoint = { x: GX, y: GY };

function mod(a: bigint, m: bigint): bigint {
  const res = a % m;
  return res >= 0n ? res : res + m;
}

function modPow(base: bigint, exp: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = mod(result * b, modulus);
    b = mod(b * b, modulus);
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, modulus: bigint): bigint {
  const val = mod(a, modulus);
  if (val === 0n) throw new Error("Cannot invert zero modulo prime.");
  let t = 0n;
  let newT = 1n;
  let r = modulus;
  let newR = val;
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r > 1n) throw new Error("Value is not invertible.");
  return mod(t, modulus);
}

function pointAdd(p1: CurvePoint, p2: CurvePoint): CurvePoint {
  if (p1.infinity) return p2;
  if (p2.infinity) return p1;

  if (p1.x === p2.x) {
    if (p1.y !== p2.y || p1.y === 0n) {
      return POINT_INFINITY;
    }
    // Point doubling: lambda = (3 * x^2) / (2 * y) mod P
    const num = mod(3n * p1.x * p1.x, P);
    const den = modInv(2n * p1.y, P);
    const lambda = mod(num * den, P);
    const x3 = mod(lambda * lambda - 2n * p1.x, P);
    const y3 = mod(lambda * (p1.x - x3) - p1.y, P);
    return { x: x3, y: y3 };
  }

  const num = mod(p2.y - p1.y, P);
  const den = modInv(p2.x - p1.x, P);
  const lambda = mod(num * den, P);
  const x3 = mod(lambda * lambda - p1.x - p2.x, P);
  const y3 = mod(lambda * (p1.x - x3) - p1.y, P);
  return { x: x3, y: y3 };
}

function pointMul(k: bigint, point: CurvePoint = G_POINT): CurvePoint {
  const scalar = mod(k, N);
  if (scalar === 0n) throw new Error("Scalar must be non-zero modulo curve order.");
  let acc = POINT_INFINITY;
  let addend = point;
  let s = scalar;
  while (s > 0n) {
    if ((s & 1n) === 1n) {
      acc = pointAdd(acc, addend);
    }
    addend = pointAdd(addend, addend);
    s >>= 1n;
  }
  if (acc.infinity) throw new Error("Derived point at infinity.");
  return acc;
}

function bigintTo32Bytes(value: bigint): Uint8Array {
  return hexToBytes(mod(value, N).toString(16).padStart(64, "0"));
}

function fieldTo32Bytes(value: bigint): Uint8Array {
  return hexToBytes(mod(value, P).toString(16).padStart(64, "0"));
}

function compressPoint(point: CurvePoint): Uint8Array {
  if (point.infinity) throw new Error("Cannot compress point at infinity.");
  const prefix = (point.y & 1n) === 1n ? 0x03 : 0x02;
  const out = new Uint8Array(33);
  out[0] = prefix;
  out.set(fieldTo32Bytes(point.x), 1);
  return out;
}

function decompressPoint(compressedHex: string): CurvePoint {
  const cleaned = compressedHex.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^(02|03)[0-9a-f]{64}$/.test(cleaned)) {
    throw new Error("Expected 33-byte compressed secp256k1 public key.");
  }
  const isOdd = cleaned.startsWith("03");
  const x = BigInt(`0x${cleaned.slice(2)}`);
  if (x >= P) throw new Error("Public key X coordinate outside secp256k1 field.");
  const ySquared = mod(modPow(x, 3n, P) + 7n, P);
  // secp256k1 has P % 4 === 3, so sqrt(a) = a^((P + 1) / 4) mod P.
  let y = modPow(ySquared, (P + 1n) >> 2n, P);
  if (mod(y * y, P) !== ySquared) {
    throw new Error("Compressed point does not lie on secp256k1.");
  }
  const yIsOdd = (y & 1n) === 1n;
  if (yIsOdd !== isOdd) {
    y = P - y;
  }
  return { x, y };
}

function parseScalarHex(scalarHex: string, label: string): bigint {
  const cleaned = scalarHex.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new Error(`${label} must be a 32-byte hex private key.`);
  }
  const scalar = BigInt(`0x${cleaned}`);
  if (scalar <= 0n || scalar >= N) {
    throw new Error(`${label} scalar is out of secp256k1 range.`);
  }
  return scalar;
}

function randomValidScalar(): bigint {
  const bytes = new Uint8Array(32);
  while (true) {
    globalThis.crypto.getRandomValues(bytes);
    const candidate = BigInt(`0x${bytesToHex(bytes)}`);
    if (candidate > 0n && candidate < N) {
      return candidate;
    }
  }
}

export function toEip55ChecksumAddress(addressHex: string): string {
  const lower = addressHex.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(lower)) {
    throw new Error("Invalid 20-byte EVM address hex.");
  }
  const hashHex = bytesToHex(keccak_256(new TextEncoder().encode(lower)));
  let out = "0x";
  for (let i = 0; i < 40; i += 1) {
    const ch = lower[i];
    if (ch >= "a" && ch <= "f" && Number.parseInt(hashHex[i], 16) >= 8) {
      out += ch.toUpperCase();
    } else {
      out += ch;
    }
  }
  return out;
}

function evmAddressFromPoint(point: CurvePoint): string {
  const uncompressedXY = new Uint8Array(64);
  uncompressedXY.set(fieldTo32Bytes(point.x), 0);
  uncompressedXY.set(fieldTo32Bytes(point.y), 32);
  const digest = keccak_256(uncompressedXY);
  return toEip55ChecksumAddress(bytesToHex(digest.slice(12)));
}

export interface StealthKeyBundle {
  metaAddress: string;
  spendPubKey: string;
  viewPubKey: string;
  spendPrivKey: string;
  viewPrivKey: string;
}

export interface DerivedStealthPayment {
  stealthAddress: string;
  ephemeralPubKey: string;
  viewTag: string;
  metaAddress: string;
}

export interface StealthAnnouncementRecord {
  id: string;
  ephemeralPubKey: string;
  viewTag: string;
  stealthAddress: string;
  burnTxHash: string;
  amountUsdc: string;
  timestamp: string;
  recipientMainAddress?: string;
  baseTxHash?: string;
  claimed?: boolean;
  claimTxHash?: string;
}

export interface MatchedStealthPayment {
  announcement: StealthAnnouncementRecord;
  viewTagMatched: boolean;
  stealthAddress: string;
}

export function isValidStealthMetaAddress(metaAddress: string): boolean {
  try {
    parseStealthMetaAddress(metaAddress);
    return true;
  } catch {
    return false;
  }
}

export function parseStealthMetaAddress(metaAddress: string): {
  spendPubKey: string;
  viewPubKey: string;
  spendPoint: CurvePoint;
  viewPoint: CurvePoint;
} {
  const parts = metaAddress.trim().split(":");
  if (parts.length !== 4 || parts[0] !== "st" || parts[1] !== "base") {
    throw new Error(
      "Stealth meta-address must follow st:base:<spendPubHex>:<viewPubHex>."
    );
  }
  const spendPubKey = parts[2].replace(/^0x/i, "").toLowerCase();
  const viewPubKey = parts[3].replace(/^0x/i, "").toLowerCase();
  const spendPoint = decompressPoint(spendPubKey);
  const viewPoint = decompressPoint(viewPubKey);
  return {
    spendPubKey: `0x${spendPubKey}`,
    viewPubKey: `0x${viewPubKey}`,
    spendPoint,
    viewPoint,
  };
}

/**
 * Generates fresh secp256k1 spending and viewing keys locally in the client.
 * Private keys never leave the caller's device.
 */
export function generateStealthKeyBundle(): StealthKeyBundle {
  const spendScalar = randomValidScalar();
  const viewScalar = randomValidScalar();
  const spendPubHex = bytesToHex(compressPoint(pointMul(spendScalar)));
  const viewPubHex = bytesToHex(compressPoint(pointMul(viewScalar)));
  return {
    metaAddress: `st:base:${spendPubHex}:${viewPubHex}`,
    spendPubKey: `0x${spendPubHex}`,
    viewPubKey: `0x${viewPubHex}`,
    spendPrivKey: `0x${bytesToHex(bigintTo32Bytes(spendScalar))}`,
    viewPrivKey: `0x${bytesToHex(bigintTo32Bytes(viewScalar))}`,
  };
}

/**
 * Sender-side EIP-5564-inspired stealth address derivation for Base Sepolia (`0x...`).
 */
export function deriveStealthAddress(
  metaAddress: string,
  ephemeralPrivHex?: string
): DerivedStealthPayment {
  const { spendPoint, viewPoint } = parseStealthMetaAddress(metaAddress);
  const r = ephemeralPrivHex
    ? parseScalarHex(ephemeralPrivHex, "Ephemeral private key")
    : randomValidScalar();

  const ephemeralPoint = pointMul(r);
  const ephemeralPubKey = `0x${bytesToHex(compressPoint(ephemeralPoint))}`;

  const sharedPoint = pointMul(r, viewPoint);
  const sharedHash = keccak_256(compressPoint(sharedPoint));
  const viewTag = `0x${sharedHash[0].toString(16).padStart(2, "0")}`;

  const tweak = mod(BigInt(`0x${bytesToHex(sharedHash)}`), N);
  if (tweak === 0n) {
    throw new Error("Degenerate shared tweak encountered; retry derivation.");
  }

  const stealthPoint = pointAdd(spendPoint, pointMul(tweak));
  const stealthAddress = evmAddressFromPoint(stealthPoint);

  return {
    stealthAddress,
    ephemeralPubKey,
    viewTag,
    metaAddress: metaAddress.trim(),
  };
}

/**
 * Client-side announcement scanner using 1-byte `viewTag` pre-filtering
 * followed by exact stealth public-key verification.
 */
export function scanStealthAnnouncements(params: {
  announcements: StealthAnnouncementRecord[];
  spendPubKey: string;
  viewPrivKey: string;
}): MatchedStealthPayment[] {
  const spendPoint = decompressPoint(params.spendPubKey);
  const viewScalar = parseScalarHex(params.viewPrivKey, "View private key");
  const matches: MatchedStealthPayment[] = [];

  for (const announcement of params.announcements) {
    try {
      const ephemeralPoint = decompressPoint(announcement.ephemeralPubKey);
      const sharedPoint = pointMul(viewScalar, ephemeralPoint);
      const sharedHash = keccak_256(compressPoint(sharedPoint));
      const computedViewTag = `0x${sharedHash[0].toString(16).padStart(2, "0")}`;

      if (
        computedViewTag.toLowerCase() !== announcement.viewTag.trim().toLowerCase()
      ) {
        continue;
      }

      const tweak = mod(BigInt(`0x${bytesToHex(sharedHash)}`), N);
      if (tweak === 0n) continue;

      const derivedPoint = pointAdd(spendPoint, pointMul(tweak));
      const derivedAddress = evmAddressFromPoint(derivedPoint);

      if (
        derivedAddress.toLowerCase() ===
        announcement.stealthAddress.trim().toLowerCase()
      ) {
        matches.push({
          announcement,
          viewTagMatched: true,
          stealthAddress: derivedAddress,
        });
      }
    } catch {
      // Ignore malformed third-party announcements cleanly.
    }
  }

  return matches;
}

/**
 * Derives the one-time Base Sepolia EOA spending private key strictly on-device.
 */
export function deriveStealthPrivateKey(params: {
  ephemeralPubKey: string;
  spendPrivKey: string;
  viewPrivKey: string;
  expectedStealthAddress?: string;
}): { stealthPrivateKey: string; stealthAddress: string } {
  const spendScalar = parseScalarHex(params.spendPrivKey, "Spend private key");
  const viewScalar = parseScalarHex(params.viewPrivKey, "View private key");
  const ephemeralPoint = decompressPoint(params.ephemeralPubKey);

  const sharedPoint = pointMul(viewScalar, ephemeralPoint);
  const sharedHash = keccak_256(compressPoint(sharedPoint));
  const tweak = mod(BigInt(`0x${bytesToHex(sharedHash)}`), N);
  if (tweak === 0n) {
    throw new Error("Degenerate shared tweak encountered during key recovery.");
  }

  const stealthScalar = mod(spendScalar + tweak, N);
  if (stealthScalar === 0n) {
    throw new Error("Derived stealth scalar is zero.");
  }

  const stealthPoint = pointMul(stealthScalar);
  const stealthAddress = evmAddressFromPoint(stealthPoint);

  if (
    params.expectedStealthAddress &&
    stealthAddress.toLowerCase() !==
      params.expectedStealthAddress.trim().toLowerCase()
  ) {
    throw new Error(
      "Spend and view private keys do not match the announced Base Sepolia stealth address."
    );
  }

  return {
    stealthPrivateKey: `0x${stealthScalar.toString(16).padStart(64, "0")}`,
    stealthAddress,
  };
}
