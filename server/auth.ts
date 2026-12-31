import crypto from 'node:crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { db, newId } from './db.ts';

export type UserRole = 'student' | 'teacher' | 'parent' | 'school_admin' | 'global_admin';

export interface AuthUser {
  id: string;
  school_id: string | null;
  full_name: string;
  email: string;
  phone: string;
  avatar_url: string;
  role: UserRole;
  admin_role_id: string | null;
  identifier_code: string | null;
  department_name: string | null;
  class_id: string | null;
  designation: string | null;
  account_status: string;
  two_factor_enabled: number;
  school_name?: string | null;
  timezone?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionId?: string;
    }
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export async function createSession(
  userId: string,
  twoFactorVerified: boolean,
  ip = '',
  ua = ''
): Promise<{ token: string; expiresAt: string; sessionId: string }> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const sessionId = newId('ses');
  const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();
  await db
    .prepare(`
      INSERT INTO sessions (id, token_hash, user_id, two_factor_verified, ip_address, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(sessionId, tokenHash, userId, twoFactorVerified ? 1 : 0, ip, ua.slice(0, 200), expiresAt);
  return { token, expiresAt, sessionId };
}

export async function getUserByToken(
  rawToken: string | undefined
): Promise<{ user: AuthUser; sessionId: string; twoFactorVerified: boolean } | null> {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const row = (await db
    .prepare(`
      SELECT s.id as session_id, s.two_factor_verified, s.expires_at, s.revoked_at,
             u.id, u.school_id, u.full_name, u.email, u.phone, u.avatar_url, u.role,
             u.admin_role_id, u.identifier_code, u.department_name, u.class_id, u.designation,
             u.account_status, u.two_factor_enabled,
             sc.school_name, COALESCE(sc.timezone, 'Africa/Lagos') as timezone
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN schools sc ON sc.id = u.school_id
      WHERE s.token_hash = ?
    `)
    .get(tokenHash)) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (row.revoked_at) return null;
  if (new Date(String(row.expires_at)).getTime() < Date.now()) return null;
  if (row.account_status !== 'active') return null;

  return {
    sessionId: String(row.session_id),
    twoFactorVerified: Number(row.two_factor_verified) === 1,
    user: {
      id: String(row.id),
      school_id: row.school_id ? String(row.school_id) : null,
      full_name: String(row.full_name),
      email: String(row.email),
      phone: String(row.phone || ''),
      avatar_url: String(row.avatar_url || ''),
      role: row.role as UserRole,
      admin_role_id: row.admin_role_id ? String(row.admin_role_id) : null,
      identifier_code: row.identifier_code ? String(row.identifier_code) : null,
      department_name: row.department_name ? String(row.department_name) : null,
      class_id: row.class_id ? String(row.class_id) : null,
      designation: row.designation ? String(row.designation) : null,
      account_status: String(row.account_status),
      two_factor_enabled: Number(row.two_factor_enabled || 0),
      school_name: row.school_name ? String(row.school_name) : null,
      timezone: String(row.timezone || 'Africa/Lagos'),
    },
  };
}

export function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice(7).trim();
  return undefined;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  getUserByToken(token)
    .then((found) => {
      if (!found || !found.twoFactorVerified) {
        res.status(401).json({ error: 'Authentication required. Please sign in.' });
        return;
      }
      req.user = found.user;
      req.sessionId = found.sessionId;
      next();
    })
    .catch(next);
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

export function resolveSchoolId(user: AuthUser, querySchoolId?: string): string | null {
  if (user.role === 'global_admin') {
    return querySchoolId || user.school_id || null;
  }
  return user.school_id;
}

export async function isFeatureEnabledForSchool(featureName: string, schoolId: string | null): Promise<boolean> {
  const flag = (await db
    .prepare('SELECT enabled, scope, plan_ids, school_ids FROM feature_flags WHERE feature_name = ?')
    .get(featureName)) as
    | { enabled: number; scope: string; plan_ids: string; school_ids: string }
    | undefined;
  if (!flag) return true;
  if (!flag.enabled) return false;
  if (flag.scope === 'all' || !schoolId) return true;

  if (flag.scope === 'selected_schools') {
    const ids = JSON.parse(flag.school_ids || '[]') as string[];
    return ids.includes(schoolId);
  }
  if (flag.scope === 'selected_plans') {
    const sub = (await db
      .prepare(`SELECT plan_id FROM subscriptions WHERE school_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(schoolId)) as { plan_id: string } | undefined;
    if (!sub) return false;
    const planIds = JSON.parse(flag.plan_ids || '[]') as string[];
    return planIds.includes(sub.plan_id);
  }
  return true;
}

export async function recordAudit(
  user: AuthUser | null,
  action: string,
  resourceType: string,
  resourceId: string | null,
  previousValue = '',
  newValue = '',
  reason = '',
  schoolId?: string | null
): Promise<void> {
  await db
    .prepare(`
      INSERT INTO audit_logs (id, school_id, administrator_id, administrator_name, action, resource_type, resource_id, previous_value, new_value, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      newId('aud'),
      schoolId !== undefined ? schoolId : user?.school_id ?? null,
      user?.id ?? null,
      user?.full_name ?? 'System',
      action,
      resourceType,
      resourceId,
      typeof previousValue === 'string' ? previousValue : JSON.stringify(previousValue),
      typeof newValue === 'string' ? newValue : JSON.stringify(newValue),
      reason
    );
}

// Password strength policy enforced across registration, onboarding, and password changes
export function validatePasswordPolicy(password: string): { valid: boolean; message: string; checks: Record<string, boolean> } {
  const checks = {
    minLength: password.length >= 10,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
  const valid = Object.values(checks).every(Boolean);
  return {
    valid,
    checks,
    message: valid
      ? 'Strong password.'
      : 'Password must be at least 10 characters and include an uppercase letter, lowercase letter, number, and symbol.',
  };
}

// RFC 6238 Base32 TOTP helpers (zero external dependencies)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateBase32Secret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeBase32(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpCode(base32Secret: string, counterOffset = 0): string {
  const key = decodeBase32(base32Secret);
  if (key.length === 0) return '';
  const counter = Math.floor(Date.now() / 30_000) + counterOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export function verifyMfaCode(storedSecret: string, submittedCode: string): boolean {
  const secret = (storedSecret || '').trim();
  const code = (submittedCode || '').trim();
  if (!secret || !/^\d{6}$/.test(code)) return false;

  // Support legacy 6-digit static secret for pre-existing rows until rotated to TOTP
  if (/^\d{6}$/.test(secret)) {
    return crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(code));
  }

  // Standard RFC 6238 TOTP with ±1 time-step (30s) drift tolerance
  for (const drift of [-1, 0, 1]) {
    const candidate = generateTotpCode(secret, drift);
    if (candidate.length === 6 && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(code))) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(email: string, base32Secret: string, issuer = 'EduNexa'): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(base32Secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// In-memory sliding-window rate limiter per IP + bucket with standard headers
const rateBuckets = new Map<string, number[]>();
export function rateLimit(bucket: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').split(',')[0].trim();
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    const remaining = Math.max(0, maxRequests - list.length);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (list.length >= maxRequests) {
      const oldest = list[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'} and try again.`,
        retryAfterSeconds,
      });
      return;
    }
    list.push(now);
    rateBuckets.set(key, list);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - list.length)));
    next();
  };
}
