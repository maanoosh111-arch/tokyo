import crypto from 'node:crypto';
import { getSettings, updateSettings } from './db.js';

const SESSION_COOKIE_NAME = 'tokyo_chef_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const EPHEMERAL_SECRET = crypto.randomBytes(32);

function getSigningKey() {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return EPHEMERAL_SECRET;
}

function timingSafeStringMatch(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(String(pin), salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function getAuthConfigStatus() {
  const envPin = (process.env.CHEF_PIN || '').trim();
  const settings = getSettings();
  if (envPin.length > 0) {
    return { configured: true, needsSetup: false, mode: 'env' };
  }
  if (settings.adminPinHash) {
    return { configured: true, needsSetup: false, mode: 'claimed' };
  }
  return { configured: false, needsSetup: true, mode: 'setup' };
}

export async function setupInitialPin(pin) {
  const status = getAuthConfigStatus();
  if (!status.needsSetup) {
    return { ok: false, error: 'PIN is already configured.' };
  }
  const clean = String(pin || '').trim();
  if (clean.length < 4 || clean.length > 64) {
    return { ok: false, error: 'يجب أن يتكون رمز الدخول من 4 إلى 64 حرفاً أو رقماً.' };
  }
  const adminPinHash = hashPin(clean);
  await updateSettings({ adminPinHash });
  return { ok: true };
}

export function verifyChefPin(pin) {
  const clean = String(pin || '').trim();
  if (!clean) return false;

  const envPin = (process.env.CHEF_PIN || '').trim();
  if (envPin.length > 0) {
    return timingSafeStringMatch(clean, envPin);
  }

  const settings = getSettings();
  if (settings.adminPinHash) {
    return verifyPinHash(clean, settings.adminPinHash);
  }
  return false;
}

export function createSessionToken() {
  const payload = {
    role: 'chef',
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');

  if (!timingSafeStringMatch(sig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || payload.role !== 'chef') return false;
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return false;
    return true;
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export function extractRequestToken(req) {
  const authHeader = req.get('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookies = parseCookies(req.get('cookie'));
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], source: 'cookie' };
  }
  return { token: null, source: null };
}

export function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req, res) {
  const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function requireChefAuth(req, res, next) {
  const { token, source } = extractRequestToken(req);
  if (!verifySessionToken(token)) {
    return res.status(401).json({ error: 'غير مصرح. يرجى تسجيل الدخول أولاً.' });
  }

  // CSRF check when mutating via cookie without Bearer token
  if (source === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    const host = req.get('x-forwarded-host') || req.get('host');
    const customHeader = req.get('x-requested-with');
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host && !customHeader) {
          return res.status(403).json({ error: 'Origin mismatch.' });
        }
      } catch {
        return res.status(403).json({ error: 'Invalid origin.' });
      }
    } else if (!customHeader) {
      return res.status(403).json({ error: 'Missing CSRF header.' });
    }
  }

  return next();
}
