import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Building2,
  CalendarCheck,
  Check,
  ChevronDown,
  ClipboardList,
  CreditCard,
  FileCheck2,
  GraduationCap,
  Lock,
  Menu,
  MessageSquare,
  PlayCircle,
  School,
  ShieldCheck,
  Users,
  Video,
  Wallet,
  X,
  Clock,
  Layers,
  Award,
  CheckCircle2,
} from 'lucide-react';
import { BrandLogo, Modal } from './ui';
import { api, formatCurrency } from '../lib/api';
import { ThemeToggle } from '../lib/theme';
import type { PlanItem } from '../types';

type PublicPage = 'home' | 'about' | 'features' | 'solutions' | 'pricing' | 'contact' | 'register' | 'legal';

const FEATURES_LIST = [
  { name: 'Digital Classrooms', desc: 'Dedicated virtual spaces scoped per class and course with structured resources.', paidTier: 'Included in Basic+', icon: School },
  { name: 'Live Online Lectures', desc: 'Interactive multi-party live video lessons with role-gated teacher controls.', paidTier: 'Requires Pro+', icon: Video },
  { name: 'Recorded Lessons', desc: 'Host recorded lectures with resume-from-last-position playback and access rules.', paidTier: 'Requires Pro+', icon: PlayCircle },
  { name: 'Course Management', desc: 'Syllabi, topics, lessons, and downloadable files across academic sessions.', paidTier: 'Included in Basic+', icon: BookOpen },
  { name: 'Assignment Management', desc: 'Create deadlines, collect student uploads, allow resubmissions, and return feedback.', paidTier: 'Included in Basic+', icon: ClipboardList },
  { name: 'Online Examinations', desc: 'Server-timed CBT assessments with auto-save, access windows, and auto-submit on expiry.', paidTier: 'Included in Standard+', icon: FileCheck2 },
  { name: 'Automated Assessment', desc: 'Deterministic auto-grading for MCQ, True/False, matching, and multiple-select keys.', paidTier: 'Included in Standard+', icon: CheckCircle2 },
  { name: 'Student Performance Tracking', desc: 'Track scores, trends, and completion rates per subject and term.', paidTier: 'Included in Standard+', icon: BarChart3 },
  { name: 'Digital Report Cards', desc: 'Customizable web, printable, and downloadable PDF institutional report cards.', paidTier: 'Included in Standard+', icon: Award },
  { name: 'Attendance Management', desc: 'Manual class registers plus live classroom connection-duration attendance logs.', paidTier: 'Included in Basic+', icon: CalendarCheck },
  { name: 'School Fees Management', desc: 'Fee categories, student invoices, verified payments, and offline receipt audit trails.', paidTier: 'Included in Standard+', icon: Wallet },
  { name: 'Parent Communication', desc: 'Guardian-linked portals for academic progress, attendance alerts, and fee reminders.', paidTier: 'Included in Standard+', icon: MessageSquare },
  { name: 'Academic Analytics', desc: 'Cross-term averages, pass/fail ratios, and early academic support insights.', paidTier: 'Requires Pro+', icon: Layers },
  { name: 'Subscription Management', desc: 'Per-student monthly or termly billing with teachers included free and grace periods.', paidTier: 'Included for All Institutions', icon: CreditCard },
];

const SOLUTIONS_LIST = [
  { id: 'schools', title: 'Schools and Institutions', summary: 'Run admissions, classes, courses, live lessons, examinations, report cards, and fee collections from one isolated school workspace.', outcomes: ['Multi-tenant school_id data isolation', 'Configurable grading scales & CA weightings', 'Role-based staff permissions & approval queues'] },
  { id: 'teachers', title: 'Teachers', summary: 'Create courses, upload materials, schedule live classes, administer timed exams, grade with partial marks, and publish feedback.', outcomes: ['Quick-action teaching workspace', 'Reusable question bank & CSV bulk import', 'Optional AI question & grading draft assistants'] },
  { id: 'students', title: 'Students', summary: 'Join live classes, watch recorded lessons from where you stopped, submit assignments, complete exams, and download report cards.', outcomes: ['Clean distraction-free learning portal', 'Auto-saving server-enforced exam timers', 'Verified results & performance trend charts'] },
  { id: 'parents', title: 'Parents', summary: 'Stay informed on your linked children with published grades, attendance records, school announcements, and outstanding fee invoices.', outcomes: ['Strict access to authorized linked students only', 'Clear tuition balances & receipt history', 'Direct school announcement updates'] },
  { id: 'training', title: 'Tutorial and Training Centres', summary: 'Manage cohorts, exam prep courses, live revision clinics, recorded replays, and flexible student subscriptions.', outcomes: ['UTME/WAEC/professional exam practice engines', 'Flexible seat & storage packages', 'Grace-period record protection on renewal'] },
];

const FAQS = [
  { q: 'What is EduNexa?', a: 'EduNexa is an integrated multi-tenant educational management and e-learning platform combining video courses, live classrooms, real-time chat, online examinations, digital report cards, and school fee management.' },
  { q: 'Who can use EduNexa?', a: 'Primary and secondary schools, universities, polytechnics, colleges, tutorial centres, professional training centres, and online academies can operate independent isolated workspaces on EduNexa.' },
  { q: 'How can a school register?', a: 'Click Get Started anywhere on the site, submit your institution and administrator details, choose a trial or paid plan, and complete verification to activate your workspace.' },
  { q: 'Does EduNexa support online examinations?', a: 'Yes. Teachers can create assignments, class tests, continuous assessments, mid-terms, and final exams using 8 question formats with server-enforced timers, auto-save, and auto-submit on expiry.' },
  { q: 'Can parents monitor their children’s performance?', a: 'Yes. Parents receive dedicated accounts strictly linked to their authorized children to monitor published results, attendance history, announcements, and fee invoices.' },
  { q: 'Can teachers upload learning materials?', a: 'Yes. Teachers can upload PDF, DOC/DOCX, PPT/PPTX, images, audio, and video resources with configurable per-file download permissions.' },
  { q: 'Does EduNexa support live classes?', a: 'Yes. Teachers can schedule live sessions using the school timezone (default Africa/Lagos), moderate microphones and cameras, share screens, record lessons, and track connection-based attendance.' },
  { q: 'How do subscriptions work?', a: 'Schools subscribe once on behalf of their registered students, with teachers included at no extra cost. Choose Basic (₦500/mo or ₦1,500/term), Standard (₦1,000/mo or ₦3,000/term), Pro (₦5,000/mo or ₦15,000/term), or Premium (₦10,000/mo or ₦30,000/term) per student. Pay monthly or quarterly to align with Nigerian three-month academic terms.' },
  { q: 'Can institutions manage multiple classes?', a: 'Yes. School administrators can create departments, academic sessions, terms, multiple classes, timetables with conflict detection, and course enrollments.' },
  { q: 'How can I contact support?', a: 'Use the Contact Us form for general, sales, or technical enquiries, email support@edunexa.dev, or submit tracked support tickets directly from inside the School Administrator Dashboard.' },
  { q: 'Why does EduNexa use edunexa.dev instead of a .edu domain?', a: 'EduNexa operates on https://www.edunexa.dev/. Restricted domains such as .edu (US-accredited higher education) and .edu.ng (NiRA-verified Nigerian institutions) require separate eligibility review and registrar approval rather than a quick DNS change. Accredited institutions that already own an approved .edu or .edu.ng domain can still connect it after onboarding.' },
];

const DASHBOARD_PREVIEWS = [
  {
    id: 'student',
    title: 'Student Dashboard',
    subtitle: 'Personal learning environment with courses, live classes, exams, results, and fees.',
    highlights: ['15 focused navigation pages', '6 clickable overview KPI cards', 'Resume-from-last-position lecture playback', 'Downloadable PDF report cards'],
    metrics: [
      { label: 'Enrolled Courses', value: '6' },
      { label: 'Attendance Rate', value: '94%' },
      { label: 'Average Score', value: '81%' },
    ],
  },
  {
    id: 'teacher',
    title: 'Teacher Dashboard',
    subtitle: 'Teaching workspace for content authoring, live classroom hosting, and grading.',
    highlights: ['16 navigation items & 6 quick actions', 'Reusable question bank & bulk CSV import', 'Manual partial-mark grading with feedback', 'Controlled result submission for approval'],
    metrics: [
      { label: 'Active Courses', value: '4' },
      { label: 'Awaiting Grading', value: '12' },
      { label: 'Upcoming Classes', value: '3' },
    ],
  },
  {
    id: 'parent',
    title: 'Parent Dashboard',
    subtitle: 'Guardian portal scoped strictly to linked children.',
    highlights: ['Multi-child selector where applicable', 'Published results & attendance history', 'Fee balance visibility & receipt history', 'Direct school announcements'],
    metrics: [
      { label: 'Term Average', value: '81%' },
      { label: 'Attendance', value: '96%' },
      { label: 'Open Invoices', value: '1' },
    ],
  },
  {
    id: 'school_admin',
    title: 'School Administrator Dashboard',
    subtitle: 'Central institutional management console for academics, staff, fees, and approvals.',
    highlights: ['23 navigation modules & 8 overview cards', 'Result approval queue & immutable audit trail', 'Grading policy weighting sum validation (100%)', 'Staff RBAC matrix & support tickets'],
    metrics: [
      { label: 'Total Students', value: '450' },
      { label: 'Fee Collection', value: '88%' },
      { label: 'Pending Approvals', value: '6' },
    ],
  },
  {
    id: 'global_admin',
    title: 'Global Administrator Dashboard',
    subtitle: 'Platform-wide governance with two-factor authentication and multi-school analytics.',
    highlights: ['21 admin modules with Light/Dark theme', 'Revenue analytics, refunds & verified webhooks', 'Backend-enforced feature flags & promotions', 'Centralized AI management & immutable logs'],
    metrics: [
      { label: 'Active Schools', value: '248' },
      { label: 'Total Learners', value: '18,450' },
      { label: 'Platform Health', value: '99.9%' },
    ],
  },
];

export function PublicSite({
  onOpenLogin,
  onShowToast,
}: {
  onOpenLogin: (mode?: 'login' | 'register', portalMode?: 'standard' | 'global_admin') => void;
  onShowToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [page, setPage] = useState<PublicPage>('home');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'quarterly'>('monthly');
  const [estStudents, setEstStudents] = useState<number>(100);
  const [selectedFeature, setSelectedFeature] = useState<(typeof FEATURES_LIST)[0] | null>(null);
  const [selectedPreview, setSelectedPreview] = useState<(typeof DASHBOARD_PREVIEWS)[0] | null>(null);
  const [selectedSolution, setSelectedSolution] = useState<(typeof SOLUTIONS_LIST)[0] | null>(null);

  // Contact form
  const [contactForm, setContactForm] = useState({ fullName: '', email: '', institutionName: '', category: 'General', message: '', website: '' });
  const [contactSending, setContactSending] = useState(false);
  const [contactSent, setContactSent] = useState(false);

  // Register institution form
  const [regForm, setRegForm] = useState({
    schoolName: '',
    institutionType: 'Secondary School',
    schoolEmail: '',
    phone: '',
    address: '',
    state: 'Lagos',
    country: 'Nigeria',
    timezone: 'Africa/Lagos',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
    planId: 'plan_basic',
    billingCycle: 'monthly' as 'monthly' | 'quarterly',
    studentCount: 100,
    promoCode: '',
  });
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regSuccess, setRegSuccess] = useState<string | null>(null);

  // Newsletter
  const [newsletterEmail, setNewsletterEmail] = useState('');

  useEffect(() => {
    api<{ plans: PlanItem[] }>('/public/plans')
      .then((res) => setPlans(res.plans || []))
      .catch(() => {});
  }, []);

  const navigate = (target: PublicPage, contactCategory?: string) => {
    setPage(target);
    setMobileMenu(false);
    if (contactCategory) {
      setContactForm((prev) => ({ ...prev, category: contactCategory }));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactSending(true);
    try {
      const res = await api<{ message: string }>('/public/contact', {
        method: 'POST',
        body: JSON.stringify(contactForm),
      });
      setContactSent(true);
      onShowToast('success', res.message || 'Enquiry sent successfully.');
      setContactForm({ fullName: '', email: '', institutionName: '', category: 'General', message: '', website: '' });
    } catch (err) {
      onShowToast('error', err instanceof Error ? err.message : 'Unable to send enquiry.');
    } finally {
      setContactSending(false);
    }
  };

  const handleRegisterSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegSubmitting(true);
    try {
      const res = await api<{ message: string }>('/public/register-school', {
        method: 'POST',
        body: JSON.stringify(regForm),
      });
      setRegSuccess(res.message);
      onShowToast('success', res.message);
    } catch (err) {
      onShowToast('error', err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setRegSubmitting(false);
    }
  };

  const handleNewsletter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newsletterEmail) return;
    try {
      const res = await api<{ message: string }>('/public/newsletter', { method: 'POST', body: JSON.stringify({ email: newsletterEmail }) });
      onShowToast('success', res.message);
      setNewsletterEmail('');
    } catch (err) {
      onShowToast('error', err instanceof Error ? err.message : 'Subscription failed.');
    }
  };

  const navItems: Array<{ id: PublicPage; label: string }> = [
    { id: 'home', label: 'Home' },
    { id: 'about', label: 'About Us' },
    { id: 'features', label: 'Features' },
    { id: 'solutions', label: 'Solutions' },
    { id: 'pricing', label: 'Pricing' },
    { id: 'contact', label: 'Contact Us' },
  ];

  return (
    <div className="min-h-screen bg-white text-slate-900 flex flex-col">
      {/* 1. HEADER & NAVIGATION BAR */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 sm:gap-6 px-4 sm:px-6 lg:px-8 min-h-[72px] py-2">
          <BrandLogo className="h-9 sm:h-10 max-w-[180px] sm:max-w-none" onClick={() => navigate('home')} />

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-blue-600 ${
                  page === item.id ? 'text-blue-600 font-semibold' : ''
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="hidden lg:flex items-center gap-3 shrink-0">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => onOpenLogin('login')}
              className="rounded-lg border border-blue-600 px-4 py-2 text-sm font-semibold text-blue-600 hover:bg-blue-50 transition-colors whitespace-nowrap shrink-0"
            >
              Login
            </button>
            <button
              type="button"
              onClick={() => navigate('register')}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              Get Started
            </button>
          </div>

          <div className="flex lg:hidden items-center gap-2">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setMobileMenu(true)}
              className="rounded-lg p-2 text-slate-700 hover:bg-slate-100"
              aria-label="Open mobile menu"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Slide-out Mobile Menu */}
      {mobileMenu && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenu(false)} />
          <aside className="relative ml-auto w-72 max-w-[85vw] bg-white h-full shadow-xl flex flex-col p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <BrandLogo className="h-9 max-w-[175px]" onClick={() => navigate('home')} />
              <button type="button" onClick={() => setMobileMenu(false)} className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100" aria-label="Close menu">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="mt-6 flex flex-col gap-2">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`text-left px-3 py-2.5 rounded-lg text-sm font-medium ${page === item.id ? 'bg-blue-50 text-blue-600' : 'text-slate-700 hover:bg-slate-50'}`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="mt-auto flex flex-col gap-2.5 pt-6 border-t border-slate-200">
              <ThemeToggle showLabel />
              <button type="button" onClick={() => { setMobileMenu(false); onOpenLogin('login'); }} className="w-full rounded-lg border border-blue-600 py-2.5 text-sm font-semibold text-blue-600">
                Login
              </button>
              <button type="button" onClick={() => navigate('register')} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white">
                Get Started
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* MAIN CONTENT */}
      <main className="flex-1">
        {page === 'home' && (
          <>
            {/* 2. HERO SECTION */}
            <section className="relative overflow-hidden bg-gradient-to-b from-blue-50/70 via-white to-white border-b border-slate-100">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-16 lg:py-24">
                <div className="grid lg:grid-cols-12 gap-12 items-center">
                  <div className="lg:col-span-6">
                    <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 leading-[1.18] pb-0.5">
                      One Platform. Smarter Learning. Better School Management.
                    </h1>
                    <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                      EduNexa brings learning, teaching, live classrooms, online examinations, and school administration together in one secure digital platform built for modern institutions.
                    </p>
                    <div className="mt-8 flex flex-wrap items-center gap-3.5">
                      <button
                        type="button"
                        onClick={() => navigate('register')}
                        className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white hover:bg-blue-700 transition-colors"
                      >
                        Get Started
                        <ArrowRight className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const el = document.getElementById('main-features');
                          if (el) el.scrollIntoView({ behavior: 'smooth' });
                          else navigate('features');
                        }}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors"
                      >
                        Explore Features
                      </button>
                    </div>
                    <p className="mt-6 text-xs text-slate-500">
                      Built for schools, colleges, universities, and tutorial centres · Africa/Lagos timezone ready · Multi-tenant isolated
                    </p>
                  </div>

                  {/* Illustrative non-PII Dashboard Preview */}
                  <div className="lg:col-span-6">
                    <div className="rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-200/60 overflow-hidden">
                      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-5 py-3">
                        <span className="text-xs font-semibold text-slate-700">Illustrative Platform Overview</span>
                        <span className="text-xs text-slate-500">2026/2027 Session · Non-PII Sample</span>
                      </div>
                      <div className="p-5 grid sm:grid-cols-3 gap-3.5">
                        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                          <p className="text-xs text-slate-500">Course Completion</p>
                          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">78%</p>
                          <div className="mt-2 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                            <div className="h-full w-[78%] rounded-full bg-blue-600" />
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                          <p className="text-xs text-slate-500">Upcoming Live Classes</p>
                          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">4</p>
                          <p className="mt-2 text-xs text-blue-600 font-medium">Next starts 10:00 AM</p>
                        </div>
                        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                          <p className="text-xs text-slate-500">Term Average</p>
                          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">81.4%</p>
                          <p className="mt-2 text-xs text-emerald-700 font-medium">Approved results</p>
                        </div>
                      </div>
                      <div className="px-5 pb-5 grid sm:grid-cols-2 gap-3.5">
                        <div className="rounded-xl border border-slate-100 p-4">
                          <p className="text-xs font-semibold text-slate-900">Active Courses & Assignments</p>
                          <ul className="mt-2.5 space-y-2 text-xs text-slate-600">
                            <li className="flex justify-between"><span>Financial Accounting</span><span className="tabular-nums font-medium text-slate-900">68%</span></li>
                            <li className="flex justify-between"><span>Further Mathematics</span><span className="tabular-nums font-medium text-slate-900">54%</span></li>
                            <li className="flex justify-between"><span>Computer Science</span><span className="tabular-nums font-medium text-slate-900">75%</span></li>
                          </ul>
                        </div>
                        <div className="rounded-xl overflow-hidden border border-slate-100 relative min-h-[120px]">
                          <img
                            src="/src/assets/images/edunexa_live_lecture_1797934100126.jpg"
                            alt="Educator hosting a live online lesson"
                            className="h-full w-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-slate-900/75 via-transparent to-transparent flex items-end p-3">
                            <span className="text-xs font-medium text-white">Live Classroom & Recorded Lectures</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* 3. PLATFORM INTRODUCTION */}
            <section className="py-20 bg-white">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">Everything Your Institution Needs in One Place.</h2>
                  <p className="mt-3 text-slate-600">Stop juggling disconnected video tools, spreadsheets, and exam portals. EduNexa unifies daily academic operations under strict institutional privacy.</p>
                </div>
                <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
                  {[
                    { title: 'Learning Management', desc: 'Manage courses, learning materials, recorded lectures, assignments, and examinations.', icon: BookOpen },
                    { title: 'School Management', desc: 'Manage students, teachers, classes, departments, academic sessions, and timetables.', icon: Building2 },
                    { title: 'Academic Performance', desc: 'Monitor student results, continuous assessment weightings, attendance, and progress.', icon: BarChart3 },
                    { title: 'Financial Management', desc: 'Manage school fees, student invoices, subscriptions, and verified payment records.', icon: Wallet },
                  ].map((c) => {
                    const Icon = c.icon;
                    return (
                      <div key={c.title} className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
                        <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                          <Icon className="h-5 w-5" />
                        </div>
                        <h3 className="mt-4 text-base font-semibold text-slate-900">{c.title}</h3>
                        <p className="mt-2 text-sm text-slate-600 flex-1 leading-relaxed">{c.desc}</p>
                        <button type="button" onClick={() => navigate('features')} className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:text-blue-700">
                          Learn More <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 4. SOLUTIONS */}
            <section className="py-20 bg-slate-50 border-y border-slate-200/70">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">Built for Every Part of the Education System.</h2>
                  <p className="mt-3 text-slate-600">Purpose-built portals tailored to each stakeholder with backend-enforced permissions.</p>
                </div>
                <div className="mt-10 grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {SOLUTIONS_LIST.map((s) => (
                    <div key={s.id} className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
                      <h3 className="text-base font-semibold text-slate-900">{s.title}</h3>
                      <p className="mt-2 text-sm text-slate-600 leading-relaxed flex-1">{s.summary}</p>
                      <button
                        type="button"
                        onClick={() => setSelectedSolution(s)}
                        className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:text-blue-700"
                      >
                        Learn More <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* 5. MAIN FEATURES (14-item grid) */}
            <section id="main-features" className="py-20 bg-white">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="max-w-2xl">
                    <h2 className="text-3xl font-bold tracking-tight text-slate-900">Powerful Features. One Connected Platform.</h2>
                    <p className="mt-3 text-slate-600">Availability varies by subscription tier. Review exact limits and allowances on our Pricing page.</p>
                  </div>
                  <button type="button" onClick={() => navigate('pricing')} className="text-sm font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0">
                    Compare Plans →
                  </button>
                </div>
                <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                  {FEATURES_LIST.map((f) => {
                    const Icon = f.icon;
                    return (
                      <div key={f.name} className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col hover:border-blue-200 transition-colors">
                        <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                          <Icon className="h-4.5 w-4.5" />
                        </div>
                        <h3 className="mt-3.5 text-sm font-semibold text-slate-900">{f.name}</h3>
                        <p className="mt-1.5 text-xs text-slate-600 leading-relaxed flex-1">{f.desc}</p>
                        <p className="mt-3 text-[11px] font-medium text-slate-500">{f.paidTier}</p>
                        <button
                          type="button"
                          onClick={() => setSelectedFeature(f)}
                          className="mt-3 text-left text-xs font-semibold text-blue-600 hover:text-blue-700"
                        >
                          Learn More →
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 6. HOW EDUNEXA WORKS (5-step onboarding) */}
            <section className="py-20 bg-slate-50 border-y border-slate-200/70">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">Getting Started with EduNexa Is Simple.</h2>
                  <p className="mt-3 text-slate-600">Launch your institution’s private digital workspace in five clear steps.</p>
                </div>
                <div className="mt-10 grid md:grid-cols-5 gap-6">
                  {[
                    { num: '01', title: 'Register Your Institution', desc: 'Complete the school onboarding form with administrator details.' },
                    { num: '02', title: 'Verify Your Institution', desc: 'Provide institutional information for verification and approval.' },
                    { num: '03', title: 'Choose a Subscription', desc: 'Select a trial or paid package with transparent limits.' },
                    { num: '04', title: 'Set Up Your School', desc: 'Configure sessions, classes, grading scales, staff, and students.' },
                    { num: '05', title: 'Start Using EduNexa', desc: 'Teachers, students, and parents access their role-gated portals.' },
                  ].map((step) => (
                    <div key={step.num} className="rounded-xl border border-slate-200 bg-white p-5">
                      <span className="font-mono text-xs font-semibold text-blue-600">{step.num}.</span>
                      <h3 className="mt-2 text-sm font-semibold text-slate-900">{step.title}</h3>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{step.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* 7. DASHBOARD PREVIEW (5 Roles — zero PII exposed) */}
            <section className="py-20 bg-white">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">One Platform. Different Dashboards. Connected Experience.</h2>
                  <p className="mt-3 text-slate-600">Explore what each portal provides. Actual dashboard access always requires authentication and role authorization.</p>
                </div>
                <div className="mt-10 grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {DASHBOARD_PREVIEWS.map((dp) => (
                    <div key={dp.id} className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
                      <h3 className="text-base font-semibold text-slate-900">{dp.title}</h3>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{dp.subtitle}</p>
                      <div className="mt-4 grid grid-cols-3 gap-2 border-y border-slate-100 py-3">
                        {dp.metrics.map((m) => (
                          <div key={m.label}>
                            <p className="text-[11px] text-slate-500">{m.label}</p>
                            <p className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">{m.value}</p>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedPreview(dp)}
                        className="mt-5 inline-flex items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 hover:border-blue-600 hover:text-blue-600 transition-colors"
                      >
                        View Dashboard Details
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* 8. WHY CHOOSE EDUNEXA */}
            <section className="py-20 bg-slate-50 border-y border-slate-200/70">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">Why Institutions Choose EduNexa.</h2>
                </div>
                <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {[
                    { title: 'Centralised school management', desc: 'Replace fragmented tools with one connected operational platform.' },
                    { title: 'Improved learning accessibility', desc: 'Students learn via live classes, recorded lectures, and mobile-ready resources.' },
                    { title: 'Easier communication', desc: 'Real-time classroom chat, announcements, and parent updates.' },
                    { title: 'Simplified examination processes', desc: 'Timed assessments, reusable question banks, and automated objective marking.' },
                    { title: 'Better academic monitoring', desc: 'Track attendance, CA weightings, and term performance trends.' },
                    { title: 'Digital record management', desc: 'Historical academic records and published results remain preserved safely.' },
                    { title: 'Secure access controls', desc: 'Strict school_id tenant isolation, role-based permissions, and audit trails.' },
                    { title: 'Flexible subscription options', desc: 'Scale seats, live capacity, and storage as your institution grows.' },
                    { title: 'Reduced administrative workload', desc: 'Streamlined approvals, fee invoicing, and one-click PDF report cards.' },
                  ].map((b) => (
                    <div key={b.title} className="flex items-start gap-3">
                      <Check className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{b.title}</h3>
                        <p className="mt-1 text-xs text-slate-600 leading-relaxed">{b.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* 9. SUBSCRIPTION CTA */}
            <section className="py-16 bg-blue-600 text-white">
              <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
                <div className="max-w-2xl">
                  <h2 className="text-3xl font-bold tracking-tight">Ready to Transform Your Institution?</h2>
                  <p className="mt-3 text-blue-100">Join EduNexa and bring your educational activities into one connected digital environment.</p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <button type="button" onClick={() => navigate('pricing')} className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-blue-700 hover:bg-blue-50">
                    View Pricing
                  </button>
                  <button type="button" onClick={() => navigate('register')} className="rounded-lg border border-blue-200 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500">
                    Register Your Institution
                  </button>
                  <button type="button" onClick={() => navigate('contact', 'Sales')} className="rounded-lg border border-blue-200 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500">
                    Contact Sales
                  </button>
                </div>
              </div>
            </section>

            {/* 10. FAQ ACCORDION (Single-open behavior) */}
            <section id="faq" className="py-20 bg-white">
              <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
                <h2 className="text-3xl font-bold tracking-tight text-slate-900 text-center">Frequently Asked Questions</h2>
                <div className="mt-10 divide-y divide-slate-200 border-y border-slate-200">
                  {FAQS.map((item, idx) => {
                    const isOpen = openFaq === idx;
                    return (
                      <div key={item.q}>
                        <button
                          type="button"
                          onClick={() => setOpenFaq(isOpen ? null : idx)}
                          className="w-full flex items-center justify-between gap-4 py-4 text-left text-sm font-semibold text-slate-900 hover:text-blue-600"
                          aria-expanded={isOpen}
                        >
                          <span>{item.q}</span>
                          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {isOpen && <p className="pb-4 text-sm text-slate-600 leading-relaxed">{item.a}</p>}
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 11. FINAL REGISTRATION SECTION */}
            <section className="py-20 bg-slate-50 border-t border-slate-200">
              <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8 text-center">
                <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">Your Institution Deserves a Smarter Digital Future.</h2>
                <p className="mt-4 text-slate-600 max-w-xl mx-auto">Start managing teaching, learning, live classrooms, examinations, and academic operations with EduNexa.</p>
                <div className="mt-8 flex justify-center flex-wrap gap-3">
                  <button type="button" onClick={() => navigate('register')} className="rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white hover:bg-blue-700">
                    Get Started
                  </button>
                  <button type="button" onClick={() => navigate('contact')} className="rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50">
                    Contact Us
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ABOUT US PAGE */}
        {page === 'about' && (
          <section className="py-16 lg:py-24">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <div className="grid lg:grid-cols-2 gap-12 items-center">
                <div>
                  <h1 className="text-4xl font-bold tracking-tight text-slate-900">Modern Infrastructure for African & Global Education.</h1>
                  <p className="mt-5 text-slate-600 leading-relaxed">
                    EduNexa was designed to eliminate the friction of fragmented learning tools. Our mission is to give every school, university, and tutorial centre a secure, fast, and connected digital campus.
                  </p>
                  <div className="mt-8 grid sm:grid-cols-2 gap-6">
                    <div className="rounded-xl border border-slate-200 p-5">
                      <h3 className="text-sm font-semibold text-slate-900">Our Mission</h3>
                      <p className="mt-2 text-xs text-slate-600 leading-relaxed">Make high-quality digital teaching, assessment integrity, and transparent school management accessible to every institution.</p>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-5">
                      <h3 className="text-sm font-semibold text-slate-900">Our Vision</h3>
                      <p className="mt-2 text-xs text-slate-600 leading-relaxed">Power connected classrooms where teachers focus on instruction, parents stay engaged, and students thrive.</p>
                    </div>
                  </div>
                </div>
                <div className="rounded-2xl overflow-hidden border border-slate-200 aspect-[16/10]">
                  <img src="/src/assets/images/edunexa_modern_campus_1797934102773.jpg" alt="Modern educational institution campus" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* FEATURES PAGE */}
        {page === 'features' && (
          <section className="py-16">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <h1 className="text-4xl font-bold tracking-tight text-slate-900">Platform Features</h1>
              <p className="mt-3 text-slate-600 max-w-2xl">Every module shares a unified database, role-based access layer, and school-level isolation. Paid-tier requirements are shown clearly below.</p>
              <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {FEATURES_LIST.map((f) => {
                  const Icon = f.icon;
                  return (
                    <div key={f.name} className="rounded-xl border border-slate-200 bg-white p-6">
                      <Icon className="h-6 w-6 text-blue-600" />
                      <h3 className="mt-4 text-base font-semibold text-slate-900">{f.name}</h3>
                      <p className="mt-2 text-sm text-slate-600 leading-relaxed">{f.desc}</p>
                      <p className="mt-4 text-xs font-medium text-blue-700">{f.paidTier}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {/* SOLUTIONS PAGE */}
        {page === 'solutions' && (
          <section className="py-16">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <h1 className="text-4xl font-bold tracking-tight text-slate-900">Solutions by Role & Institution</h1>
              <div className="mt-10 space-y-6">
                {SOLUTIONS_LIST.map((s) => (
                  <div key={s.id} className="rounded-2xl border border-slate-200 bg-white p-8 grid lg:grid-cols-3 gap-6 items-center">
                    <div className="lg:col-span-2">
                      <h2 className="text-xl font-bold text-slate-900">{s.title}</h2>
                      <p className="mt-2 text-sm text-slate-600 leading-relaxed">{s.summary}</p>
                    </div>
                    <ul className="space-y-2 text-xs text-slate-700">
                      {s.outcomes.map((o) => (
                        <li key={o} className="flex items-start gap-2">
                          <Check className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                          <span>{o}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* PRICING PAGE */}
        {page === 'pricing' && (
          <section className="py-16">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
                <div className="max-w-2xl">
                  <h1 className="text-4xl font-bold tracking-tight text-slate-900">Affordable Per-Student Pricing for Schools</h1>
                  <p className="mt-3 text-slate-600">
                    One institutional subscription covers your registered students — with <strong className="text-slate-900">teachers included at no extra charge</strong>. Pay monthly or quarterly to align with Nigeria’s three-month academic terms.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="inline-flex items-center rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setBillingCycle('monthly')}
                      className={`px-4 py-1.5 text-xs font-semibold rounded-md transition ${billingCycle === 'monthly' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      Monthly
                    </button>
                    <button
                      type="button"
                      onClick={() => setBillingCycle('quarterly')}
                      className={`px-4 py-1.5 text-xs font-semibold rounded-md transition ${billingCycle === 'quarterly' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      Per Term (3 Months)
                    </button>
                  </div>
                </div>
              </div>

              {/* 4 Institutional Plan Cards */}
              <div className="mt-10 grid md:grid-cols-2 xl:grid-cols-4 gap-6">
                {plans.map((p) => {
                  const unitPrice = billingCycle === 'monthly' ? Number(p.monthly_price) : Number(p.term_price || Number(p.monthly_price) * 3);
                  const features = Array.isArray(p.included_features) ? p.included_features : [];
                  const isFeatured = p.id === 'plan_pro';
                  const estTotal = unitPrice * Math.max(1, estStudents || 1);
                  return (
                    <div
                      key={p.id}
                      className={`rounded-2xl border p-6 flex flex-col ${isFeatured ? 'border-blue-600 ring-1 ring-blue-600 bg-blue-50/30 shadow-sm' : 'border-slate-200 bg-white'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-lg font-bold text-slate-900">{p.name}</h3>
                        {isFeatured && <span className="text-[11px] font-semibold text-blue-700">Most Popular</span>}
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600 min-h-[40px] leading-relaxed">{p.description}</p>
                      <div className="mt-5 pb-5 border-b border-slate-200">
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-3xl font-bold text-slate-900 tabular-nums">{formatCurrency(unitPrice, p.currency)}</span>
                          <span className="text-xs font-medium text-slate-500">
                            / student / {billingCycle === 'monthly' ? 'month' : 'term'}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                          {billingCycle === 'monthly'
                            ? `Or ${formatCurrency(Number(p.term_price || Number(p.monthly_price) * 3), p.currency)} per student/term (3 months)`
                            : `Equivalent to ${formatCurrency(Number(p.monthly_price), p.currency)} per student/month`}
                        </p>
                        <p className="mt-2 text-xs font-semibold text-emerald-700">Teachers included free</p>
                      </div>
                      <ul className="mt-5 space-y-2.5 text-xs text-slate-700 flex-1">
                        {features.map((feat) => {
                          const isHeader = feat.toLowerCase().startsWith('everything in ');
                          return (
                            <li key={feat} className={isHeader ? 'font-semibold text-slate-900 pb-0.5' : 'flex items-start gap-2'}>
                              {!isHeader && <Check className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />}
                              <span>{feat}</span>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="mt-5 pt-4 border-t border-slate-100 text-xs text-slate-600 flex items-center justify-between tabular-nums">
                        <span>Est. for {Math.max(1, estStudents || 1).toLocaleString()} students</span>
                        <span className="font-bold text-slate-900">{formatCurrency(estTotal, p.currency)}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setRegForm((prev) => ({
                            ...prev,
                            planId: p.id,
                            billingCycle,
                            studentCount: Math.max(1, estStudents || 1),
                          }));
                          navigate('register');
                        }}
                        className={`mt-4 w-full rounded-lg py-2.5 text-xs font-semibold transition ${isFeatured ? 'bg-blue-600 text-white hover:bg-blue-700' : 'border border-blue-600 text-blue-600 hover:bg-blue-50'}`}
                      >
                        Choose {p.name}
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Interactive Estimator + Promo Note */}
              <div className="mt-8 rounded-2xl border border-slate-200 bg-slate-50 p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Estimate Your School’s Cost</h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Adjust your registered student count to preview {billingCycle === 'monthly' ? 'monthly' : 'quarterly termly (3-month)'} totals across all four tiers. Teachers are always included free.
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <label htmlFor="est-students" className="text-xs font-semibold text-slate-700">Students:</label>
                  <input
                    id="est-students"
                    type="number"
                    min={1}
                    max={50000}
                    value={estStudents}
                    onChange={(e) => setEstStudents(Math.max(1, Number(e.target.value) || 1))}
                    className="w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 tabular-nums focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>
              </div>
              <p className="mt-4 text-xs text-slate-500">
                Promo codes available at onboarding: <span className="font-mono font-semibold text-slate-700">WELCOME20</span> (20% off Standard) · <span className="font-mono font-semibold text-slate-700">TERMLY10</span> (10% off Premium). Historical academic records are never deleted on expiry.
              </p>

              {/* How the Subscription Works */}
              <div className="mt-16 grid lg:grid-cols-3 gap-8 items-start">
                <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-8">
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900">How the Institutional Subscription Works</h2>
                  <p className="mt-2 text-sm text-slate-600">One unified school subscription covering your registered students, with teachers included.</p>
                  <div className="mt-6 grid sm:grid-cols-2 gap-4">
                    {[
                      'The school registers and subscribes to EduNexa.',
                      'The school administrator creates and manages student and teacher accounts.',
                      'Teachers receive access through the institution without separate subscription payments.',
                      'Students access the learning tools included in the school’s package.',
                      'Parents receive access to monitor their children’s academic progress.',
                      'The institution renews monthly or at the beginning of each three-month academic term.',
                    ].map((step, i) => (
                      <div key={step} className="flex items-start gap-3">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-blue-700">{i + 1}</span>
                        <p className="text-xs text-slate-700 leading-relaxed">{step}</p>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-2xl bg-blue-600 p-8 text-white">
                  <h2 className="text-xl font-bold">Built Beyond Conventional School Software</h2>
                  <p className="mt-3 text-sm text-blue-100 leading-relaxed">
                    EduNexa integrates artificial intelligence directly into school administration, teaching, examinations, and students’ everyday learning — making smart digital education affordable and accessible to Nigerian schools.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('register')}
                    className="mt-6 inline-flex items-center gap-2 rounded-lg bg-white px-5 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                  >
                    Register Your School <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* CONTACT US PAGE */}
        {page === 'contact' && (
          <section className="py-16">
            <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 grid md:grid-cols-5 gap-10">
              <div className="md:col-span-2">
                <h1 className="text-3xl font-bold tracking-tight text-slate-900">Contact EduNexa</h1>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">Reach our sales, onboarding, or technical support teams. Every enquiry is validated and stored securely.</p>
                <div className="mt-8 space-y-4 text-sm text-slate-700">
                  <div>
                    <p className="text-xs font-semibold text-slate-500">Support Email</p>
                    <p className="font-medium">support@edunexa.dev</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500">Phone</p>
                    <p className="font-medium tabular-nums">+234 800 338 6392</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-500">Operating Hours</p>
                    <p className="font-medium">Mon – Fri, 08:00 – 18:00 WAT (Africa/Lagos)</p>
                  </div>
                </div>
              </div>
              <div className="md:col-span-3 rounded-2xl border border-slate-200 bg-white p-8">
                {contactSent ? (
                  <div className="text-center py-8">
                    <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
                    <h3 className="mt-3 text-lg font-bold text-slate-900">Enquiry Submitted</h3>
                    <p className="mt-1 text-sm text-slate-600">Thank you for reaching out. Our team will respond shortly.</p>
                    <button type="button" onClick={() => setContactSent(false)} className="mt-5 text-sm font-semibold text-blue-600 hover:underline">Send another message</button>
                  </div>
                ) : (
                  <form onSubmit={handleContactSubmit} className="space-y-4">
                    {/* Honeypot */}
                    <input type="text" className="hidden" tabIndex={-1} autoComplete="off" value={contactForm.website} onChange={(e) => setContactForm({ ...contactForm, website: e.target.value })} />
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Full Name *</label>
                        <input required type="text" value={contactForm.fullName} onChange={(e) => setContactForm({ ...contactForm, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Email Address *</label>
                        <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100" />
                      </div>
                    </div>
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Institution Name</label>
                        <input type="text" value={contactForm.institutionName} onChange={(e) => setContactForm({ ...contactForm, institutionName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Enquiry Category</label>
                        <select value={contactForm.category} onChange={(e) => setContactForm({ ...contactForm, category: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none">
                          <option>General</option>
                          <option>Sales</option>
                          <option>Technical Support</option>
                          <option>Partnerships</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">Message *</label>
                      <textarea required minLength={10} rows={4} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100" />
                    </div>
                    <button type="submit" disabled={contactSending} className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                      {contactSending ? 'Submitting...' : 'Submit Enquiry'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>
        )}

        {/* INSTITUTION REGISTRATION */}
        {page === 'register' && (
          <section className="py-14">
            <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
              <div className="rounded-2xl border border-slate-200 bg-white p-8">
                <h1 className="text-2xl font-bold text-slate-900">Register Your Institution</h1>
                <p className="mt-1.5 text-sm text-slate-600">Create your isolated multi-tenant EduNexa workspace. Paid plans remain pending until verification and payment settlement.</p>

                {regSuccess ? (
                  <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center">
                    <CheckCircle2 className="h-9 w-9 text-emerald-600 mx-auto" />
                    <p className="mt-3 text-sm font-semibold text-emerald-900">{regSuccess}</p>
                    <button type="button" onClick={() => onOpenLogin('login')} className="mt-4 rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700">
                      Proceed to Login
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleRegisterSchool} className="mt-6 space-y-5">
                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Institution Name *</label>
                        <input required type="text" value={regForm.schoolName} onChange={(e) => setRegForm({ ...regForm, schoolName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="e.g. Horizon College" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Institution Type *</label>
                        <select value={regForm.institutionType} onChange={(e) => setRegForm({ ...regForm, institutionType: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                          <option>Primary School</option>
                          <option>Secondary School</option>
                          <option>University</option>
                          <option>Polytechnic</option>
                          <option>College</option>
                          <option>Tutorial Centre</option>
                          <option>Professional Training Centre</option>
                          <option>Online Academy</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Institution Email *</label>
                        <input required type="email" value={regForm.schoolEmail} onChange={(e) => setRegForm({ ...regForm, schoolEmail: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Phone Number *</label>
                        <input required type="tel" value={regForm.phone} onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Address *</label>
                        <input required type="text" value={regForm.address} onChange={(e) => setRegForm({ ...regForm, address: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Administrator Full Name *</label>
                        <input required type="text" value={regForm.adminName} onChange={(e) => setRegForm({ ...regForm, adminName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Administrator Email *</label>
                        <input required type="email" value={regForm.adminEmail} onChange={(e) => setRegForm({ ...regForm, adminEmail: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Administrator Password *</label>
                        <input required minLength={10} type="password" value={regForm.adminPassword} onChange={(e) => setRegForm({ ...regForm, adminPassword: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="10+ chars, upper, lower, number, symbol" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Timezone</label>
                        <select value={regForm.timezone} onChange={(e) => setRegForm({ ...regForm, timezone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                          <option value="Africa/Lagos">Africa/Lagos (WAT)</option>
                          <option value="UTC">UTC</option>
                          <option value="Europe/London">Europe/London</option>
                          <option value="America/New_York">America/New_York</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Subscription Plan (Teachers Included Free)</label>
                        <select value={regForm.planId} onChange={(e) => setRegForm({ ...regForm, planId: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                          {(plans.length ? plans : [{ id: 'plan_basic', name: 'Basic', monthly_price: 500, term_price: 1500 }]).map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({formatCurrency(Number(p.monthly_price))}/student/mo · {formatCurrency(Number(p.term_price || Number(p.monthly_price) * 3))}/term)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Billing Cycle</label>
                        <select
                          value={regForm.billingCycle}
                          onChange={(e) => setRegForm({ ...regForm, billingCycle: e.target.value as 'monthly' | 'quarterly' })}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                        >
                          <option value="monthly">Monthly</option>
                          <option value="quarterly">Quarterly / Academic Term (3 Months)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Registered Students *</label>
                        <input
                          required
                          type="number"
                          min={1}
                          max={50000}
                          value={regForm.studentCount}
                          onChange={(e) => setRegForm({ ...regForm, studentCount: Math.max(1, Number(e.target.value) || 1) })}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Promo Code (optional)</label>
                        <input type="text" value={regForm.promoCode} onChange={(e) => setRegForm({ ...regForm, promoCode: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase" placeholder="WELCOME20" />
                      </div>
                    </div>
                    {(() => {
                      const activePlan = plans.find((p) => p.id === regForm.planId) || plans[0];
                      const unit = activePlan
                        ? regForm.billingCycle === 'quarterly'
                          ? Number(activePlan.term_price || Number(activePlan.monthly_price) * 3)
                          : Number(activePlan.monthly_price)
                        : regForm.billingCycle === 'quarterly'
                          ? 1500
                          : 500;
                      const est = unit * Math.max(1, regForm.studentCount || 1);
                      return (
                        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <span className="text-blue-900">
                            Estimated {regForm.billingCycle === 'quarterly' ? 'termly (3-month)' : 'monthly'} total for <strong>{Math.max(1, regForm.studentCount || 1).toLocaleString()} students</strong> × {formatCurrency(unit)} · Teachers included free
                          </span>
                          <span className="text-sm font-bold text-blue-700 tabular-nums">{formatCurrency(est)}</span>
                        </div>
                      );
                    })()}
                    <button type="submit" disabled={regSubmitting} className="w-full rounded-lg bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                      {regSubmitting ? 'Creating Institution Workspace...' : 'Submit Institution Registration'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>
        )}

        {/* LEGAL PAGE */}
        {page === 'legal' && (
          <section className="py-16">
            <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 space-y-8">
              <h1 className="text-3xl font-bold text-slate-900">Privacy, Terms & Cookie Policy</h1>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Multi-Tenant Data Privacy</h2>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">Every institution operates inside a strictly isolated workspace identified by its unique school ID. Academic records, student results, live recordings, and private messages are never exposed across institutions.</p>
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Record Retention</h2>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">Expiring subscriptions enter a configured grace period without automatically deleting historical student records or published results.</p>
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Cookie & Session Policy</h2>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">EduNexa uses strictly necessary session tokens and privacy-respecting preferences required for authentication and security.</p>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* 12. 5-COLUMN FOOTER */}
      <footer className="bg-slate-900 text-slate-300 border-t border-slate-800">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-14">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-8">
            <div className="col-span-2 md:col-span-1">
              <div className="brand-logo-card inline-block rounded-lg bg-white px-3 py-2">
                <BrandLogo className="h-8" onClick={() => navigate('home')} />
              </div>
              <p className="mt-3 text-xs text-slate-400 leading-relaxed">Integrated video learning, live classroom, assessment, and school management platform.</p>
              <form onSubmit={handleNewsletter} className="mt-4 flex gap-1.5">
                <input
                  type="email"
                  required
                  placeholder="Email updates"
                  value={newsletterEmail}
                  onChange={(e) => setNewsletterEmail(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 shrink-0">Join</button>
              </form>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-white mb-3">Company</h4>
              <ul className="space-y-2 text-xs">
                <li><button type="button" onClick={() => navigate('about')} className="hover:text-white">About Us</button></li>
                <li><button type="button" onClick={() => navigate('about')} className="hover:text-white">Our Mission</button></li>
                <li><button type="button" onClick={() => navigate('contact')} className="hover:text-white">Contact Us</button></li>
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-white mb-3">Platform</h4>
              <ul className="space-y-2 text-xs">
                <li><button type="button" onClick={() => navigate('features')} className="hover:text-white">Features</button></li>
                <li><button type="button" onClick={() => navigate('solutions')} className="hover:text-white">Solutions</button></li>
                <li><button type="button" onClick={() => navigate('pricing')} className="hover:text-white">Pricing</button></li>
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-white mb-3">Resources</h4>
              <ul className="space-y-2 text-xs">
                <li><button type="button" onClick={() => navigate('contact', 'Technical Support')} className="hover:text-white">Help Centre</button></li>
                <li><button type="button" onClick={() => { navigate('home'); setTimeout(() => document.getElementById('faq')?.scrollIntoView({ behavior: 'smooth' }), 100); }} className="hover:text-white">Frequently Asked Questions</button></li>
                <li><button type="button" onClick={() => navigate('contact', 'Technical Support')} className="hover:text-white">Support</button></li>
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-white mb-3">Legal</h4>
              <ul className="space-y-2 text-xs">
                <li><button type="button" onClick={() => navigate('legal')} className="hover:text-white">Privacy Policy</button></li>
                <li><button type="button" onClick={() => navigate('legal')} className="hover:text-white">Terms and Conditions</button></li>
                <li><button type="button" onClick={() => navigate('legal')} className="hover:text-white">Cookie Policy</button></li>
              </ul>
            </div>
          </div>
          <div className="mt-12 pt-6 border-t border-slate-800 flex flex-col sm:flex-row justify-between items-center gap-3 text-xs text-slate-400">
            <p>© {new Date().getFullYear()} EduNexa (edunexa.dev). All rights reserved.</p>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => onOpenLogin('login', 'global_admin')}
                className="text-slate-400 hover:text-white transition-colors"
              >
                Platform Administration
              </button>
              <span aria-hidden="true">·</span>
              <p>Learn · Grow · Succeed</p>
            </div>
          </div>
        </div>
      </footer>

      {/* Detail Modals */}
      <Modal open={Boolean(selectedFeature)} title={selectedFeature?.name || ''} onClose={() => setSelectedFeature(null)}>
        {selectedFeature && (
          <div className="space-y-4">
            <p className="text-slate-600 leading-relaxed">{selectedFeature.desc}</p>
            <p className="text-xs font-semibold text-blue-700">{selectedFeature.paidTier}</p>
            <div className="pt-2 flex justify-end gap-2">
              <button type="button" onClick={() => { setSelectedFeature(null); navigate('pricing'); }} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
                View Pricing Plans
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(selectedSolution)} title={selectedSolution?.title || ''} onClose={() => setSelectedSolution(null)}>
        {selectedSolution && (
          <div className="space-y-4">
            <p className="text-slate-600 leading-relaxed">{selectedSolution.summary}</p>
            <ul className="space-y-2">
              {selectedSolution.outcomes.map((o) => (
                <li key={o} className="flex items-start gap-2 text-slate-700">
                  <Check className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                  <span>{o}</span>
                </li>
              ))}
            </ul>
            <div className="pt-2 flex justify-end">
              <button type="button" onClick={() => { setSelectedSolution(null); navigate('register'); }} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
                Get Started
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(selectedPreview)} title={selectedPreview?.title || ''} onClose={() => setSelectedPreview(null)}>
        {selectedPreview && (
          <div className="space-y-4">
            <p className="text-slate-600">{selectedPreview.subtitle}</p>
            <ul className="space-y-2">
              {selectedPreview.highlights.map((h) => (
                <li key={h} className="flex items-start gap-2 text-slate-700">
                  <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-slate-500">Preview shows illustrative non-PII layout details only. Real dashboard access requires authentication.</p>
            <div className="pt-2 flex justify-end gap-2">
              <button type="button" onClick={() => { setSelectedPreview(null); onOpenLogin('login'); }} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
                Sign In to Access
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
