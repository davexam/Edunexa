import React, { useEffect, useState } from 'react';
import { Building2, CreditCard, Printer, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, formatCurrency } from '../lib/api';
import { Modal, StatusText } from './ui';

export interface CheckoutInvoice {
  id: string;
  invoice_number: string;
  category_name: string;
  amount_due: number;
  amount_paid: number;
  status: string;
}

export interface ReceiptData {
  receiptNumber: string;
  transactionReference: string;
  status: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  evidenceNote: string;
  verifiedAt: string | null;
  createdAt: string;
  school: { name: string; email: string; phone: string; address: string };
  invoice: {
    invoiceNumber: string;
    category: string;
    studentName: string;
    studentCode: string;
    amountDue: number;
    amountPaid: number;
    balance: number;
  } | null;
}

export function FeeCheckoutModal({
  invoice,
  onClose,
  onSuccess,
  onToast,
}: {
  invoice: CheckoutInvoice | null;
  onClose: () => void;
  onSuccess: () => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'card' | 'transfer'>('card');
  const [loading, setLoading] = useState(false);
  const [refResult, setRefResult] = useState<{
    reference: string;
    duplicatePrevented?: boolean;
    message: string;
    method: 'card' | 'transfer';
  } | null>(null);
  const remaining = invoice ? Math.max(0, Number(invoice.amount_due) - Number(invoice.amount_paid)) : 0;
  const [bankForm, setBankForm] = useState({
    amount: remaining,
    senderBank: '',
    senderReference: '',
    note: '',
  });

  useEffect(() => {
    setRefResult(null);
    setTab('card');
    setBankForm({
      amount: invoice ? Math.max(0, Number(invoice.amount_due) - Number(invoice.amount_paid)) : 0,
      senderBank: '',
      senderReference: '',
      note: '',
    });
  }, [invoice]);

  async function handleCardCheckout() {
    if (!invoice) return;
    setLoading(true);
    try {
      const idempotencyKey = `${invoice.id}:${remaining}:${new Date().toISOString().slice(0, 13)}`;
      const res = await api<{
        transactionReference: string;
        duplicatePrevented?: boolean;
        message: string;
      }>(`/fees/invoices/${invoice.id}/initiate`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey }),
      });
      setRefResult({
        reference: res.transactionReference,
        duplicatePrevented: res.duplicatePrevented,
        message: res.message,
        method: 'card',
      });
      onToast('info', res.message);
      onSuccess();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to start card checkout.');
    } finally {
      setLoading(false);
    }
  }

  async function handleBankTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!invoice) return;
    setLoading(true);
    try {
      const res = await api<{ transactionReference: string; message: string }>(
        `/fees/invoices/${invoice.id}/bank-transfer`,
        {
          method: 'POST',
          body: JSON.stringify({
            amount: Number(bankForm.amount),
            senderBank: bankForm.senderBank,
            senderReference: bankForm.senderReference,
            note: bankForm.note,
          }),
        }
      );
      setRefResult({
        reference: res.transactionReference,
        message: res.message,
        method: 'transfer',
      });
      onToast('success', res.message);
      onSuccess();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to submit bank transfer reference.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal open={Boolean(invoice)} title="School Fee Checkout" onClose={onClose} maxWidth="max-w-lg">
      {invoice && (
        <div className="space-y-4">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-[11px] font-mono text-slate-500">{invoice.invoice_number}</p>
              <p className="text-sm font-bold text-slate-900 dark:text-white">{invoice.category_name}</p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-slate-500">Amount Due</p>
              <p className="text-lg font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                {formatCurrency(remaining)}
              </p>
            </div>
          </div>

          {refResult ? (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-900 dark:text-emerald-300">
                <ShieldCheck className="h-4 w-4" />
                {refResult.duplicatePrevented ? 'Duplicate Charge Prevented' : 'Reference Recorded'}
              </div>
              <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">{refResult.reference}</p>
              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{refResult.message}</p>
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setTab('card')}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-colors ${
                    tab === 'card'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <CreditCard className="h-3.5 w-3.5" /> Card Payment
                </button>
                <button
                  type="button"
                  onClick={() => setTab('transfer')}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-colors ${
                    tab === 'transfer'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Building2 className="h-3.5 w-3.5" /> Bank Transfer
                </button>
              </div>

              {tab === 'card' ? (
                <div className="space-y-4 text-xs">
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    Generate a secure, idempotent checkout reference for <strong>{formatCurrency(remaining)}</strong>. Balances only update after server-side HMAC webhook confirmation — duplicate pending attempts are automatically reused for 30 minutes to prevent double charges.
                  </p>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleCardCheckout}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                    {loading ? 'Generating Reference...' : `Initiate Card Payment (${formatCurrency(remaining)})`}
                  </button>
                </div>
              ) : (
                <form onSubmit={handleBankTransfer} className="space-y-3 text-xs">
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    Already sent a transfer to your school&apos;s official account? Submit your bank details and reference below so the bursar can verify settlement and issue a receipt.
                  </p>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <label className="block font-semibold text-slate-700 dark:text-slate-200">
                      Amount Sent (NGN)
                      <input
                        type="number"
                        required
                        min={1}
                        max={remaining}
                        value={bankForm.amount}
                        onChange={(e) => setBankForm({ ...bankForm, amount: Number(e.target.value) })}
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                      />
                    </label>
                    <label className="block font-semibold text-slate-700 dark:text-slate-200">
                      Sender Bank
                      <input
                        required
                        placeholder="e.g. GTBank / Access / Zenith"
                        value={bankForm.senderBank}
                        onChange={(e) => setBankForm({ ...bankForm, senderBank: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                      />
                    </label>
                  </div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200">
                    Transfer Session / Reference ID
                    <input
                      required
                      minLength={4}
                      placeholder="Enter bank transfer reference"
                      value={bankForm.senderReference}
                      onChange={(e) => setBankForm({ ...bankForm, senderReference: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                    />
                  </label>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200">
                    Optional Note
                    <input
                      placeholder="Account holder name or payment note"
                      value={bankForm.note}
                      onChange={(e) => setBankForm({ ...bankForm, note: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-lg bg-blue-600 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {loading ? 'Submitting Proof...' : 'Submit Transfer Reference for Verification'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

export function PaymentReceiptModal({
  receipt,
  onClose,
}: {
  receipt: ReceiptData | null;
  onClose: () => void;
}) {
  return (
    <Modal open={Boolean(receipt)} title="Verified Payment Receipt" onClose={onClose} maxWidth="max-w-lg">
      {receipt && (
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-5 space-y-4 bg-white dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-700 pb-3">
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-white">{receipt.school.name}</p>
                <p className="text-slate-500">{receipt.school.address}</p>
                <p className="text-slate-500">{receipt.school.email} · {receipt.school.phone}</p>
              </div>
              <StatusText status={receipt.status} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-slate-500">Receipt No.</p>
                <p className="font-mono font-semibold text-slate-900 dark:text-white">{receipt.receiptNumber}</p>
              </div>
              <div>
                <p className="text-slate-500">Method</p>
                <p className="font-semibold capitalize text-slate-900 dark:text-white">
                  {receipt.paymentMethod.replace(/_/g, ' ')}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Amount</p>
                <p className="text-base font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                  {formatCurrency(receipt.amount, receipt.currency)}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Settled At</p>
                <p className="font-medium text-slate-900 dark:text-white tabular-nums">
                  {receipt.verifiedAt ? receipt.verifiedAt.slice(0, 19).replace('T', ' ') : 'Pending verification'}
                </p>
              </div>
            </div>

            {receipt.invoice && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 space-y-1 border border-slate-200 dark:border-slate-700">
                <p className="font-semibold text-slate-900 dark:text-white">
                  {receipt.invoice.category} ({receipt.invoice.invoiceNumber})
                </p>
                <p className="text-slate-600 dark:text-slate-300">
                  Student: {receipt.invoice.studentName} {receipt.invoice.studentCode ? `(${receipt.invoice.studentCode})` : ''}
                </p>
                <p className="text-slate-600 dark:text-slate-300 tabular-nums">
                  Total Paid: {formatCurrency(receipt.invoice.amountPaid)} · Remaining Balance: {formatCurrency(receipt.invoice.balance)}
                </p>
              </div>
            )}

            {receipt.evidenceNote && (
              <p className="text-[11px] text-slate-500">Reference Note: {receipt.evidenceNote}</p>
            )}
          </div>

          <div className="flex justify-end gap-2 print:hidden">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" /> Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
