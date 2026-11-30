const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function toBase64Url(str: string): string {
  const bytes = encoder.encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return toHex(digest);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  if (!secret || !secret.trim()) {
    throw new Error('HMAC secret must not be empty');
  }
  const keyData = encoder.encode(secret);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
  return toHex(sig);
}

/**
 * Constant-time string comparison via SHA-256 digest XOR (never leaks string length or prefix).
 */
export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const ba = new Uint8Array(da);
  const bb = new Uint8Array(db);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null | undefined,
  timestampHeader?: string | null,
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const cleanedSig = signatureHeader.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanedSig)) return false;

  // 1. Check SePay timestamped signature if timestamp header is supplied
  if (timestampHeader) {
    const tsNum = Number(timestampHeader);
    if (Number.isFinite(tsNum) && Math.abs(Date.now() / 1000 - tsNum) <= 600) {
      const expectedSepay = await hmacSha256Hex(secret, `${timestampHeader}.${rawBody}`);
      if (await timingSafeEqualStr(cleanedSig, expectedSepay)) {
        return true;
      }
    }
  }

  // 2. Check standard raw-body HMAC signature
  const expectedRaw = await hmacSha256Hex(secret, rawBody);
  return timingSafeEqualStr(cleanedSig, expectedRaw);
}

export async function signAdminSession(secret: string, ttlSeconds = 7 * 24 * 3600): Promise<string> {
  if (!secret || !secret.trim()) {
    throw new Error('Session secret must not be empty');
  }
  const now = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    sub: 'owner',
    iat: now,
    exp: now + ttlSeconds,
  });
  const encodedPayload = toBase64Url(payload);
  const sig = await hmacSha256Hex(`session:${secret}`, encodedPayload);
  return `${encodedPayload}.${sig}`;
}

export async function verifyAdminSession(
  token: string | null | undefined,
  secret: string | undefined,
): Promise<boolean> {
  if (!token || !secret || !secret.trim()) return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;
  const encodedPayload = token.slice(0, dotIdx);
  const suppliedSig = token.slice(dotIdx + 1);
  if (!/^[0-9a-f]{64}$/.test(suppliedSig)) return false;

  const expectedSig = await hmacSha256Hex(`session:${secret}`, encodedPayload);
  if (!(await timingSafeEqualStr(suppliedSig, expectedSig))) {
    return false;
  }

  try {
    const parsed = JSON.parse(fromBase64Url(encodedPayload)) as { sub?: string; exp?: number };
    const now = Math.floor(Date.now() / 1000);
    return parsed.sub === 'owner' && typeof parsed.exp === 'number' && parsed.exp > now;
  } catch {
    return false;
  }
}

export function generateRandomSecret(prefix = '', byteCount = 16): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return `${prefix}${toHex(bytes)}`;
}
