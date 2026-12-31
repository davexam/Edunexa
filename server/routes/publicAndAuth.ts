import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, hashPassword, newId, verifyPassword } from '../db.ts';
import {
  asyncHandler,
  buildOtpAuthUri,
  createSession,
  extractBearer,
  generateBase32Secret,
  getUserByToken,
  rateLimit,
  recordAudit,
  requireAuth,
  validatePasswordPolicy,
  verifyMfaCode,
} from '../auth.ts';

export const publicAndAuthRouter = Router();

// ===== PUBLIC ROUTES =====
publicAndAuthRouter.get('/public/plans', asyncHandler(async (_req, res) => {
  const plans = (await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC`).all()) as Array<Record<string, unknown>>;
  res.json({
    plans: plans.map((p) => {
      let featureConfig: Record<string, boolean> = {};
      let includedFeatures: string[] = [];
      try { featureConfig = JSON.parse(String(p.feature_configuration || '{}')); } catch { featureConfig = {}; }
      try { includedFeatures = JSON.parse(String(p.included_features || '[]')); } catch { includedFeatures = []; }
      return {
        ...p,
        term_price: Number(p.term_price || Number(p.monthly_price || 0) * 3),
        billing_model: String(p.billing_model || 'per_student'),
        feature_configuration: featureConfig,
        included_features: includedFeatures,
      };
    }),
  });
}));

publicAndAuthRouter.get('/public/stats', asyncHandler(async (_req, res) => {
  const stats = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM schools WHERE status IN ('active','trial')) as schools_count,
      (SELECT COUNT(*) FROM courses WHERE status = 'active') as courses_count,
      (SELECT COUNT(*) FROM live_classes) as live_classes_count,
      (SELECT COUNT(*) FROM assessments WHERE status != 'archived') as assessments_count
  `).get();
  res.json({ stats });
}));

publicAndAuthRouter.post('/public/contact', rateLimit('contact', 10, 60_000), asyncHandler(async (req, res) => {
  // Honeypot spam protection
  if (req.body && req.body.website) {
    res.json({ ok: true, message: 'Thank you for contacting EduNexa.' });
    return;
  }
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(150),
    institutionName: z.string().trim().max(150).optional().default(''),
    category: z.string().trim().min(2).max(60).optional().default('General'),
    message: z.string().trim().min(10).max(2000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required fields with valid information.' });
    return;
  }
  const id = newId('enq');
  await db.prepare(`
    INSERT INTO contact_enquiries (id, full_name, email, institution_name, category, message)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, parsed.data.fullName, parsed.data.email, parsed.data.institutionName, parsed.data.category, parsed.data.message);
  res.status(201).json({ ok: true, id, message: 'Your enquiry has been submitted. Our team will respond shortly.' });
}));

publicAndAuthRouter.post('/public/newsletter', rateLimit('newsletter', 10, 60_000), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid email address.' });
    return;
  }
  await db.prepare(`INSERT OR IGNORE INTO newsletter_subscribers (id, email) VALUES (?, ?)`).run(newId('nws'), parsed.data.email.toLowerCase());
  res.json({ ok: true, message: 'Subscribed to EduNexa updates.' });
}));

publicAndAuthRouter.post('/public/register-school', rateLimit('reg_school', 5, 60_000), asyncHandler(async (req, res) => {
  const schema = z.object({
    schoolName: z.string().trim().min(3).max(160),
    institutionType: z.string().trim().min(2).max(80),
    schoolEmail: z.string().trim().email(),
    phone: z.string().trim().min(6).max(40),
    address: z.string().trim().min(4).max(250),
    state: z.string().trim().min(2).max(80).optional().default('Lagos'),
    country: z.string().trim().min(2).max(80).optional().default('Nigeria'),
    timezone: z.string().trim().min(2).max(80).optional().default('Africa/Lagos'),
    adminName: z.string().trim().min(2).max(120),
    adminEmail: z.string().trim().email(),
    adminPassword: z.string().min(10).max(128),
    planId: z.string().trim().default('plan_basic'),
    billingCycle: z.enum(['monthly', 'quarterly']).default('monthly'),
    studentCount: z.coerce.number().int().min(1).max(50000).default(100),
    promoCode: z.string().trim().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please check your institution details and ensure the administrator password meets the strength requirements.' });
    return;
  }
  const d = parsed.data;
  const pwCheck = validatePasswordPolicy(d.adminPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dupSchool = await db.prepare('SELECT id FROM schools WHERE LOWER(email) = LOWER(?)').get(d.schoolEmail);
  if (dupSchool) {
    res.status(409).json({ error: 'An institution with this email is already registered.' });
    return;
  }
  const dupUser = await db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(d.adminEmail);
  if (dupUser) {
    res.status(409).json({ error: 'An account with this administrator email already exists.' });
    return;
  }

  const plan = (await db.prepare('SELECT * FROM subscription_plans WHERE id = ? AND status = ?').get(d.planId, 'active')) as
    | { id: string; name: string; ai_quota_limit: number; monthly_price: number; term_price: number; trial_duration_days: number }
    | undefined;
  const chosenPlan =
    plan ||
    ((await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC LIMIT 1`).get()) as {
      id: string;
      name: string;
      ai_quota_limit: number;
      monthly_price: number;
      term_price: number;
      trial_duration_days: number;
    });

  // Always compute subscription total server-side from authoritative per-student plan rates × student count
  const unitPrice =
    d.billingCycle === 'quarterly'
      ? Number(chosenPlan.term_price || chosenPlan.monthly_price * 3)
      : Number(chosenPlan.monthly_price);
  const subtotal = unitPrice * d.studentCount;

  let discount = 0;
  if (d.promoCode) {
    const promo = (await db.prepare(`
      SELECT * FROM promotions WHERE UPPER(code) = UPPER(?) AND status = 'active'
      AND date(start_date) <= date('now') AND date(expiry_date) >= date('now')
      AND usage_count < usage_limit
    `).get(d.promoCode)) as { id: string; discount_type: string; discount_value: number; applicable_plan_id: string | null } | undefined;
    if (promo && (!promo.applicable_plan_id || promo.applicable_plan_id === chosenPlan.id)) {
      discount = promo.discount_type === 'percentage' ? (subtotal * promo.discount_value) / 100 : promo.discount_value;
      await db.prepare('UPDATE promotions SET usage_count = usage_count + 1 WHERE id = ?').run(promo.id);
    }
  }
  const totalAmount = Math.max(0, Math.round(subtotal - discount));

  const schoolId = newId('sch');
  const adminId = newId('usr');
  const subId = newId('sub');
  const nowDate = new Date();
  const durationDays = d.billingCycle === 'quarterly' ? 90 : 30;
  const expiry = new Date(nowDate.getTime() + durationDays * 86400_000).toISOString().slice(0, 10);

  await db.prepare(`
    INSERT INTO schools (id, school_name, institution_type, email, phone, address, state, country, timezone, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification')
  `).run(schoolId, d.schoolName, d.institutionType, d.schoolEmail.toLowerCase(), d.phone, d.address, d.state, d.country, d.timezone);

  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, designation, account_status)
    VALUES (?, ?, ?, ?, ?, ?, 'school_admin', ?, 'School Administrator', 'active')
  `).run(adminId, schoolId, d.adminName, d.adminEmail.toLowerCase(), hashPassword(d.adminPassword), d.phone, `ADM-${crypto.randomInt(1000, 9999)}`);

  await db.prepare(`
    INSERT INTO subscriptions (id, school_id, plan_id, billing_cycle, student_count, start_date, expiry_date, renewal_date, payment_status, subscription_status, price_locked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?)
  `).run(subId, schoolId, chosenPlan.id, d.billingCycle, d.studentCount, nowDate.toISOString().slice(0, 10), expiry, expiry, totalAmount);

  await db.prepare(`
    INSERT INTO ai_usage_limits (id, school_id, subscription_plan_id, usage_limit, usage_consumed, reset_date)
    VALUES (?, ?, ?, ?, 0, ?)
  `).run(newId('ail'), schoolId, chosenPlan.id, chosenPlan.ai_quota_limit, expiry);

  await db.prepare(`
    INSERT INTO academic_sessions (id, school_id, name, start_date, end_date, is_active, status)
    VALUES (?, ?, '2026/2027', '2026-09-01', '2027-07-31', 1, 'active')
  `).run(newId('ses'), schoolId);

  await db.prepare(`
    INSERT INTO grading_policies (id, school_id, name, grading_scale, assessment_weightings, pass_mark, is_active)
    VALUES (?, ?, 'Default Policy', ?, ?, 50, 1)
  `).run(
    newId('gp'),
    schoolId,
    JSON.stringify([
      { grade: 'A', min: 75, max: 100, remark: 'Excellent' },
      { grade: 'B', min: 65, max: 74, remark: 'Very Good' },
      { grade: 'C', min: 55, max: 64, remark: 'Credit' },
      { grade: 'D', min: 50, max: 54, remark: 'Pass' },
      { grade: 'F', min: 0, max: 49, remark: 'Needs Support' },
    ]),
    JSON.stringify({ assignment: 10, test: 20, midterm: 20, final_exam: 50 })
  );

  await recordAudit(null, 'school.registered', 'school', schoolId, '', d.schoolName, `${chosenPlan.name} (${d.billingCycle}, ${d.studentCount} students, teachers included)`, schoolId);

  res.status(201).json({
    ok: true,
    schoolId,
    status: 'pending_verification',
    billingSummary: {
      planName: chosenPlan.name,
      billingCycle: d.billingCycle,
      studentCount: d.studentCount,
      unitPrice,
      discount: Math.round(discount),
      totalAmount,
    },
    message: `Institution registered on the ${chosenPlan.name} plan (${d.studentCount} students, ${d.billingCycle === 'quarterly' ? 'per term' : 'monthly'} — teachers included free). Total due: ₦${totalAmount.toLocaleString('en-NG')}. Verification and payment confirmation are required to activate full access.`,
  });
}));

// ===== AUTH ROUTES =====
function buildSafeUser(user: Record<string, unknown>) {
  return {
    id: String(user.id),
    school_id: user.school_id ? String(user.school_id) : null,
    full_name: String(user.full_name),
    email: String(user.email),
    phone: String(user.phone || ''),
    avatar_url: String(user.avatar_url || ''),
    role: String(user.role),
    identifier_code: user.identifier_code ? String(user.identifier_code) : null,
    department_name: user.department_name ? String(user.department_name) : null,
    class_id: user.class_id ? String(user.class_id) : null,
    designation: user.designation ? String(user.designation) : null,
    school_name: user.school_name ? String(user.school_name) : null,
    timezone: String(user.timezone || 'Africa/Lagos'),
    two_factor_enabled: Number(user.two_factor_enabled || 0),
  };
}

async function handleCredentialVerification(
  req: { ip?: string; headers: Record<string, unknown> },
  email: string,
  password: string,
  portalScope: 'standard' | 'global_admin'
): Promise<{ status: number; body: Record<string, unknown> }> {
  const user = (await db.prepare(`
    SELECT u.*, sc.school_name, COALESCE(sc.timezone, 'Africa/Lagos') as timezone
    FROM users u
    LEFT JOIN schools sc ON sc.id = u.school_id
    WHERE LOWER(u.email) = LOWER(?)
  `).get(email)) as Record<string, unknown> | undefined;

  if (!user) {
    return { status: 401, body: { error: 'Incorrect email or password.' } };
  }

  // Strictly separate Global Admin from the standard institutional login flow
  if (portalScope === 'standard' && user.role === 'global_admin') {
    return {
      status: 403,
      body: { error: 'Platform administrator accounts must sign in through the dedicated administrator portal.' },
    };
  }
  if (portalScope === 'global_admin' && user.role !== 'global_admin') {
    return {
      status: 403,
      body: { error: 'This portal is restricted to platform administrators. Please use the standard EduNexa sign-in page.' },
    };
  }

  if (user.account_status !== 'active') {
    return {
      status: 403,
      body: { error: `This account is currently ${user.account_status}. Please contact your school administrator or support@edunexa.dev.` },
    };
  }

  if (user.locked_until && new Date(String(user.locked_until)).getTime() > Date.now()) {
    const lockedUntil = String(user.locked_until);
    const remainingSec = Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 1000));
    return {
      status: 423,
      body: {
        error: String(user.lock_reason || 'Account temporarily locked after repeated failed sign-in attempts. Please wait 15 minutes or contact support@edunexa.dev.'),
        lockedUntil,
        retryAfterSeconds: remainingSec,
      },
    };
  }

  const ok = verifyPassword(password, String(user.password_hash));
  if (!ok) {
    const nextAttempts = Number(user.failed_login_attempts || 0) + 1;
    if (nextAttempts >= 5) {
      const lockUntil = new Date(Date.now() + 15 * 60_000).toISOString();
      const reason = 'Account temporarily locked after 5 failed sign-in attempts. Try again in 15 minutes or contact support@edunexa.dev.';
      await db.prepare('UPDATE users SET failed_login_attempts = ?, locked_until = ?, lock_reason = ? WHERE id = ?').run(nextAttempts, lockUntil, reason, String(user.id));
      return { status: 423, body: { error: reason, lockedUntil: lockUntil, retryAfterSeconds: 900, attemptsRemaining: 0 } };
    }
    const attemptsRemaining = Math.max(0, 5 - nextAttempts);
    await db.prepare('UPDATE users SET failed_login_attempts = ? WHERE id = ?').run(nextAttempts, String(user.id));
    return {
      status: 401,
      body: {
        error: `Incorrect email or password. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining before temporary lockout.`,
        attemptsRemaining,
      },
    };
  }

  await db.prepare(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL, lock_reason = NULL, last_login = datetime('now') WHERE id = ?`).run(String(user.id));

  const requires2fa = Number(user.two_factor_enabled) === 1;
  const session = await createSession(String(user.id), !requires2fa, String(req.ip || ''), String(req.headers['user-agent'] || ''));
  const safeUser = buildSafeUser(user);

  if (requires2fa) {
    return {
      status: 200,
      body: {
        requires2fa: true,
        pendingToken: session.token,
        message: 'Enter the 6-digit verification code from your authenticator app to continue.',
      },
    };
  }

  await recordAudit(
    safeUser as never,
    portalScope === 'global_admin' ? 'auth.global_admin_login' : 'auth.login',
    'user',
    safeUser.id,
    '',
    'Signed in',
    'Password verified',
    safeUser.school_id
  );
  return {
    status: 200,
    body: {
      token: session.token,
      expiresAt: session.expiresAt,
      user: safeUser,
    },
  };
}

publicAndAuthRouter.post('/auth/login', rateLimit('login', 20, 60_000), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid email address and password.' });
    return;
  }
  const result = await handleCredentialVerification(req, parsed.data.email, parsed.data.password, 'standard');
  res.status(result.status).json(result.body);
}));

publicAndAuthRouter.post('/auth/global-admin/login', rateLimit('global_login', 10, 60_000), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid administrator email and password.' });
    return;
  }
  const result = await handleCredentialVerification(req, parsed.data.email, parsed.data.password, 'global_admin');
  res.status(result.status).json(result.body);
}));

// First-run Global Admin claim status & bootstrap (only usable when zero active global_admin accounts exist)
publicAndAuthRouter.get('/auth/global-admin/bootstrap-status', asyncHandler(async (_req, res) => {
  const row = (await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'global_admin'`).get()) as { c: number } | undefined;
  res.json({ needsBootstrap: (row?.c ?? 0) === 0 });
}));

publicAndAuthRouter.post('/auth/global-admin/bootstrap', rateLimit('global_bootstrap', 5, 60_000), asyncHandler(async (req, res) => {
  const existing = (await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'global_admin'`).get()) as { c: number } | undefined;
  if ((existing?.c ?? 0) > 0) {
    res.status(403).json({ error: 'Platform administrator is already configured. Please sign in normally.' });
    return;
  }
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    password: z.string().min(10).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all fields with a strong password.' });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.password);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dup = await db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(parsed.data.email);
  if (dup) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const id = newId('usr');
  const mfaSecret = generateBase32Secret();
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, admin_role_id, identifier_code, department_name, designation, account_status, two_factor_enabled, two_factor_secret, mfa_type)
    VALUES (?, NULL, ?, ?, ?, '', 'global_admin', 'ar_super', 'ENX-GA-001', 'Platform Operations', 'Super Administrator', 'active', 1, ?, 'totp')
  `).run(id, parsed.data.fullName, parsed.data.email.toLowerCase(), hashPassword(parsed.data.password), mfaSecret);

  const otpauthUri = buildOtpAuthUri(parsed.data.email.toLowerCase(), mfaSecret);
  await recordAudit(null, 'auth.global_admin_bootstrapped', 'user', id, '', parsed.data.email.toLowerCase(), 'First-run administrator setup', null);
  res.status(201).json({
    ok: true,
    mfaSecret,
    otpauthUri,
    message: 'Platform administrator account created. Save the authenticator secret in your TOTP app before signing in.',
  });
}));

publicAndAuthRouter.post('/auth/verify-2fa', rateLimit('login_2fa', 10, 60_000), asyncHandler(async (req, res) => {
  const schema = z.object({
    pendingToken: z.string().min(10),
    code: z.string().trim().regex(/^\d{6}$/),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid 6-digit verification code.' });
    return;
  }
  const found = await getUserByToken(parsed.data.pendingToken);
  if (!found) {
    res.status(401).json({ error: 'Verification session expired. Please sign in again.' });
    return;
  }
  const row = (await db.prepare('SELECT two_factor_secret FROM users WHERE id = ?').get(found.user.id)) as { two_factor_secret: string } | undefined;
  const expected = row?.two_factor_secret || '';
  if (!verifyMfaCode(expected, parsed.data.code)) {
    await recordAudit(found.user, 'auth.mfa_failed', 'user', found.user.id, '', 'Invalid code', 'MFA verification failed', found.user.school_id);
    res.status(401).json({ error: 'Invalid two-factor authentication code. Check your authenticator app and try again.' });
    return;
  }
  await db.prepare('UPDATE sessions SET two_factor_verified = 1 WHERE id = ?').run(found.sessionId);
  await recordAudit(found.user, 'auth.mfa_verified', 'user', found.user.id, '', 'Verified', 'MFA code verified', found.user.school_id);
  res.json({
    token: parsed.data.pendingToken,
    user: found.user,
  });
}));

// MFA enrollment & rotation endpoints (authenticated user manages only their own account)
publicAndAuthRouter.get('/auth/mfa/status', requireAuth, asyncHandler(async (req, res) => {
  const row = (await db.prepare('SELECT two_factor_enabled, two_factor_secret, mfa_type FROM users WHERE id = ?').get(req.user!.id)) as
    | { two_factor_enabled: number; two_factor_secret: string; mfa_type: string }
    | undefined;
  const isLegacyStatic = Boolean(row?.two_factor_secret && /^\d{6}$/.test(row.two_factor_secret));
  res.json({
    enabled: Number(row?.two_factor_enabled || 0) === 1,
    mfaType: isLegacyStatic ? 'legacy_code' : 'totp',
    needsUpgrade: isLegacyStatic,
  });
}));

publicAndAuthRouter.post('/auth/mfa/setup', requireAuth, rateLimit('mfa_setup', 10, 60_000), asyncHandler(async (req, res) => {
  const secret = generateBase32Secret();
  const otpauthUri = buildOtpAuthUri(req.user!.email, secret);
  res.json({ secret, otpauthUri, message: 'Add this secret to your authenticator app and submit a 6-digit code to activate.' });
}));

publicAndAuthRouter.post('/auth/mfa/confirm', requireAuth, rateLimit('mfa_confirm', 10, 60_000), asyncHandler(async (req, res) => {
  const schema = z.object({
    secret: z.string().trim().min(16).max(64),
    code: z.string().trim().regex(/^\d{6}$/),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide the setup secret and a 6-digit verification code from your authenticator app.' });
    return;
  }
  if (!verifyMfaCode(parsed.data.secret, parsed.data.code)) {
    res.status(400).json({ error: 'That 6-digit code does not match the new authenticator secret. Please try again.' });
    return;
  }
  await db.prepare(`UPDATE users SET two_factor_enabled = 1, two_factor_secret = ?, mfa_type = 'totp' WHERE id = ?`).run(
    parsed.data.secret.toUpperCase(),
    req.user!.id
  );
  await recordAudit(req.user!, 'auth.mfa_updated', 'user', req.user!.id, '', 'TOTP active', 'Authenticator MFA enrolled/rotated', req.user!.school_id);
  res.json({ ok: true, message: 'Authenticator-based two-factor verification is now active.' });
}));

publicAndAuthRouter.post('/auth/register', rateLimit('register', 10, 60_000), asyncHandler(async (req, res) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    password: z.string().min(10).max(128),
    phone: z.string().trim().max(40).optional().default(''),
    role: z.enum(['student', 'teacher', 'parent']),
    schoolId: z.string().trim().optional().default('sch_apex'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all fields. Password must be at least 10 characters with uppercase, lowercase, number, and symbol.' });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.password);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dup = await db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(parsed.data.email);
  if (dup) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const school = (await db.prepare('SELECT id, school_name FROM schools WHERE id = ?').get(parsed.data.schoolId)) as { id: string; school_name: string } | undefined;
  if (!school) {
    res.status(400).json({ error: 'Selected institution was not found.' });
    return;
  }
  const id = newId('usr');
  const codePrefix = parsed.data.role === 'student' ? 'STD' : parsed.data.role === 'teacher' ? 'STF' : 'PAR';
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, account_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, school.id, parsed.data.fullName, parsed.data.email.toLowerCase(), hashPassword(parsed.data.password), parsed.data.phone, parsed.data.role, `${codePrefix}-2026-${crypto.randomInt(100, 999)}`);

  if (parsed.data.role === 'student') {
    const courses = (await db.prepare(`SELECT id FROM courses WHERE school_id = ? AND status = 'active' LIMIT 3`).all(school.id)) as Array<{ id: string }>;
    for (const c of courses) {
      await db.prepare(`INSERT OR IGNORE INTO course_enrollments (id, school_id, course_id, student_id, progress_percent) VALUES (?, ?, ?, ?, 0)`).run(newId('enr'), school.id, c.id, id);
    }
  }

  const session = await createSession(id, true, String(req.ip || ''), String(req.headers['user-agent'] || ''));
  const userObj = (await db.prepare(`SELECT id, school_id, full_name, email, phone, role, identifier_code, account_status FROM users WHERE id = ?`).get(id)) as Record<string, unknown>;
  await recordAudit(
    { ...userObj, school_id: school.id, full_name: String(userObj.full_name) } as never,
    'auth.registered',
    'user',
    id,
    '',
    parsed.data.role,
    'Self-service registration',
    school.id
  );
  res.status(201).json({
    token: session.token,
    user: { ...userObj, school_name: school.school_name, timezone: 'Africa/Lagos' },
  });
}));

publicAndAuthRouter.post('/auth/forgot-password', rateLimit('forgot', 10, 60_000), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  const user = (await db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(parsed.data.email)) as { id: string } | undefined;
  if (user) {
    const token = crypto.randomBytes(20).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await db.prepare('INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)').run(newId('pwr'), user.id, tokenHash, expires);
  }
  res.json({ ok: true, message: 'If an account matches that email, password reset instructions have been sent.' });
}));

publicAndAuthRouter.post('/auth/logout', asyncHandler(async (req, res) => {
  const raw = extractBearer(req);
  if (raw) {
    const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
    await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE token_hash = ?`).run(tokenHash);
  }
  res.json({ ok: true });
}));

publicAndAuthRouter.get('/auth/me', requireAuth, asyncHandler(async (req, res) => {
  const school = req.user!.school_id
    ? await db.prepare(`
        SELECT s.*, sub.expiry_date, sub.subscription_status, p.name as plan_name, p.student_limit, p.teacher_limit, p.storage_limit, p.ai_quota_limit
        FROM schools s
        LEFT JOIN subscriptions sub ON sub.school_id = s.id
        LEFT JOIN subscription_plans p ON p.id = sub.plan_id
        WHERE s.id = ?
        ORDER BY sub.created_at DESC LIMIT 1
      `).get(req.user!.school_id)
    : null;
  const activeSession = req.user!.school_id
    ? await db.prepare(`SELECT name FROM academic_sessions WHERE school_id = ? AND is_active = 1 LIMIT 1`).get(req.user!.school_id)
    : null;
  res.json({ user: req.user, school, activeSession });
}));

publicAndAuthRouter.put('/auth/profile', requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(40).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide valid profile details.' });
    return;
  }
  await db.prepare('UPDATE users SET full_name = ?, phone = ? WHERE id = ?').run(parsed.data.fullName, parsed.data.phone, req.user!.id);
  res.json({ ok: true, message: 'Profile updated successfully.' });
}));

publicAndAuthRouter.put('/auth/change-password', requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(10).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'New password must be at least 10 characters and include uppercase, lowercase, number, and symbol.' });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.newPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const row = (await db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id)) as { password_hash: string };
  if (!verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(parsed.data.newPassword), req.user!.id);
  // Revoke all other active sessions on password change
  await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND id != ? AND revoked_at IS NULL`).run(req.user!.id, req.sessionId || '');
  await recordAudit(req.user!, 'auth.password_changed', 'user', req.user!.id, '', 'Password updated', 'Other sessions revoked', req.user!.school_id);
  res.json({ ok: true, message: 'Password updated successfully. Other active sessions have been signed out.' });
}));

publicAndAuthRouter.get('/public/schools-list', asyncHandler(async (_req, res) => {
  const schools = await db.prepare(`SELECT id, school_name, institution_type FROM schools WHERE status IN ('active','trial') ORDER BY school_name ASC`).all();
  res.json({ schools });
}));
