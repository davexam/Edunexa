import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Lock, ShieldCheck, XCircle, Building2, BookOpen, Users, GraduationCap } from 'lucide-react';
import { BrandLogo } from './ui';
import { api, setAuthToken } from '../lib/api';
import { ThemeToggle } from '../lib/theme';
import type { UserProfile } from '../types';

const SANDBOX_PORTALS = [
  {
    label: 'Student Portal',
    icon: <GraduationCap className="h-4 w-4 text-blue-600" />,
    summary: 'Courses, syllabus lessons, recorded lectures, timed CBT exams, calendar sync, and receipts.',
  },
  {
    label: 'Teacher Portal',
    icon: <BookOpen className="h-4 w-4 text-blue-600" />,
    summary: 'Live classrooms, attendance registers, grading workflows, assignments, and timetable sync.',
  },
  {
    label: 'Parent Portal',
    icon: <Users className="h-4 w-4 text-blue-600" />,
    summary: 'Linked-child academic results, report cards, attendance history, and verified fee payments.',
  },
  {
    label: 'School Admin Portal',
    icon: <Building2 className="h-4 w-4 text-blue-600" />,
    summary: 'Tenant-isolated user directory, fee reconciliation, RBAC permissions, and institutional billing.',
  },
];

function evaluatePassword(pw: string) {
  return {
    minLength: pw.length >= 10,
    uppercase: /[A-Z]/.test(pw),
    lowercase: /[a-z]/.test(pw),
    number: /\d/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
  };
}

export function AuthPage({
  initialMode = 'login',
  portalMode = 'standard',
  onBackHome,
  onAuthenticated,
}: {
  initialMode?: 'login' | 'register';
  portalMode?: 'standard' | 'global_admin';
  onBackHome: () => void;
  onAuthenticated: (user: UserProfile, token: string) => void;
}) {
  const isGlobalPortal = portalMode === 'global_admin';
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | '2fa' | 'bootstrap'>(
    isGlobalPortal ? 'login' : initialMode
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'student' | 'teacher' | 'parent'>('student');
  const [schoolId, setSchoolId] = useState('');
  const [schools, setSchools] = useState<Array<{ id: string; school_name: string }>>([]);
  const [pendingToken, setPendingToken] = useState('');
  const [twoFaCode, setTwoFaCode] = useState('');
  const [showSandbox, setShowSandbox] = useState(false);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [lockCountdown, setLockCountdown] = useState(0);

  useEffect(() => {
    setMode(isGlobalPortal ? 'login' : initialMode);
    setError('');
    setInfo('');
  }, [initialMode, isGlobalPortal]);

  useEffect(() => {
    if (lockCountdown <= 0) return;
    const t = window.setInterval(() => setLockCountdown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [lockCountdown]);

  useEffect(() => {
    if (isGlobalPortal) {
      api<{ needsBootstrap: boolean }>('/auth/global-admin/bootstrap-status')
        .then((res) => setNeedsBootstrap(Boolean(res.needsBootstrap)))
        .catch(() => setNeedsBootstrap(false));
      return;
    }
    api<{ schools: Array<{ id: string; school_name: string }> }>('/public/schools-list')
      .then((res) => {
        const list = res.schools || [];
        setSchools(list);
        if (list.length > 0 && !schoolId) setSchoolId(list[0].id);
      })
      .catch(() => {});
  }, [isGlobalPortal, schoolId]);

  const pwChecks = evaluatePassword(password);
  const pwValid = Object.values(pwChecks).every(Boolean);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setLoading(true);
    try {
      const endpoint = isGlobalPortal ? '/auth/global-admin/login' : '/auth/login';
      const res = await api<{
        requires2fa?: boolean;
        pendingToken?: string;
        token?: string;
        user?: UserProfile;
        message?: string;
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      if (res.requires2fa && res.pendingToken) {
        setPendingToken(res.pendingToken);
        setInfo(res.message || 'Enter the 6-digit code from your authenticator app.');
        setMode('2fa');
        return;
      }
      if (res.token && res.user) {
        setAuthToken(res.token);
        onAuthenticated(res.user, res.token);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Incorrect email or password.';
      setError(message);
      const secMatch = message.match(/(\d+)\s+second/i);
      const minMatch = message.match(/(\d+)\s+minute/i);
      if (secMatch) setLockCountdown(Number(secMatch[1]));
      else if (minMatch) setLockCountdown(Number(minMatch[1]) * 60);
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api<{ token: string; user: UserProfile }>('/auth/verify-2fa', {
        method: 'POST',
        body: JSON.stringify({ pendingToken, code: twoFaCode }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!pwValid) {
      setError('Password must be at least 10 characters and include uppercase, lowercase, number, and symbol.');
      return;
    }
    setLoading(true);
    try {
      const res = await api<{ token: string; user: UserProfile }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, password, phone, role, schoolId }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrapGlobalAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!pwValid) {
      setError('Password must meet all strength requirements below.');
      return;
    }
    setLoading(true);
    try {
      const res = await api<{ mfaSecret: string; message: string }>('/auth/global-admin/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, password }),
      });
      setBootstrapSecret(res.mfaSecret);
      setNeedsBootstrap(false);
      setInfo(res.message);
      setMode('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete initial setup.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api<{ message: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setInfo(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not initiate reset.');
    } finally {
      setLoading(false);
    }
  };

  const renderPasswordPolicyChecklist = () => (
    <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
      {[
        ['minLength', '10+ characters'],
        ['uppercase', 'Uppercase letter'],
        ['lowercase', 'Lowercase letter'],
        ['number', 'Number (0-9)'],
        ['symbol', 'Special symbol'],
      ].map(([key, label]) => {
        const ok = pwChecks[key as keyof typeof pwChecks];
        return (
          <div key={key} className={`flex items-center gap-1 ${ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>
            {ok ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <XCircle className="h-3 w-3 shrink-0 opacity-60" />}
            <span>{label}</span>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden grid lg:grid-cols-12">
        {/* Left Branding Panel */}
        <div className={`lg:col-span-5 relative ${isGlobalPortal ? 'bg-slate-900' : 'bg-blue-700'} text-white p-8 flex flex-col justify-between min-h-[260px]`}>
          <img
            src="/src/assets/images/edunexa_login_campus_1797934100958.jpg"
            alt="Students collaborating on EduNexa"
            className="absolute inset-0 h-full w-full object-cover opacity-20"
            referrerPolicy="no-referrer"
          />
          <div className="relative z-10">
            <div className="brand-logo-card inline-block rounded-lg bg-white px-3 py-1.5">
              <BrandLogo className="h-9" onClick={onBackHome} />
            </div>
            <h1 className="mt-8 text-2xl font-bold leading-snug">
              {isGlobalPortal
                ? 'Platform Operations Portal'
                : 'One Platform. Smarter Learning. Better School Management.'}
            </h1>
            <p className="mt-3 text-sm text-blue-100 leading-relaxed">
              {isGlobalPortal
                ? 'Dedicated administrator access protected by separate authentication, rate limiting, and mandatory two-factor verification.'
                : 'Every account uses separate credentials inside an isolated institutional workspace. Schools never share records across tenants.'}
            </p>
          </div>
          <div className="relative z-10 mt-8 pt-6 border-t border-white/20 text-xs text-blue-100 space-y-1.5">
            <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 shrink-0" /><span>Server-enforced tenant isolation &amp; role boundaries</span></div>
            <div className="flex items-center gap-2"><Lock className="h-4 w-4 shrink-0" /><span>Account lockout, rate limiting &amp; authenticator MFA</span></div>
          </div>
        </div>

        {/* Right Form Panel */}
        <div className="lg:col-span-7 p-8 sm:p-10">
          <div className="flex items-center justify-between gap-3 mb-6">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to EduNexa website
            </button>
            <ThemeToggle />
          </div>

          {error && (
            <div className="mb-5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-medium text-rose-800 dark:text-rose-300">
              {error}
              {lockCountdown > 0 && (
                <p className="mt-1 font-mono text-[11px]">Retry available in {lockCountdown}s.</p>
              )}
            </div>
          )}
          {info && (
            <div className="mb-5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-4 py-3 text-xs font-medium text-blue-800 dark:text-blue-200">
              {info}
            </div>
          )}
          {bootstrapSecret && (
            <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-1.5">
              <p className="font-bold">Save your authenticator setup secret now (shown once):</p>
              <p className="font-mono text-sm font-bold select-all break-all">{bootstrapSecret}</p>
              <p className="text-[11px]">Add this Base32 key to Google Authenticator, Apple Passwords, or 1Password, then sign in below.</p>
            </div>
          )}

          {mode === 'login' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                {isGlobalPortal ? 'Administrator Sign In' : 'Sign in to EduNexa'}
              </h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                {isGlobalPortal
                  ? 'Sign in with your dedicated platform administrator credentials.'
                  : 'Use your personal account credentials assigned by your institution.'}
              </p>
              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Email Address</label>
                  <input
                    required
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder={isGlobalPortal ? 'admin@edunexa.dev' : 'you@yourschool.org'}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">Password</label>
                    {!isGlobalPortal && (
                      <button type="button" onClick={() => { setError(''); setInfo(''); setMode('forgot'); }} className="text-xs font-medium text-blue-600 hover:underline">
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      required
                      autoComplete="current-password"
                      type={showPw ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pr-10 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((s) => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                    >
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading || lockCountdown > 0}
                  className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {loading ? 'Signing In...' : lockCountdown > 0 ? `Locked (${lockCountdown}s)` : 'Sign In'}
                </button>
              </form>

              {isGlobalPortal && needsBootstrap && (
                <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                  No platform administrator exists yet.{' '}
                  <button
                    type="button"
                    onClick={() => { setError(''); setInfo(''); setMode('bootstrap'); }}
                    className="font-semibold text-blue-600 hover:underline"
                  >
                    Run one-time administrator setup
                  </button>
                </div>
              )}

              {!isGlobalPortal && (
                <>
                  <p className="mt-5 text-center text-xs text-slate-600 dark:text-slate-400">
                    New to EduNexa?{' '}
                    <button type="button" onClick={() => { setError(''); setInfo(''); setMode('register'); }} className="font-semibold text-blue-600 hover:underline">
                      Create an account
                    </button>
                  </p>

                  {/* Explicit off-by-default sandbox overview toggle (no credentials or one-click login) */}
                  <div className="mt-7 pt-5 border-t border-slate-200 dark:border-slate-800">
                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                        Explore portal overview (read-only sandbox preview)
                      </span>
                      <input
                        type="checkbox"
                        checked={showSandbox}
                        onChange={(e) => setShowSandbox(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                    </label>
                    {showSandbox && (
                      <div className="mt-3 grid sm:grid-cols-2 gap-2.5">
                        {SANDBOX_PORTALS.map((portal) => (
                          <div
                            key={portal.label}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-1"
                          >
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                              {portal.icon}
                              <span>{portal.label}</span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">{portal.summary}</p>
                          </div>
                        ))}
                        <p className="sm:col-span-2 text-[11px] text-slate-500 dark:text-slate-400">
                          For security, demo credentials and one-click role switching are disabled. Sign in with your individual account issued by your school administrator.
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {mode === '2fa' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Two-Factor Verification</h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Enter the 6-digit code from your authenticator app to complete sign-in.
              </p>
              <form onSubmit={handleVerify2fa} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">6-Digit Authenticator Code</label>
                  <input
                    required
                    maxLength={6}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    type="text"
                    value={twoFaCode}
                    onChange={(e) => setTwoFaCode(e.target.value.replace(/\D/g, ''))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-center font-mono text-xl tracking-[0.4em] focus:border-blue-600 focus:outline-none"
                    placeholder="000000"
                  />
                </div>
                <button type="submit" disabled={loading || twoFaCode.length !== 6} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {loading ? 'Verifying...' : 'Verify & Continue'}
                </button>
                <button type="button" onClick={() => setMode('login')} className="w-full text-xs text-slate-600 dark:text-slate-400 hover:underline">
                  Back to Sign In
                </button>
              </form>
            </div>
          )}

          {mode === 'bootstrap' && isGlobalPortal && (
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Initial Platform Admin Setup</h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Create the first platform administrator account. This form locks permanently once configured.
              </p>
              <form onSubmit={handleBootstrapGlobalAdmin} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Full Name</label>
                  <input required type="text" value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Administrator Email</label>
                  <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@edunexa.dev" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Strong Password</label>
                  <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                  {renderPasswordPolicyChecklist()}
                </div>
                <button type="submit" disabled={loading || !pwValid} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {loading ? 'Configuring...' : 'Create Administrator & Generate MFA'}
                </button>
                <button type="button" onClick={() => setMode('login')} className="w-full text-xs text-slate-600 dark:text-slate-400 hover:underline">
                  Back to Sign In
                </button>
              </form>
            </div>
          )}

          {mode === 'register' && !isGlobalPortal && (
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Create an account</h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Join your school&apos;s isolated EduNexa workspace with your own credentials.</p>
              <form onSubmit={handleRegister} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Account Role</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['student', 'teacher', 'parent'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRole(r)}
                        className={`rounded-lg border py-2 text-xs font-semibold capitalize ${role === r ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300' : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Institution</label>
                  <select required value={schoolId} onChange={(e) => setSchoolId(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2.5 text-sm bg-white dark:bg-slate-950">
                    {schools.length === 0 && <option value="">Loading institutions...</option>}
                    {schools.map((s) => (
                      <option key={s.id} value={s.id}>{s.school_name}</option>
                    ))}
                  </select>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Full Name</label>
                    <input required type="text" value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Phone</label>
                    <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Email Address</label>
                  <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@yourschool.org" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Password</label>
                  <input required minLength={10} type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm" />
                  {renderPasswordPolicyChecklist()}
                </div>
                <button type="submit" disabled={loading || !pwValid || !schoolId} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {loading ? 'Creating Account...' : 'Create Account'}
                </button>
              </form>
              <p className="mt-4 text-center text-xs text-slate-600 dark:text-slate-400">
                Already have an account?{' '}
                <button type="button" onClick={() => setMode('login')} className="font-semibold text-blue-600 hover:underline">Sign In</button>
              </p>
            </div>
          )}

          {mode === 'forgot' && (
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Reset your password</h2>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Enter your email address and we will send recovery instructions.</p>
              <form onSubmit={handleForgot} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5">Email Address</label>
                  <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@yourschool.org" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm" />
                </div>
                <button type="submit" disabled={loading} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {loading ? 'Sending...' : 'Send Reset Link'}
                </button>
                <button type="button" onClick={() => setMode('login')} className="w-full text-xs text-slate-600 dark:text-slate-400 hover:underline">
                  Back to Sign In
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
