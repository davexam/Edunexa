import { useCallback, useEffect, useState } from 'react';
import {
  Home,
  GraduationCap,
  CalendarCheck,
  Wallet,
  Megaphone,
  Bell,
  MessageCircle,
  UserRound,
  LogOut,
  Download,
} from 'lucide-react';
import { api, formatCurrency } from '../../lib/api';
import { downloadReportCardPdf } from '../../lib/pdf';
import type { UserProfile } from '../../types';
import { DashboardShell, type NavItem } from './DashboardShell';
import { EmptyState, StatCard, StatusText } from '../ui';
import { ChatRoomsPanel } from '../ChatRoomsPanel';
import { CalendarSyncCard } from '../CalendarSyncCard';
import { FeeCheckoutModal, PaymentReceiptModal, type CheckoutInvoice, type ReceiptData } from '../FeeCheckoutModals';

interface ChildItem {
  id: string;
  full_name: string;
  identifier_code: string;
  email: string;
  class_name: string;
  relationship: string;
  average_score: number;
  attendance_rate: number;
  outstanding_fees: number;
}

const PARENT_NAV: NavItem[] = [
  { id: 'overview', label: 'Dashboard', icon: <Home className="h-4 w-4" /> },
  { id: 'results', label: 'Results & Report Cards', icon: <GraduationCap className="h-4 w-4" /> },
  { id: 'attendance', label: 'Attendance', icon: <CalendarCheck className="h-4 w-4" /> },
  { id: 'fees', label: 'School Fees', icon: <Wallet className="h-4 w-4" /> },
  { id: 'announcements', label: 'Announcements', icon: <Megaphone className="h-4 w-4" /> },
  { id: 'messages', label: 'Messages', icon: <MessageCircle className="h-4 w-4" /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell className="h-4 w-4" /> },
  { id: 'profile', label: 'Profile', icon: <UserRound className="h-4 w-4" /> },
  { id: 'logout', label: 'Logout', icon: <LogOut className="h-4 w-4" /> },
];

export function ParentDashboard({
  user,
  onLogout,
  onModuleChange,
  onToast,
}: {
  user: UserProfile;
  onLogout: () => void;
  onModuleChange: (m: string) => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [section, setSection] = useState('overview');
  const [children, setChildren] = useState<ChildItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [results, setResults] = useState<Array<Record<string, unknown>>>([]);
  const [reportCards, setReportCards] = useState<Array<Record<string, unknown>>>([]);
  const [attendance, setAttendance] = useState<Array<Record<string, unknown>>>([]);
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [checkoutInvoice, setCheckoutInvoice] = useState<CheckoutInvoice | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<ReceiptData | null>(null);
  const [announcements, setAnnouncements] = useState<Array<Record<string, unknown>>>([]);
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);

  const goTo = useCallback((id: string) => { setSection(id); onModuleChange(id); }, [onModuleChange]);

  const loadChildren = useCallback(async () => {
    const res = await api<{ children: ChildItem[] }>('/parent/children');
    const list = res.children || [];
    setChildren(list);
    if (list.length > 0 && !selectedId) setSelectedId(list[0].id);
  }, [selectedId]);

  const loadChildData = useCallback(async (cid: string) => {
    const [r, rc, att, fees, ann, ntf] = await Promise.all([
      api<{ results: Array<Record<string, unknown>> }>(`/results?studentId=${cid}`),
      api<{ reportCards: Array<Record<string, unknown>> }>(`/report-cards?studentId=${cid}`),
      api<{ records: Array<Record<string, unknown>> }>(`/attendance?studentId=${cid}`),
      api<{ invoices: Array<Record<string, unknown>>; payments: Array<Record<string, unknown>> }>('/fees'),
      api<{ announcements: Array<Record<string, unknown>> }>('/announcements'),
      api<{ notifications: Array<Record<string, unknown>> }>('/notifications'),
    ]);
    setResults(r.results || []);
    setReportCards(rc.reportCards || []);
    setAttendance(att.records || []);
    setInvoices(fees.invoices || []);
    setPayments(fees.payments || []);
    setAnnouncements(ann.announcements || []);
    setNotifications(ntf.notifications || []);
  }, []);

  useEffect(() => {
    loadChildren().catch(() => undefined);
  }, [loadChildren]);

  useEffect(() => {
    if (selectedId) loadChildData(selectedId).catch(() => undefined);
  }, [selectedId, loadChildData]);

  const activeChild = children.find((c) => c.id === selectedId);

  async function reconcilePayment(paymentId: string) {
    try {
      const res = await api<{ message: string; status: string }>(`/fees/payments/${paymentId}/reconcile`, { method: 'POST' });
      onToast(res.status === 'successful' ? 'success' : 'info', res.message);
      if (selectedId) loadChildData(selectedId).catch(() => undefined);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to check payment status.');
    }
  }

  async function cancelPendingPayment(paymentId: string) {
    try {
      const res = await api<{ message: string }>(`/fees/payments/${paymentId}/cancel`, { method: 'POST' });
      onToast('info', res.message);
      if (selectedId) loadChildData(selectedId).catch(() => undefined);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to cancel pending payment.');
    }
  }

  async function openReceipt(paymentId: string) {
    try {
      const res = await api<{ receipt: ReceiptData }>(`/fees/payments/${paymentId}/receipt`);
      setActiveReceipt(res.receipt);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to load receipt.');
    }
  }

  return (
    <DashboardShell user={user} navItems={PARENT_NAV} activeId={section} onSelect={goTo} onLogout={onLogout} showMessagesShortcut>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Parent Portal · {user.full_name}</h1>
            <p className="text-xs text-slate-500 mt-0.5">Monitor linked children's published results, attendance, and school fees.</p>
          </div>
          {children.length > 0 && (
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
            >
              {children.map((c) => (
                <option key={c.id} value={c.id}>{c.full_name} ({c.class_name || 'Student'})</option>
              ))}
            </select>
          )}
        </div>

        {!activeChild ? (
          <EmptyState title="No linked student accounts" description="Contact your school administrator to link your child's student profile." />
        ) : (
          <>
            {section === 'overview' && (
              <div className="space-y-6">
                <div className="grid sm:grid-cols-3 gap-4">
                  <StatCard label="Average Score" value={`${Math.round(Number(activeChild.average_score || 0))}%`} meta={`${activeChild.class_name} · Published`} icon={<GraduationCap className="h-5 w-5" />} onClick={() => goTo('results')} />
                  <StatCard label="Attendance Rate" value={`${Math.round(Number(activeChild.attendance_rate || 0))}%`} meta="Verified records" icon={<CalendarCheck className="h-5 w-5" />} onClick={() => goTo('attendance')} />
                  <StatCard label="Outstanding Fees" value={formatCurrency(Number(activeChild.outstanding_fees || 0))} meta="Click to review invoices" icon={<Wallet className="h-5 w-5" />} onClick={() => goTo('fees')} />
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <h2 className="text-sm font-bold text-slate-900 mb-3">Recent School Announcements</h2>
                  <div className="space-y-3">
                    {announcements.slice(0, 3).map((a) => (
                      <div key={String(a.id)} className="border-b border-slate-100 pb-3 last:border-0">
                        <p className="text-xs font-semibold text-slate-900">{String(a.title)}</p>
                        <p className="text-xs text-slate-600 mt-0.5">{String(a.body)}</p>
                      </div>
                    ))}
                    {announcements.length === 0 && <p className="text-xs text-slate-500">No announcements yet.</p>}
                  </div>
                </div>
                <CalendarSyncCard onToast={onToast} />
              </div>
            )}

            {section === 'results' && (
              <div className="space-y-4">
                <div className="flex justify-end">
                  {reportCards[0] && (
                    <button
                      type="button"
                      onClick={() => {
                        const rc = reportCards[0];
                        downloadReportCardPdf({
                          school_name: String(rc.school_name),
                          school_address: String(rc.school_address || ''),
                          student_name: String(rc.student_name),
                          identifier_code: String(rc.identifier_code || ''),
                          class_name: String(rc.class_name || ''),
                          average_score: Number(rc.average_score || 0),
                          overall_grade: String(rc.overall_grade || ''),
                          attendance_summary: String(rc.attendance_summary || ''),
                          teacher_comment: String(rc.teacher_comment || ''),
                          principal_comment: String(rc.principal_comment || ''),
                          subjects: results.map((r) => ({
                            subject_name: String(r.subject_name),
                            ca_score: Number(r.assignment_score || 0) + Number(r.test_score || 0) + Number(r.midterm_score || 0),
                            exam_score: Number(r.exam_score || 0),
                            total_score: Number(r.total_score || 0),
                            grade: String(r.grade || ''),
                            remarks: String(r.remarks || ''),
                          })),
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Download className="h-3.5 w-3.5" /> Download PDF Report Card
                    </button>
                  )}
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Subject</th>
                        <th className="px-4 py-3 font-semibold">Total</th>
                        <th className="px-4 py-3 font-semibold">Grade</th>
                        <th className="px-4 py-3 font-semibold">Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {results.map((r) => (
                        <tr key={String(r.id)}>
                          <td className="px-4 py-3 font-semibold text-slate-900">{String(r.subject_name)}</td>
                          <td className="px-4 py-3 tabular-nums font-bold">{String(r.total_score)}</td>
                          <td className="px-4 py-3 font-bold text-blue-700">{String(r.grade)}</td>
                          <td className="px-4 py-3 text-slate-600">{String(r.remarks || '')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {section === 'attendance' && (
              <div className="rounded-2xl border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Date</th>
                      <th className="px-4 py-3 font-semibold">Course</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {attendance.map((a) => (
                      <tr key={String(a.id)}>
                        <td className="px-4 py-3 tabular-nums">{String(a.attendance_date)}</td>
                        <td className="px-4 py-3">{String(a.course_title || 'General')}</td>
                        <td className="px-4 py-3"><StatusText status={String(a.status)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'fees' && (
              <div className="space-y-5">
                <div className="rounded-2xl border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Invoice</th>
                        <th className="px-4 py-3 font-semibold">Category</th>
                        <th className="px-4 py-3 font-semibold">Due</th>
                        <th className="px-4 py-3 font-semibold">Paid</th>
                        <th className="px-4 py-3 font-semibold">Status</th>
                        <th className="px-4 py-3 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {invoices.map((inv) => (
                        <tr key={String(inv.id)}>
                          <td className="px-4 py-3 font-mono text-[11px]">{String(inv.invoice_number)}</td>
                          <td className="px-4 py-3 font-semibold">{String(inv.category_name)}</td>
                          <td className="px-4 py-3 tabular-nums">{formatCurrency(Number(inv.amount_due))}</td>
                          <td className="px-4 py-3 tabular-nums">{formatCurrency(Number(inv.amount_paid))}</td>
                          <td className="px-4 py-3"><StatusText status={String(inv.status)} /></td>
                          <td className="px-4 py-3 text-right">
                            {inv.status !== 'paid' && (
                              <button
                                type="button"
                                onClick={() => setCheckoutInvoice({
                                  id: String(inv.id),
                                  invoice_number: String(inv.invoice_number),
                                  category_name: String(inv.category_name),
                                  amount_due: Number(inv.amount_due),
                                  amount_paid: Number(inv.amount_paid),
                                  status: String(inv.status),
                                })}
                                className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                              >
                                Pay Now
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {payments.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-white overflow-x-auto">
                    <div className="px-4 py-3 border-b border-slate-100 text-xs font-bold text-slate-900">Payment History &amp; Receipts</div>
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-slate-100">
                        {payments.map((p) => (
                          <tr key={String(p.id)}>
                            <td className="px-4 py-3 font-mono text-[11px]">{String(p.transaction_reference)}</td>
                            <td className="px-4 py-3 tabular-nums">{formatCurrency(Number(p.amount), String(p.currency || 'NGN'))}</td>
                            <td className="px-4 py-3 capitalize text-slate-500">{String(p.payment_method || '').replace(/_/g, ' ')}</td>
                            <td className="px-4 py-3"><StatusText status={String(p.payment_status)} /></td>
                            <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                              {p.payment_status === 'pending' && (
                                <>
                                  <button type="button" onClick={() => reconcilePayment(String(p.id))} className="text-[11px] font-semibold text-blue-600 hover:underline">Check Status</button>
                                  <button type="button" onClick={() => cancelPendingPayment(String(p.id))} className="text-[11px] font-semibold text-rose-600 hover:underline">Cancel</button>
                                </>
                              )}
                              {p.payment_status === 'successful' && (
                                <button type="button" onClick={() => openReceipt(String(p.id))} className="text-[11px] font-semibold text-emerald-700 hover:underline">View Receipt</button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <FeeCheckoutModal
                  invoice={checkoutInvoice}
                  onClose={() => setCheckoutInvoice(null)}
                  onSuccess={() => selectedId && loadChildData(selectedId).catch(() => undefined)}
                  onToast={onToast}
                />
                <PaymentReceiptModal receipt={activeReceipt} onClose={() => setActiveReceipt(null)} />
              </div>
            )}

            {section === 'announcements' && (
              <div className="space-y-3">
                {announcements.map((a) => (
                  <div key={String(a.id)} className="rounded-2xl border border-slate-200 bg-white p-5">
                    <p className="text-sm font-bold text-slate-900">{String(a.title)}</p>
                    <p className="text-xs text-slate-600 mt-1">{String(a.body)}</p>
                  </div>
                ))}
              </div>
            )}

            {section === 'messages' && <ChatRoomsPanel user={user} onToast={onToast} />}

            {section === 'notifications' && (
              <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
                {notifications.map((n) => (
                  <div key={String(n.id)} className="p-4">
                    <p className="text-xs font-semibold text-slate-900">{String(n.title)}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{String(n.message)}</p>
                  </div>
                ))}
                {notifications.length === 0 && <p className="p-6 text-center text-xs text-slate-500">No notifications.</p>}
              </div>
            )}

            {section === 'profile' && (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 max-w-md space-y-2 text-xs">
                <p className="text-base font-bold text-slate-900">{user.full_name}</p>
                <p className="text-slate-600">Email: {user.email}</p>
                <p className="text-slate-600">Phone: {user.phone || 'Not provided'}</p>
                <p className="text-slate-600">Role: Parent / Guardian</p>
              </div>
            )}
          </>
        )}
      </div>
    </DashboardShell>
  );
}
