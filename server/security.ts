import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const TOKEN_SECRET =
  process.env.SUBSCRIPTION_JWT_SECRET ||
  process.env.SESSION_SECRET ||
  'nse-smart-scanner-profitbull-hmac-key-2026';

const ENCRYPTION_KEY = crypto
  .createHash('sha256')
  .update(process.env.DATA_ENCRYPTION_KEY || TOKEN_SECRET)
  .digest(); // 32 bytes for AES-256-GCM

export interface AuthTokenPayload {
  uid: string;
  email: string;
  role: 'ADMIN' | 'SUBSCRIBER';
  sessionId: string;
  deviceId?: string;
  noExpiry?: boolean;
  exp: number;
}

export function hashAuthToken(token: string): string {
  return crypto
    .createHash('sha256')
    .update(`token:${token.trim()}`)
    .digest('hex');
}

export function signAuthToken(
  payload: Omit<AuthTokenPayload, 'exp'>,
  ttlSeconds = 60 * 60 * 24 * 7
): string {
  const isPersistentAdmin = payload.role === 'ADMIN' || payload.noExpiry === true;
  const effectiveTtl = isPersistentAdmin ? 60 * 60 * 24 * 3650 : ttlSeconds;
  const fullPayload: AuthTokenPayload = {
    ...payload,
    noExpiry: isPersistentAdmin ? true : undefined,
    exp: Math.floor(Date.now() / 1000) + effectiveTtl,
  };
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const bodyB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${headerB64}.${bodyB64}`)
    .digest('base64url');
  return `${headerB64}.${bodyB64}.${sig}`;
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, bodyB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', TOKEN_SECRET)
      .update(`${headerB64}.${bodyB64}`)
      .digest('base64url');

    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as AuthTokenPayload;
    // Admin sessions remain valid until explicit manual logout; subscribers enforce strict exp
    if (decoded.role === 'ADMIN' && decoded.noExpiry) {
      return decoded;
    }
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function hashOtp(email: string, otp: string): string {
  return crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`otp:${email.trim().toLowerCase()}:${otp.trim()}`)
    .digest('hex');
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 999999));
}

const SUBSCRIBER_SCRYPT_N = 16384;
const SUBSCRIBER_SCRYPT_R = 8;
const SUBSCRIBER_SCRYPT_P = 1;
const SUBSCRIBER_SCRYPT_KEYLEN = 64;

export function hashSubscriberPassword(password: string): string {
  const clean = String(password || '');
  if (clean.length < 1) {
    throw new Error('Password cannot be empty.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(clean, salt, SUBSCRIBER_SCRYPT_KEYLEN, {
      N: SUBSCRIBER_SCRYPT_N,
      r: SUBSCRIBER_SCRYPT_R,
      p: SUBSCRIBER_SCRYPT_P,
    })
    .toString('hex');
  return `scrypt$${SUBSCRIBER_SCRYPT_N}$${SUBSCRIBER_SCRYPT_R}$${SUBSCRIBER_SCRYPT_P}$${salt}$${derived}`;
}

export function verifySubscriberPassword(
  password: string,
  storedHash: string | null | undefined
): boolean {
  if (typeof password !== 'string' || password.length === 0) return false;
  if (typeof storedHash !== 'string' || !storedHash.trim()) return false;
  const parts = storedHash.trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 131072 ||
    !salt ||
    !expectedHex ||
    expectedHex.length % 2 !== 0
  ) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, expectedBuf.length, { N, r, p });
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function encryptSensitivePayload(data: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const json = typeof data === 'string' ? data : JSON.stringify(data);
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptSensitivePayload(cipherText: string): string {
  const [ivB64, tagB64, encB64] = cipherText.split('.');
  if (!ivB64 || !tagB64 || !encB64) {
    throw new Error('Malformed encrypted payload');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    ENCRYPTION_KEY,
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secretOverride?: string
): boolean {
  const secret = secretOverride || process.env.RAZORPAY_KEY_SECRET || '';
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function computeCheckoutProofSignature(orderId: string, email: string, amountInr: number): string {
  return crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`checkout-proof:${orderId}:${email.toLowerCase()}:${amountInr}`)
    .digest('hex');
}

export function verifyCheckoutProofSignature(
  orderId: string,
  email: string,
  amountInr: number,
  signature: string
): boolean {
  const expected = computeCheckoutProofSignature(orderId, email, amountInr);
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Sliding-window API rate limiter
interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();
const MAX_RATE_BUCKETS = 10_000;

const rateBucketPruner = setInterval(() => {
  const cutoff = Date.now() - 5 * 60_000;
  for (const [key, bucket] of rateBuckets.entries()) {
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length === 0) {
      rateBuckets.delete(key);
    }
  }
}, 5 * 60_000);
rateBucketPruner.unref?.();

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    let bucket = rateBuckets.get(key);
    if (!bucket) {
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
      bucket = { timestamps: [] };
      rateBuckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length >= options.maxRequests) {
      return res.status(429).json({
        success: false,
        error: 'Too many requests. Please wait a moment and try again.',
      });
    }

    bucket.timestamps.push(now);
    next();
  };
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const alt = req.headers['x-auth-token'];
  if (typeof alt === 'string' && alt.trim()) {
    return alt.trim();
  }
  return null;
}

export function extractEventStreamToken(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const queryToken = req.query?.token;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  return null;
}
