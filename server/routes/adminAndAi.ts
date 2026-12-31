import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, hashPassword, isRemoteDb, newId } from '../db.ts';
import { asyncHandler, rateLimit, recordAudit, requireAuth, requireRole, validatePasswordPolicy } from '../auth.ts';
import { buildAuthorizedContext, getOrCheckQuota, runCentralAi } from '../ai.ts';

export const adminAndAiRouter = Router();

// ===== PARENT LINKED STUDENTS =====
adminAndAiRouter.get('/parent/children', requireAuth, requireRole('parent'), asyncHandler(async (req, res) => {
  const children = await db.prepare(`
    SELECT u.id, u.full_name, u.identifier_code, u.email, cl.name as class_name, l.relationship,
           (SELECT COALESCE(AVG(total_score), 0) FROM student_results r WHERE r.student_id = u.id AND r.status IN ('published','locked')) as average_score,
           (SELECT ROUND(100.0 * SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) / MAX(COUNT(*), 1), 0) FROM attendance_records a WHERE a.student_id = u.id) as attendance_rate,
           (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM student_fees f WHERE f.student_id = u.id) as outstanding_fees
    FROM parent_student_links l
    JOIN users u ON u.id = l.student_id
    LEFT JOIN classes cl ON cl.id = u.class_id
    WHERE l.parent_id = ? AND l.school_id = ?
  `).all(req.user!.id, req.user!.school_id);
  res.json({ children });
}));

// ===== FEES, INVOICES & SERVER-VERIFIED PAYMENT WEBHOOK =====
adminAndAiRouter.get('/fees', requireAuth, asyncHandler(async (req, res) => {
  const u = req.user!;
  if (u.role === 'student') {
    const invoices = await db.prepare(`
      SELECT f.*, fc.name as category_name
      FROM student_fees f JOIN fee_categories fc ON fc.id = f.category_id
      WHERE f.school_id = ? AND f.student_id = ?
      ORDER BY f.created_at DESC
    `).all(u.school_id, u.id);
    const payments = await db.prepare(`
      SELECT p.* FROM payments p JOIN student_fees f ON f.id = p.student_fee_id
      WHERE p.school_id = ? AND f.student_id = ?
      ORDER BY p.created_at DESC
    `).all(u.school_id, u.id);
    res.json({ invoices, payments });
    return;
  }
  if (u.role === 'parent') {
    const linked = (await db.prepare('SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?').all(u.id, u.school_id)) as Array<{ student_id: string }>;
    const ids = linked.map((l) => l.student_id);
    if (ids.length === 0) {
      res.json({ invoices: [], payments: [] });
      return;
    }
    const placeholders = ids.map(() => '?').join(',');
    const invoices = await db.prepare(`
      SELECT f.*, fc.name as category_name, u.full_name as student_name
      FROM student_fees f
      JOIN fee_categories fc ON fc.id = f.category_id
      JOIN users u ON u.id = f.student_id
      WHERE f.school_id = ? AND f.student_id IN (${placeholders})
    `).all(u.school_id, ...ids);
    const payments = await db.prepare(`
      SELECT p.*, f.invoice_number FROM payments p
      JOIN student_fees f ON f.id = p.student_fee_id
      WHERE p.school_id = ? AND f.student_id IN (${placeholders})
      ORDER BY p.created_at DESC
    `).all(u.school_id, ...ids);
    res.json({ invoices, payments });
    return;
  }
  const categories = await db.prepare('SELECT * FROM fee_categories WHERE school_id = ?').all(u.school_id);
  const invoices = await db.prepare(`
    SELECT f.*, fc.name as category_name, u.full_name as student_name, u.identifier_code
    FROM student_fees f
    JOIN fee_categories fc ON fc.id = f.category_id
    JOIN users u ON u.id = f.student_id
    WHERE f.school_id = ?
    ORDER BY f.created_at DESC
  `).all(u.school_id);
  const payments = await db.prepare(`SELECT * FROM payments WHERE school_id = ? ORDER BY created_at DESC`).all(u.school_id);
  res.json({ categories, invoices, payments });
}));

adminAndAiRouter.post('/fees/categories', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(120),
    amount: z.number().min(1),
    dueDate: z.string().optional().default('2026-12-30'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Category name and amount are required.' });
    return;
  }
  const id = newId('fc');
  await db.prepare('INSERT INTO fee_categories (id, school_id, name, amount, due_date) VALUES (?, ?, ?, ?, ?)').run(
    id, req.user!.school_id, parsed.data.name, parsed.data.amount, parsed.data.dueDate
  );
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.post('/fees/invoices', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    studentId: z.string().min(1),
    categoryId: z.string().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Student and fee category are required.' });
    return;
  }
  const cat = (await db.prepare('SELECT * FROM fee_categories WHERE id = ? AND school_id = ?').get(parsed.data.categoryId, req.user!.school_id)) as { amount: number; due_date: string } | undefined;
  if (!cat) {
    res.status(404).json({ error: 'Fee category not found.' });
    return;
  }
  // Enforce tenant isolation: student must belong to the same institution
  const targetStudent = (await db.prepare(`SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'student'`).get(parsed.data.studentId, req.user!.school_id)) as { id: string } | undefined;
  if (!targetStudent) {
    res.status(404).json({ error: 'Student not found in your institution.' });
    return;
  }
  const id = newId('sf');
  const invNum = `INV-${Date.now().toString().slice(-6)}-${crypto.randomInt(10, 99)}`;
  await db.prepare(`
    INSERT INTO student_fees (id, school_id, student_id, category_id, invoice_number, amount_due, amount_paid, due_date, status)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'unpaid')
  `).run(id, req.user!.school_id, parsed.data.studentId, parsed.data.categoryId, invNum, cat.amount, cat.due_date);
  res.status(201).json({ ok: true, id, invoiceNumber: invNum });
}));

async function canAccessStudentFee(user: { id: string; role: string; school_id: string | null }, invoice: Record<string, unknown>): Promise<boolean> {
  if (invoice.school_id !== user.school_id) return false;
  if (user.role === 'school_admin') return true;
  if (user.role === 'student') return String(invoice.student_id) === user.id;
  if (user.role === 'parent') {
    const link = await db.prepare(`SELECT id FROM parent_student_links WHERE parent_id = ? AND student_id = ? AND school_id = ?`).get(user.id, String(invoice.student_id), user.school_id);
    return Boolean(link);
  }
  return false;
}

adminAndAiRouter.post('/fees/invoices/:id/manual-payment', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const inv = (await db.prepare('SELECT * FROM student_fees WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  const schema = z.object({
    amount: z.number().positive(),
    paymentMethod: z.enum(['bank_transfer', 'cash', 'pos']).default('bank_transfer'),
    evidenceNote: z.string().trim().min(4).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid amount and supporting evidence note.' });
    return;
  }
  const ref = `ENX-MAN-${Date.now().toString().slice(-8)}-${crypto.randomInt(10, 99)}`;
  const newPaid = Math.min(Number(inv.amount_due), Number(inv.amount_paid) + parsed.data.amount);
  const newStatus = newPaid >= Number(inv.amount_due) ? 'paid' : 'partial';

  const payId = newId('pay');
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, evidence_note, verified_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', ?, 'school_fee', 'successful', ?, datetime('now'), datetime('now'))
  `).run(payId, req.user!.school_id, req.params.id, ref, parsed.data.amount, parsed.data.paymentMethod, parsed.data.evidenceNote);
  await db.prepare('UPDATE student_fees SET amount_paid = ?, status = ? WHERE id = ?').run(newPaid, newStatus, req.params.id);
  await recordAudit(req.user!, 'payment.manual_recorded', 'student_fee', req.params.id, String(inv.amount_paid), String(newPaid), parsed.data.evidenceNote);
  res.json({ ok: true, id: payId, reference: ref, status: newStatus });
}));

adminAndAiRouter.post('/fees/invoices/:id/initiate', requireAuth, requireRole('student', 'parent'), asyncHandler(async (req, res) => {
  const inv = (await db.prepare('SELECT * FROM student_fees WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!inv || !(await canAccessStudentFee(req.user!, inv))) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  const remaining = Math.max(0, Number(inv.amount_due) - Number(inv.amount_paid));
  if (remaining <= 0) {
    res.status(400).json({ error: 'Invoice is already paid.' });
    return;
  }

  const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim().slice(0, 80) : '';
  if (idempotencyKey) {
    const byKey = (await db.prepare(`
      SELECT id, transaction_reference, amount, payment_status, created_at FROM payments
      WHERE school_id = ? AND student_fee_id = ? AND idempotency_key = ? LIMIT 1
    `).get(req.user!.school_id, req.params.id, idempotencyKey)) as Record<string, unknown> | undefined;
    if (byKey) {
      res.json({
        ok: true,
        duplicatePrevented: true,
        paymentId: String(byKey.id),
        transactionReference: String(byKey.transaction_reference),
        amount: Number(byKey.amount),
        status: String(byKey.payment_status),
        message: 'Existing payment attempt returned to prevent a duplicate charge.',
      });
      return;
    }
  }

  // Duplicate-charge guard: reuse an active pending card transaction created within the last 30 minutes
  const recentPending = (await db.prepare(`
    SELECT id, transaction_reference, amount, payment_status, created_at FROM payments
    WHERE school_id = ? AND student_fee_id = ? AND payment_method = 'card' AND payment_status = 'pending'
      AND amount = ? AND datetime(created_at) >= datetime('now', '-30 minutes')
    ORDER BY created_at DESC LIMIT 1
  `).get(req.user!.school_id, req.params.id, remaining)) as Record<string, unknown> | undefined;

  if (recentPending) {
    res.json({
      ok: true,
      duplicatePrevented: true,
      paymentId: String(recentPending.id),
      transactionReference: String(recentPending.transaction_reference),
      amount: Number(recentPending.amount),
      status: 'pending',
      message: 'An active pending card payment already exists for this invoice. Reusing reference to prevent a duplicate charge.',
    });
    return;
  }

  const payId = newId('pay');
  const ref = `ENX-PAY-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, idempotency_key, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', 'card', 'school_fee', 'pending', ?, datetime('now'))
  `).run(payId, req.user!.school_id, req.params.id, ref, remaining, idempotencyKey || null);
  await recordAudit(req.user!, 'payment.card_initiated', 'student_fee', req.params.id, '', ref, `Amount: NGN ${remaining}`);
  res.status(201).json({
    ok: true,
    duplicatePrevented: false,
    paymentId: payId,
    transactionReference: ref,
    amount: remaining,
    status: 'pending',
    message: 'Payment reference generated. Settlement activates automatically once verified by the payment provider webhook.',
  });
}));

// Submit bank transfer reference for admin verification (no automatic balance mutation)
adminAndAiRouter.post('/fees/invoices/:id/bank-transfer', requireAuth, requireRole('student', 'parent'), asyncHandler(async (req, res) => {
  const inv = (await db.prepare('SELECT * FROM student_fees WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!inv || !(await canAccessStudentFee(req.user!, inv))) {
    res.status(404).json({ error: 'Invoice not found.' });
    return;
  }
  const remaining = Math.max(0, Number(inv.amount_due) - Number(inv.amount_paid));
  if (remaining <= 0) {
    res.status(400).json({ error: 'Invoice is already paid.' });
    return;
  }
  const schema = z.object({
    amount: z.number().positive().max(remaining),
    senderBank: z.string().trim().min(2).max(80),
    senderReference: z.string().trim().min(4).max(120),
    note: z.string().trim().max(240).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Enter a valid transfer amount (up to ₦${remaining.toLocaleString('en-NG')}), bank name, and transaction reference.` });
    return;
  }
  const payId = newId('pay');
  const ref = `ENX-TRF-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;
  const evidence = `Bank: ${parsed.data.senderBank} | Ref: ${parsed.data.senderReference}${parsed.data.note ? ` | ${parsed.data.note}` : ''}`;
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, evidence_note, provider_reference, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', 'bank_transfer', 'school_fee', 'pending', ?, ?, datetime('now'))
  `).run(payId, req.user!.school_id, req.params.id, ref, parsed.data.amount, evidence, parsed.data.senderReference);
  await recordAudit(req.user!, 'payment.bank_transfer_submitted', 'student_fee', req.params.id, '', ref, evidence);
  res.status(201).json({
    ok: true,
    paymentId: payId,
    transactionReference: ref,
    status: 'pending',
    message: 'Bank transfer proof recorded. Your school bursar will verify and issue a receipt once funds settle.',
  });
}));

// Check / reconcile pending payment status
adminAndAiRouter.post('/fees/payments/:id/reconcile', requireAuth, asyncHandler(async (req, res) => {
  const pay = (await db.prepare('SELECT * FROM payments WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!pay) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  if (pay.student_fee_id) {
    const inv = (await db.prepare('SELECT * FROM student_fees WHERE id = ?').get(String(pay.student_fee_id))) as Record<string, unknown> | undefined;
    if (!inv || !(await canAccessStudentFee(req.user!, inv))) {
      res.status(403).json({ error: 'You do not have permission to access this payment.' });
      return;
    }
  } else if (req.user!.role !== 'school_admin') {
    res.status(403).json({ error: 'You do not have permission to access this payment.' });
    return;
  }

  const webhookEvent = (await db.prepare(`
    SELECT status, attempt_count, processed_at, last_error FROM webhook_events
    WHERE transaction_reference = ? ORDER BY created_at DESC LIMIT 1
  `).get(String(pay.transaction_reference))) as Record<string, unknown> | undefined;

  res.json({
    ok: true,
    paymentId: String(pay.id),
    transactionReference: String(pay.transaction_reference),
    status: String(pay.payment_status),
    verifiedAt: pay.verified_at ? String(pay.verified_at) : null,
    webhook: webhookEvent || null,
    message:
      pay.payment_status === 'successful'
        ? 'Payment is settled and verified.'
        : pay.payment_status === 'pending'
        ? 'Still awaiting settlement confirmation from your payment provider or school bursar.'
        : `Payment status is ${String(pay.payment_status)}.`,
  });
}));

// Cancel a stale pending payment (does not alter settled/successful transactions)
adminAndAiRouter.post('/fees/payments/:id/cancel', requireAuth, asyncHandler(async (req, res) => {
  const pay = (await db.prepare('SELECT * FROM payments WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!pay) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  if (pay.student_fee_id) {
    const inv = (await db.prepare('SELECT * FROM student_fees WHERE id = ?').get(String(pay.student_fee_id))) as Record<string, unknown> | undefined;
    if (!inv || !(await canAccessStudentFee(req.user!, inv))) {
      res.status(403).json({ error: 'You do not have permission to modify this payment.' });
      return;
    }
  } else if (req.user!.role !== 'school_admin') {
    res.status(403).json({ error: 'You do not have permission to modify this payment.' });
    return;
  }
  if (pay.payment_status !== 'pending') {
    res.status(400).json({ error: 'Only pending payment references can be cancelled.' });
    return;
  }
  await db.prepare(`UPDATE payments SET payment_status = 'cancelled', updated_at = datetime('now') WHERE id = ?`).run(String(pay.id));
  await recordAudit(req.user!, 'payment.cancelled', 'payment', String(pay.id), 'pending', 'cancelled', 'Cancelled by user');
  res.json({ ok: true, message: 'Pending payment reference cancelled. You can safely initiate a new checkout.' });
}));

// Verified Receipt payload (strictly tenant + student/linked-parent scoped)
adminAndAiRouter.get('/fees/payments/:id/receipt', requireAuth, asyncHandler(async (req, res) => {
  const pay = (await db.prepare(`
    SELECT p.*, s.school_name, s.email as school_email, s.phone as school_phone, s.address as school_address
    FROM payments p JOIN schools s ON s.id = p.school_id
    WHERE p.id = ? AND p.school_id = ?
  `).get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!pay) {
    res.status(404).json({ error: 'Receipt not found.' });
    return;
  }
  let feeDetails: Record<string, unknown> | null = null;
  if (pay.student_fee_id) {
    const inv = (await db.prepare(`
      SELECT f.*, fc.name as category_name, u.full_name as student_name, u.identifier_code
      FROM student_fees f
      JOIN fee_categories fc ON fc.id = f.category_id
      JOIN users u ON u.id = f.student_id
      WHERE f.id = ?
    `).get(String(pay.student_fee_id))) as Record<string, unknown> | undefined;
    if (!inv || !(await canAccessStudentFee(req.user!, inv))) {
      res.status(403).json({ error: 'You do not have permission to view this receipt.' });
      return;
    }
    feeDetails = inv;
  } else if (req.user!.role !== 'school_admin') {
    res.status(403).json({ error: 'You do not have permission to view this receipt.' });
    return;
  }
  res.json({
    receipt: {
      receiptNumber: `RCP-${String(pay.transaction_reference)}`,
      transactionReference: String(pay.transaction_reference),
      status: String(pay.payment_status),
      amount: Number(pay.amount),
      currency: String(pay.currency || 'NGN'),
      paymentMethod: String(pay.payment_method),
      evidenceNote: String(pay.evidence_note || ''),
      verifiedAt: pay.verified_at ? String(pay.verified_at) : null,
      createdAt: String(pay.created_at),
      school: {
        name: String(pay.school_name),
        email: String(pay.school_email),
        phone: String(pay.school_phone),
        address: String(pay.school_address),
      },
      invoice: feeDetails
        ? {
            invoiceNumber: String(feeDetails.invoice_number),
            category: String(feeDetails.category_name),
            studentName: String(feeDetails.student_name),
            studentCode: String(feeDetails.identifier_code || ''),
            amountDue: Number(feeDetails.amount_due),
            amountPaid: Number(feeDetails.amount_paid),
            balance: Math.max(0, Number(feeDetails.amount_due) - Number(feeDetails.amount_paid)),
          }
        : null,
    },
  });
}));

async function settlePaymentRecord(pay: Record<string, unknown>, eventStatus: string): Promise<void> {
  if (eventStatus === 'successful' || eventStatus === 'charge.success') {
    if (pay.payment_status === 'successful') return;
    await db.prepare(`UPDATE payments SET payment_status = 'successful', verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(String(pay.id));
    if (pay.student_fee_id) {
      const inv = (await db.prepare('SELECT amount_due, amount_paid FROM student_fees WHERE id = ?').get(String(pay.student_fee_id))) as { amount_due: number; amount_paid: number } | undefined;
      if (inv) {
        const paid = Math.min(inv.amount_due, inv.amount_paid + Number(pay.amount));
        await db.prepare('UPDATE student_fees SET amount_paid = ?, status = ? WHERE id = ?').run(paid, paid >= inv.amount_due ? 'paid' : 'partial', String(pay.student_fee_id));
      }
    }
    if (pay.subscription_id) {
      await db.prepare(`UPDATE subscriptions SET payment_status = 'paid', subscription_status = 'active' WHERE id = ?`).run(String(pay.subscription_id));
      await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(String(pay.school_id));
    }
    await recordAudit(null, 'payment.webhook_settled', 'payment', String(pay.id), String(pay.payment_status), 'successful', `Ref ${String(pay.transaction_reference)}`, String(pay.school_id));
  } else if (['failed', 'cancelled', 'refunded'].includes(eventStatus)) {
    await db.prepare(`UPDATE payments SET payment_status = ?, updated_at = datetime('now') WHERE id = ?`).run(eventStatus, String(pay.id));
    await recordAudit(null, `payment.webhook_${eventStatus}`, 'payment', String(pay.id), String(pay.payment_status), eventStatus, `Ref ${String(pay.transaction_reference)}`, String(pay.school_id));
  }
}

// Server-verified HMAC payment webhook with retry & idempotency ledger (supports EduNexa & Paystack signatures)
adminAndAiRouter.post('/webhooks/payments', asyncHandler(async (req, res) => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET || '';
  if (!secret) {
    res.status(503).json({ error: 'Payment webhook secret is not configured.' });
    return;
  }
  const edunexaSig = String(req.headers['x-edunexa-signature'] || '');
  const paystackSig = String(req.headers['x-paystack-signature'] || '');
  const payloadStr = JSON.stringify(req.body || {});
  const expectedSha256 = crypto.createHmac('sha256', secret).update(payloadStr).digest('hex');
  const expectedSha512 = crypto.createHmac('sha512', secret).update(payloadStr).digest('hex');

  const valid256 = edunexaSig.length === expectedSha256.length && crypto.timingSafeEqual(Buffer.from(edunexaSig), Buffer.from(expectedSha256));
  const valid512 = paystackSig.length === expectedSha512.length && crypto.timingSafeEqual(Buffer.from(paystackSig), Buffer.from(expectedSha512));
  if (!valid256 && !valid512) {
    res.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }

  const ref = String(req.body?.reference || req.body?.data?.reference || '').trim();
  const eventStatus = String(req.body?.status || req.body?.event || req.body?.data?.status || '').toLowerCase().trim();
  const eventId = String(req.body?.eventId || req.body?.id || `${ref}:${eventStatus}`).slice(0, 120);

  if (!ref) {
    res.status(400).json({ error: 'Missing transaction reference.' });
    return;
  }

  const existingEvt = (await db.prepare('SELECT id, status, attempt_count FROM webhook_events WHERE provider_event_id = ?').get(eventId)) as
    | { id: string; status: string; attempt_count: number }
    | undefined;

  if (existingEvt && existingEvt.status === 'processed') {
    await db.prepare('UPDATE webhook_events SET attempt_count = attempt_count + 1 WHERE id = ?').run(existingEvt.id);
    res.json({ ok: true, idempotent: true });
    return;
  }

  const evtDbId = existingEvt ? existingEvt.id : newId('whk');
  if (existingEvt) {
    await db.prepare('UPDATE webhook_events SET attempt_count = attempt_count + 1, payload_json = ? WHERE id = ?').run(payloadStr.slice(0, 4000), evtDbId);
  } else {
    await db.prepare(`
      INSERT INTO webhook_events (id, provider_event_id, transaction_reference, event_type, status, attempt_count, payload_json)
      VALUES (?, ?, ?, ?, 'received', 1, ?)
    `).run(evtDbId, eventId, ref, eventStatus || 'payment.update', payloadStr.slice(0, 4000));
  }

  const pay = (await db.prepare('SELECT * FROM payments WHERE transaction_reference = ?').get(ref)) as Record<string, unknown> | undefined;
  if (!pay) {
    await db.prepare(`UPDATE webhook_events SET status = 'failed', last_error = 'Transaction not found' WHERE id = ?`).run(evtDbId);
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }

  await settlePaymentRecord(pay, eventStatus);
  await db.prepare(`UPDATE webhook_events SET status = 'processed', last_error = '', processed_at = datetime('now') WHERE id = ?`).run(evtDbId);
  res.json({ ok: true, verified: true, eventId });
}));

// ===== SCHOOL ADMIN MANAGEMENT =====
adminAndAiRouter.get('/school-admin/overview', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const sid = req.user!.school_id!;
  const stats = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'student') as total_students,
      (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'student' AND account_status = 'active') as active_students,
      (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'teacher') as total_teachers,
      (SELECT COUNT(*) FROM classes WHERE school_id = ?) as total_classes,
      (SELECT COALESCE(SUM(amount_paid), 0) FROM student_fees WHERE school_id = ?) as fees_collected,
      (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM student_fees WHERE school_id = ?) as fees_outstanding,
      (SELECT COALESCE(AVG(total_score), 0) FROM student_results WHERE school_id = ? AND status IN ('published','locked')) as avg_score,
      (SELECT COUNT(*) FROM student_results WHERE school_id = ? AND status = 'submitted_for_approval') as results_awaiting_approval,
      (SELECT COUNT(*) FROM student_results WHERE school_id = ? AND status = 'published') as published_results,
      (SELECT ROUND(100.0 * SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) / MAX(COUNT(*), 1), 1) FROM attendance_records WHERE school_id = ?) as attendance_rate
  `).get(sid, sid, sid, sid, sid, sid, sid, sid, sid, sid);

  const subscription = await db.prepare(`
    SELECT sub.*, p.name as plan_name, p.student_limit, p.teacher_limit, p.storage_limit, p.ai_quota_limit,
           p.monthly_price, p.term_price, p.billing_model, p.included_features
    FROM subscriptions sub
    JOIN subscription_plans p ON p.id = sub.plan_id
    WHERE sub.school_id = ? ORDER BY sub.created_at DESC LIMIT 1
  `).get(sid);

  const school = await db.prepare('SELECT * FROM schools WHERE id = ?').get(sid);
  res.json({ stats, subscription, school });
}));

adminAndAiRouter.get('/school-admin/users', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const role = req.query.role ? String(req.query.role) : null;
  let sql = `
    SELECT u.id, u.full_name, u.email, u.phone, u.role, u.identifier_code, u.department_name, u.class_id, u.designation, u.account_status, u.last_login, u.created_at,
           cl.name as class_name
    FROM users u
    LEFT JOIN classes cl ON cl.id = u.class_id
    WHERE u.school_id = ?
  `;
  const params: Array<string | null> = [req.user!.school_id];
  if (role) {
    sql += ' AND u.role = ?';
    params.push(role);
  }
  sql += ' ORDER BY u.created_at DESC';
  res.json({ users: await db.prepare(sql).all(...params) });
}));

adminAndAiRouter.post('/school-admin/users', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    role: z.enum(['student', 'teacher', 'parent']),
    phone: z.string().trim().max(40).optional().default(''),
    departmentName: z.string().trim().max(100).optional().default(''),
    classId: z.string().optional().nullable(),
    designation: z.string().trim().max(100).optional().default(''),
    tempPassword: z.string().min(10).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required user fields.' });
    return;
  }
  const d = parsed.data;
  const generatedTemp = !d.tempPassword;
  const initialPassword = d.tempPassword || `${crypto.randomBytes(6).toString('base64url')}!A1`;
  const pwCheck = validatePasswordPolicy(initialPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  if (await db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(d.email)) {
    res.status(409).json({ error: 'A user with this email already exists.' });
    return;
  }
  const id = newId('usr');
  const code = `${d.role === 'student' ? 'STD' : d.role === 'teacher' ? 'STF' : 'PAR'}-${crypto.randomInt(1000, 9999)}`;
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, department_name, class_id, designation, account_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, req.user!.school_id, d.fullName, d.email.toLowerCase(), hashPassword(initialPassword), d.phone, d.role, code, d.departmentName, d.classId || null, d.designation);
  await recordAudit(req.user!, 'user.created', 'user', id, '', `${d.fullName} (${d.role})`, 'Created by School Admin');
  res.status(201).json({
    ok: true,
    id,
    identifierCode: code,
    ...(generatedTemp ? { oneTimePassword: initialPassword } : {}),
  });
}));

adminAndAiRouter.patch('/school-admin/users/:id/status', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || '');
  if (!['active', 'suspended', 'inactive'].includes(status)) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  const target = (await db.prepare('SELECT role, account_status FROM users WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as { role: string; account_status: string } | undefined;
  if (!target || target.role === 'global_admin') {
    res.status(403).json({ error: 'Cannot modify this account.' });
    return;
  }
  await db.prepare('UPDATE users SET account_status = ? WHERE id = ? AND school_id = ?').run(status, req.params.id, req.user!.school_id);
  await recordAudit(req.user!, 'user.status_changed', 'user', req.params.id, target.account_status, status, 'School Admin action');
  res.json({ ok: true });
}));

adminAndAiRouter.post('/school-admin/link-parent', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { parentId, studentId, relationship } = req.body || {};
  if (!parentId || !studentId) {
    res.status(400).json({ error: 'Parent and student are required.' });
    return;
  }
  await db.prepare(`INSERT OR IGNORE INTO parent_student_links (id, school_id, parent_id, student_id, relationship) VALUES (?, ?, ?, ?, ?)`).run(
    newId('psl'), req.user!.school_id, String(parentId), String(studentId), String(relationship || 'Parent')
  );
  res.json({ ok: true });
}));

adminAndAiRouter.get('/school-admin/structure', requireAuth, requireRole('school_admin', 'teacher'), asyncHandler(async (req, res) => {
  const sid = req.user!.school_id!;
  const classes = await db.prepare(`
    SELECT cl.*, u.full_name as teacher_name, d.name as department_name,
           (SELECT COUNT(*) FROM users s WHERE s.class_id = cl.id AND s.role = 'student') as student_count
    FROM classes cl
    LEFT JOIN users u ON u.id = cl.class_teacher_id
    LEFT JOIN departments d ON d.id = cl.department_id
    WHERE cl.school_id = ?
  `).all(sid);
  const departments = await db.prepare(`
    SELECT d.*, u.full_name as hod_name FROM departments d LEFT JOIN users u ON u.id = d.hod_user_id WHERE d.school_id = ?
  `).all(sid);
  const sessions = await db.prepare('SELECT * FROM academic_sessions WHERE school_id = ? ORDER BY is_active DESC, start_date DESC').all(sid);
  const terms = await db.prepare('SELECT * FROM terms WHERE school_id = ? ORDER BY start_date ASC').all(sid);
  res.json({ classes, departments, sessions, terms });
}));

adminAndAiRouter.post('/school-admin/classes', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { name, code, departmentId, classTeacherId } = req.body || {};
  if (!name || !code) {
    res.status(400).json({ error: 'Class name and code are required.' });
    return;
  }
  const id = newId('cls');
  await db.prepare(`INSERT INTO classes (id, school_id, department_id, name, code, class_teacher_id) VALUES (?, ?, ?, ?, ?, ?)`).run(id, req.user!.school_id, departmentId || null, String(name), String(code), classTeacherId || null);
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.post('/school-admin/departments', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { name, hodUserId } = req.body || {};
  if (!name) {
    res.status(400).json({ error: 'Department name is required.' });
    return;
  }
  const id = newId('dep');
  await db.prepare(`INSERT INTO departments (id, school_id, name, hod_user_id) VALUES (?, ?, ?, ?)`).run(id, req.user!.school_id, String(name), hodUserId || null);
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.post('/school-admin/sessions', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { name, startDate, endDate, setActive } = req.body || {};
  if (!name || !startDate || !endDate) {
    res.status(400).json({ error: 'Session name and dates are required.' });
    return;
  }
  if (setActive) {
    await db.prepare('UPDATE academic_sessions SET is_active = 0 WHERE school_id = ?').run(req.user!.school_id);
  }
  const id = newId('ses');
  await db.prepare(`INSERT INTO academic_sessions (id, school_id, name, start_date, end_date, is_active) VALUES (?, ?, ?, ?, ?, ?)`).run(id, req.user!.school_id, String(name), String(startDate), String(endDate), setActive ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.put('/school-admin/settings', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { schoolName, phone, address, timezone, reportPrimaryColor, allowAiDuringExams } = req.body || {};
  await db.prepare(`
    UPDATE schools
    SET school_name = COALESCE(?, school_name),
        phone = COALESCE(?, phone),
        address = COALESCE(?, address),
        timezone = COALESCE(?, timezone),
        report_primary_color = COALESCE(?, report_primary_color),
        allow_ai_during_exams = COALESCE(?, allow_ai_during_exams)
    WHERE id = ?
  `).run(schoolName || null, phone || null, address || null, timezone || null, reportPrimaryColor || null, allowAiDuringExams !== undefined ? (allowAiDuringExams ? 1 : 0) : null, req.user!.school_id);
  await recordAudit(req.user!, 'school.settings_updated', 'school', req.user!.school_id, '', JSON.stringify({ schoolName, timezone }), 'Settings updated');
  res.json({ ok: true, message: 'School settings saved.' });
}));

adminAndAiRouter.get('/school-admin/staff-permissions', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const perms = await db.prepare(`
    SELECT sp.*, u.full_name, u.email, u.role
    FROM school_staff_permissions sp
    JOIN users u ON u.id = sp.user_id
    WHERE sp.school_id = ?
  `).all(req.user!.school_id);
  res.json({ permissions: perms });
}));

adminAndAiRouter.post('/school-admin/staff-permissions', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const { userId, roleLabel, permissions } = req.body || {};
  if (!userId || !roleLabel) {
    res.status(400).json({ error: 'Staff member and role label are required.' });
    return;
  }
  const safePerms = Array.isArray(permissions) ? permissions.filter((p) => p !== 'global_admin') : [];
  const existing = (await db.prepare('SELECT id FROM school_staff_permissions WHERE school_id = ? AND user_id = ?').get(req.user!.school_id, String(userId))) as { id: string } | undefined;
  if (existing) {
    await db.prepare(`UPDATE school_staff_permissions SET role_label = ?, permissions_json = ?, updated_at = datetime('now') WHERE id = ?`).run(String(roleLabel), JSON.stringify(safePerms), existing.id);
  } else {
    await db.prepare(`INSERT INTO school_staff_permissions (id, school_id, user_id, role_label, permissions_json) VALUES (?, ?, ?, ?, ?)`).run(newId('ssp'), req.user!.school_id, String(userId), String(roleLabel), JSON.stringify(safePerms));
  }
  await recordAudit(req.user!, 'staff_permissions.updated', 'user', String(userId), '', String(roleLabel), 'RBAC matrix saved');
  res.json({ ok: true });
}));

// ===== SUPPORT TICKETS (School Admin + Global Admin with tenant isolation) =====
adminAndAiRouter.get('/tickets', requireAuth, asyncHandler(async (req, res) => {
  if (req.user!.role === 'global_admin') {
    const tickets = await db.prepare(`
      SELECT t.*, s.school_name, u.full_name as submitted_by_name,
             (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) as message_count
      FROM support_tickets t
      LEFT JOIN schools s ON s.id = t.school_id
      JOIN users u ON u.id = t.user_id
      ORDER BY t.updated_at DESC
    `).all();
    res.json({ tickets });
    return;
  }
  const tickets = await db.prepare(`
    SELECT t.*, (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) as message_count
    FROM support_tickets t
    WHERE t.school_id = ? OR t.user_id = ?
    ORDER BY t.updated_at DESC
  `).all(req.user!.school_id, req.user!.id);
  res.json({ tickets });
}));

adminAndAiRouter.post('/tickets', requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    subject: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(3000),
    category: z.string().trim().default('Technical'),
    priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete the ticket subject and description.' });
    return;
  }
  const id = newId('tkt');
  const ref = `ENX-TKT-${crypto.randomInt(2000, 9999)}`;
  await db.prepare(`
    INSERT INTO support_tickets (id, ticket_ref, school_id, user_id, subject, description, category, priority, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')
  `).run(id, ref, req.user!.school_id, req.user!.id, parsed.data.subject, parsed.data.description, parsed.data.category, parsed.data.priority);
  await db.prepare(`INSERT INTO ticket_messages (id, ticket_id, sender_id, message) VALUES (?, ?, ?, ?)`).run(newId('tm'), id, req.user!.id, parsed.data.description);
  res.status(201).json({ ok: true, id, ticketRef: ref });
}));

adminAndAiRouter.get('/tickets/:id/messages', requireAuth, asyncHandler(async (req, res) => {
  const ticket = (await db.prepare('SELECT school_id, user_id FROM support_tickets WHERE id = ?').get(req.params.id)) as { school_id: string | null; user_id: string } | undefined;
  if (!ticket) {
    res.status(404).json({ error: 'Ticket not found.' });
    return;
  }
  if (req.user!.role !== 'global_admin' && ticket.school_id !== req.user!.school_id && ticket.user_id !== req.user!.id) {
    res.status(403).json({ error: 'You do not have permission to view this ticket.' });
    return;
  }
  const msgs = await db.prepare(`
    SELECT m.*, u.full_name as sender_name, u.role as sender_role
    FROM ticket_messages m JOIN users u ON u.id = m.sender_id
    WHERE m.ticket_id = ? ORDER BY m.created_at ASC
  `).all(req.params.id);
  res.json({ messages: msgs });
}));

adminAndAiRouter.post('/tickets/:id/reply', requireAuth, asyncHandler(async (req, res) => {
  const ticket = (await db.prepare('SELECT school_id, user_id FROM support_tickets WHERE id = ?').get(req.params.id)) as { school_id: string | null; user_id: string } | undefined;
  if (!ticket) {
    res.status(404).json({ error: 'Ticket not found.' });
    return;
  }
  if (req.user!.role !== 'global_admin' && ticket.school_id !== req.user!.school_id && ticket.user_id !== req.user!.id) {
    res.status(403).json({ error: 'You do not have permission to reply to this ticket.' });
    return;
  }
  const message = String(req.body?.message || '').trim();
  if (!message) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  await db.prepare(`INSERT INTO ticket_messages (id, ticket_id, sender_id, message) VALUES (?, ?, ?, ?)`).run(newId('tm'), req.params.id, req.user!.id, message);
  const nextStatus = req.body?.status;
  if (nextStatus && ['open', 'in_progress', 'awaiting_response', 'resolved', 'closed'].includes(String(nextStatus))) {
    await db.prepare(`UPDATE support_tickets SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(String(nextStatus), req.params.id);
  } else {
    await db.prepare(`UPDATE support_tickets SET updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  }
  res.json({ ok: true });
}));

// ===== GLOBAL ADMIN MANAGEMENT =====
adminAndAiRouter.get('/global-admin/overview', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const stats = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM schools) as total_schools,
      (SELECT COUNT(*) FROM schools WHERE status = 'active') as active_schools,
      (SELECT COUNT(*) FROM schools WHERE status = 'trial') as trial_schools,
      (SELECT COUNT(*) FROM schools WHERE status = 'suspended') as suspended_schools,
      (SELECT COUNT(*) FROM users WHERE role = 'student') as total_students,
      (SELECT COUNT(*) FROM users WHERE role = 'teacher') as total_teachers,
      (SELECT COUNT(*) FROM users) as total_users,
      (SELECT COUNT(*) FROM subscriptions WHERE subscription_status = 'active') as active_subscriptions,
      (SELECT COUNT(*) FROM subscriptions WHERE subscription_status = 'expired') as expired_subscriptions,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE payment_status = 'successful') as total_revenue,
      (SELECT COUNT(*) FROM payments WHERE payment_status = 'pending') as pending_payments,
      (SELECT COUNT(*) FROM payments WHERE payment_status = 'failed') as failed_payments,
      (SELECT COUNT(*) FROM live_classes WHERE status = 'live') as ongoing_live_classes,
      (SELECT COUNT(*) FROM assessments) as total_assessments,
      (SELECT COALESCE(SUM(size_mb), 0) FROM live_class_recordings) as total_storage_mb,
      (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','in_progress')) as open_tickets,
      (SELECT COUNT(*) FROM ai_requests) as total_ai_requests
  `).get();

  const recentSchools = await db.prepare(`
    SELECT s.*, p.name as plan_name, sub.subscription_status, sub.expiry_date,
           (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'student') as student_count
    FROM schools s
    LEFT JOIN subscriptions sub ON sub.school_id = s.id
    LEFT JOIN subscription_plans p ON p.id = sub.plan_id
    ORDER BY s.created_at DESC LIMIT 10
  `).all();

  const recentAudit = await db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 12').all();

  const revenueSeries = [
    { month: 'Jul', revenue: 1120000, subscriptions: 14 },
    { month: 'Aug', revenue: 1380000, subscriptions: 17 },
    { month: 'Sep', revenue: 1640000, subscriptions: 21 },
    { month: 'Oct', revenue: 1850000, subscriptions: 24 },
    { month: 'Nov', revenue: 2040000, subscriptions: 27 },
    { month: 'Dec', revenue: Number((stats as Record<string, unknown>).total_revenue || 2215000), subscriptions: 31 },
  ];

  res.json({ stats, recentSchools, recentAudit, revenueSeries });
}));

adminAndAiRouter.get('/global-admin/schools', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const schools = await db.prepare(`
    SELECT s.*, p.name as plan_name, sub.plan_id, sub.subscription_status, sub.expiry_date, sub.id as subscription_id,
           (SELECT u.full_name FROM users u WHERE u.school_id = s.id AND u.role = 'school_admin' LIMIT 1) as admin_name,
           (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'student') as student_count,
           (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'teacher') as teacher_count,
           (SELECT COALESCE(SUM(size_mb), 0) FROM live_class_recordings r WHERE r.school_id = s.id) as storage_mb
    FROM schools s
    LEFT JOIN subscriptions sub ON sub.school_id = s.id
    LEFT JOIN subscription_plans p ON p.id = sub.plan_id
    ORDER BY s.created_at DESC
  `).all();
  res.json({ schools });
}));

adminAndAiRouter.patch('/global-admin/schools/:id/status', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || '');
  const reason = String(req.body?.reason || 'Global Admin action');
  if (!['active', 'trial', 'suspended', 'pending_verification'].includes(status)) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  const prev = (await db.prepare('SELECT status FROM schools WHERE id = ?').get(req.params.id)) as { status: string } | undefined;
  if (!prev) {
    res.status(404).json({ error: 'School not found.' });
    return;
  }
  await db.prepare('UPDATE schools SET status = ? WHERE id = ?').run(status, req.params.id);
  await recordAudit(req.user!, `school.${status}`, 'school', req.params.id, prev.status, status, reason, req.params.id);
  res.json({ ok: true });
}));

adminAndAiRouter.post('/global-admin/schools/:id/extend-subscription', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const days = Number(req.body?.days || 30);
  const sub = (await db.prepare('SELECT * FROM subscriptions WHERE school_id = ? ORDER BY created_at DESC LIMIT 1').get(req.params.id)) as { id: string; expiry_date: string } | undefined;
  if (!sub) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }
  const nextExp = new Date(Math.max(Date.now(), new Date(sub.expiry_date).getTime()) + days * 86400_000).toISOString().slice(0, 10);
  await db.prepare(`UPDATE subscriptions SET expiry_date = ?, renewal_date = ?, subscription_status = 'active' WHERE id = ?`).run(nextExp, nextExp, sub.id);
  await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(req.params.id);
  await recordAudit(req.user!, 'subscription.extended', 'subscription', sub.id, sub.expiry_date, nextExp, `Extended by ${days} days`, req.params.id);
  res.json({ ok: true, expiryDate: nextExp });
}));

adminAndAiRouter.get('/global-admin/users', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const users = await db.prepare(`
    SELECT u.id, u.full_name, u.email, u.phone, u.role, u.account_status, u.last_login, u.created_at, s.school_name
    FROM users u LEFT JOIN schools s ON s.id = u.school_id
    ORDER BY u.created_at DESC
  `).all();
  res.json({ users });
}));

adminAndAiRouter.patch('/global-admin/users/:id/status', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || '');
  if (!['active', 'suspended'].includes(status)) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  await db.prepare('UPDATE users SET account_status = ? WHERE id = ?').run(status, req.params.id);
  if (status === 'suspended') {
    await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(req.params.id);
  }
  await recordAudit(req.user!, `user.${status}`, 'user', req.params.id, '', status, 'Global Admin moderation');
  res.json({ ok: true });
}));

adminAndAiRouter.get('/global-admin/plans', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const plans = (await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC`).all()) as Array<Record<string, unknown>>;
  res.json({
    plans: plans.map((p) => {
      let includedFeatures: string[] = [];
      try { includedFeatures = JSON.parse(String(p.included_features || '[]')); } catch { includedFeatures = []; }
      return {
        ...p,
        term_price: Number(p.term_price || Number(p.monthly_price || 0) * 3),
        billing_model: String(p.billing_model || 'per_student'),
        included_features: includedFeatures,
      };
    }),
  });
}));

adminAndAiRouter.post('/global-admin/plans', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).optional().default(''),
    monthlyPrice: z.number().min(0),
    termPrice: z.number().min(0).optional(),
    annualPrice: z.number().min(0).optional(),
    billingModel: z.enum(['per_student', 'flat']).optional().default('per_student'),
    studentLimit: z.number().int().min(1),
    teacherLimit: z.number().int().min(1),
    storageLimitMb: z.number().int().min(100),
    aiQuotaLimit: z.number().int().min(0).default(100),
    includedFeatures: z.array(z.string().trim().min(1)).optional().default([]),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription plan configuration.' });
    return;
  }
  const d = parsed.data;
  const termPrice = d.termPrice ?? d.monthlyPrice * 3;
  const annualPrice = d.annualPrice ?? d.monthlyPrice * 12;
  const id = newId('plan');
  await db.prepare(`
    INSERT INTO subscription_plans (
      id, name, description, monthly_price, term_price, annual_price, billing_model,
      student_limit, teacher_limit, storage_limit, ai_quota_limit, included_features, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, d.name, d.description, d.monthlyPrice, termPrice, annualPrice, d.billingModel, d.studentLimit, d.teacherLimit, d.storageLimitMb, d.aiQuotaLimit, JSON.stringify(d.includedFeatures));
  await recordAudit(req.user!, 'plan.created', 'subscription_plan', id, '', d.name, 'Configured via Global Admin');
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.get('/global-admin/payments', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const payments = await db.prepare(`
    SELECT p.*, s.school_name FROM payments p
    JOIN schools s ON s.id = p.school_id
    ORDER BY p.created_at DESC
  `).all();
  res.json({ payments });
}));

adminAndAiRouter.post('/global-admin/payments/:id/action', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const action = String(req.body?.action || '');
  const pay = (await db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id)) as Record<string, unknown> | undefined;
  if (!pay) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  if (action === 'verify') {
    await db.prepare(`UPDATE payments SET payment_status = 'successful', verified_at = datetime('now') WHERE id = ?`).run(req.params.id);
    if (pay.subscription_id) {
      await db.prepare(`UPDATE subscriptions SET payment_status = 'paid', subscription_status = 'active' WHERE id = ?`).run(String(pay.subscription_id));
      await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(String(pay.school_id));
    }
    await recordAudit(req.user!, 'payment.verified', 'payment', req.params.id, String(pay.payment_status), 'successful', 'Verified by Global Admin', String(pay.school_id));
  } else if (action === 'refund') {
    await db.prepare(`UPDATE payments SET payment_status = 'refunded' WHERE id = ?`).run(req.params.id);
    await recordAudit(req.user!, 'payment.refunded', 'payment', req.params.id, String(pay.payment_status), 'refunded', String(req.body?.reason || 'Authorized refund'), String(pay.school_id));
  } else {
    res.status(400).json({ error: 'Invalid payment action.' });
    return;
  }
  res.json({ ok: true });
}));

adminAndAiRouter.get('/global-admin/webhooks', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const events = await db.prepare(`
    SELECT id, provider_event_id, transaction_reference, event_type, status, attempt_count, last_error, processed_at, created_at
    FROM webhook_events ORDER BY created_at DESC LIMIT 100
  `).all();
  res.json({ events });
}));

adminAndAiRouter.post('/global-admin/webhooks/:id/retry', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const evt = (await db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(req.params.id)) as Record<string, unknown> | undefined;
  if (!evt) {
    res.status(404).json({ error: 'Webhook event not found.' });
    return;
  }
  const pay = (await db.prepare('SELECT * FROM payments WHERE transaction_reference = ?').get(String(evt.transaction_reference))) as Record<string, unknown> | undefined;
  if (!pay) {
    await db.prepare(`UPDATE webhook_events SET attempt_count = attempt_count + 1, status = 'failed', last_error = 'Transaction not found' WHERE id = ?`).run(String(evt.id));
    res.status(404).json({ error: 'Linked payment transaction not found.' });
    return;
  }
  await settlePaymentRecord(pay, String(evt.event_type || 'successful'));
  await db.prepare(`UPDATE webhook_events SET attempt_count = attempt_count + 1, status = 'processed', last_error = '', processed_at = datetime('now') WHERE id = ?`).run(String(evt.id));
  await recordAudit(req.user!, 'webhook.retried', 'webhook_event', String(evt.id), String(evt.status), 'processed', 'Manual Global Admin retry', String(pay.school_id));
  res.json({ ok: true, message: 'Webhook event reprocessed successfully.' });
}));

adminAndAiRouter.get('/global-admin/promotions', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  res.json({ promotions: await db.prepare('SELECT * FROM promotions ORDER BY created_at DESC').all() });
}));

adminAndAiRouter.post('/global-admin/promotions', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2),
    code: z.string().trim().min(3).max(30),
    discountType: z.enum(['percentage', 'fixed']),
    discountValue: z.number().positive(),
    startDate: z.string(),
    expiryDate: z.string(),
    usageLimit: z.number().int().min(1).default(100),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Complete all promotion fields.' });
    return;
  }
  const id = newId('prm');
  await db.prepare(`
    INSERT INTO promotions (id, name, code, discount_type, discount_value, start_date, expiry_date, usage_limit, status)
    VALUES (?, ?, UPPER(?), ?, ?, ?, ?, ?, 'active')
  `).run(id, parsed.data.name, parsed.data.code, parsed.data.discountType, parsed.data.discountValue, parsed.data.startDate, parsed.data.expiryDate, parsed.data.usageLimit);
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.get('/global-admin/feature-flags', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  res.json({ flags: await db.prepare('SELECT * FROM feature_flags ORDER BY feature_name ASC').all() });
}));

adminAndAiRouter.patch('/global-admin/feature-flags/:id', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const scope = String(req.body?.scope || 'all');
  await db.prepare(`UPDATE feature_flags SET enabled = ?, scope = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).run(enabled, scope, req.user!.id, req.params.id);
  await recordAudit(req.user!, 'feature_flag.updated', 'feature_flag', req.params.id, '', enabled ? `enabled (${scope})` : 'disabled', 'Backend flag toggled');
  res.json({ ok: true });
}));

adminAndAiRouter.get('/global-admin/notifications', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  res.json({ notifications: await db.prepare('SELECT * FROM platform_notifications ORDER BY created_at DESC').all() });
}));

adminAndAiRouter.post('/global-admin/notifications', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const { title, message, notificationType, recipientType, deliveryChannel } = req.body || {};
  if (!title || !message) {
    res.status(400).json({ error: 'Title and message are required.' });
    return;
  }
  const id = newId('pnf');
  await db.prepare(`
    INSERT INTO platform_notifications (id, title, message, notification_type, recipient_type, delivery_channel, status, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))
  `).run(id, String(title), String(message), String(notificationType || 'announcement'), String(recipientType || 'all_schools'), String(deliveryChannel || 'in_app'));
  const users = (await db.prepare('SELECT id, school_id FROM users').all()) as Array<{ id: string; school_id: string | null }>;
  for (const u of users) {
    await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message) VALUES (?, ?, ?, 'platform', ?, ?)`).run(newId('ntf'), u.school_id, u.id, String(title), String(message));
  }
  res.status(201).json({ ok: true, id });
}));

adminAndAiRouter.get('/global-admin/audit-logs', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  res.json({ logs: await db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200').all() });
}));

adminAndAiRouter.get('/global-admin/admin-roles', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  res.json({ roles: await db.prepare('SELECT * FROM admin_roles ORDER BY role_name ASC').all() });
}));

adminAndAiRouter.get('/global-admin/settings', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const rows = (await db.prepare('SELECT key, value FROM platform_settings').all()) as Array<{ key: string; value: string }>;
  res.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}));

adminAndAiRouter.put('/global-admin/settings', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  const entries = Object.entries(req.body || {});
  const upsert = db.prepare(`INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`);
  for (const [k, v] of entries) {
    if (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') {
      await upsert.run(k, String(v));
    }
  }
  await recordAudit(req.user!, 'platform.settings_updated', 'platform_settings', 'global', '', 'Updated settings', 'Global Admin save');
  res.json({ ok: true });
}));

adminAndAiRouter.get('/global-admin/system-health', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const activeSessionsRow = (await db.prepare(`SELECT COUNT(*) as c FROM sessions WHERE revoked_at IS NULL AND datetime(expires_at) > datetime('now')`).get()) as { c: number } | undefined;
  const enquiriesCountRow = (await db.prepare('SELECT COUNT(*) as c FROM contact_enquiries').get()) as { c: number } | undefined;
  const enquiries = await db.prepare('SELECT * FROM contact_enquiries ORDER BY created_at DESC LIMIT 20').all();
  const aiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  res.json({
    services: [
      { name: 'Web Application', status: 'Operational' },
      { name: 'Backend API Server', status: 'Operational' },
      { name: isRemoteDb ? 'Turso / libSQL Cloud Database' : 'Local SQLite (libSQL)', status: 'Operational' },
      { name: 'Authentication & Sessions', status: 'Operational' },
      { name: 'Serverless Real-Time Sync (REST)', status: 'Operational' },
      { name: 'Assessment Engine', status: 'Operational' },
      { name: 'Centralized AI Engine (Gemini)', status: aiConfigured ? 'Operational' : 'Unavailable' },
      { name: 'Payment Webhook Processor', status: process.env.PAYMENT_WEBHOOK_SECRET ? 'Operational' : 'Maintenance' },
    ],
    activeSessions: Number(activeSessionsRow?.c || 0),
    enquiriesCount: Number(enquiriesCountRow?.c || 0),
    enquiries,
  });
}));

adminAndAiRouter.post('/global-admin/sessions/revoke-all', requireAuth, requireRole('global_admin'), asyncHandler(async (req, res) => {
  await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id != ? AND revoked_at IS NULL`).run(req.user!.id);
  await recordAudit(req.user!, 'security.sessions_revoked', 'sessions', 'all', '', 'revoked', 'Emergency session revocation');
  res.json({ ok: true, message: 'All other active sessions have been revoked.' });
}));

// ===== CENTRALIZED AI ROUTES =====
adminAndAiRouter.post('/ai/chat', requireAuth, rateLimit('ai_chat', 20, 60_000), asyncHandler(async (req, res) => {
  const schema = z.object({
    message: z.string().trim().min(1).max(3000),
    module: z.string().trim().max(80).default('dashboard'),
    conversationId: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid message.' });
    return;
  }
  const ctx = await buildAuthorizedContext(req.user!, parsed.data.module);
  const sys = `You are the EduNexa AI Assistant operating inside an integrated multi-tenant educational platform. Be clear, concise, structured, and helpful.\nAuthorized Context:\n${ctx}`;
  const result = await runCentralAi({
    user: req.user!,
    module: parsed.data.module,
    requestType: 'assistant_chat',
    prompt: parsed.data.message,
    systemInstruction: sys,
    conversationId: parsed.data.conversationId,
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ reply: result.text, conversationId: result.conversationId, quota: await getOrCheckQuota(req.user!.school_id) });
}));

adminAndAiRouter.get('/ai/conversations', requireAuth, asyncHandler(async (req, res) => {
  const convs = await db.prepare(`
    SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20
  `).all(req.user!.id);
  res.json({ conversations: convs });
}));

adminAndAiRouter.get('/ai/conversations/:id/messages', requireAuth, asyncHandler(async (req, res) => {
  const conv = await db.prepare('SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const messages = await db.prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC').all(req.params.id);
  res.json({ messages });
}));

adminAndAiRouter.post('/ai/generate-questions', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    subject: z.string().min(2),
    topic: z.string().min(2),
    classLevel: z.string().default('SS2'),
    count: z.number().int().min(1).max(10).default(5),
    difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
    questionType: z.enum(['mcq', 'true_false', 'short_answer', 'essay']).default('mcq'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide valid subject and topic.' });
    return;
  }
  const d = parsed.data;
  const result = await runCentralAi({
    user: req.user!,
    module: 'examinations',
    requestType: 'generate_questions',
    prompt: `Generate ${d.count} ${d.difficulty} ${d.questionType} questions on "${d.topic}" for ${d.subject} (${d.classLevel}). Provide accurate options, correct answer, explanation, and marks.`,
    systemInstruction: 'You are an expert curriculum assessment designer. Return strictly valid JSON matching the schema.',
    jsonSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question_text: { type: 'string' },
              question_type: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              correct_answer: { type: 'string' },
              explanation: { type: 'string' },
              marks: { type: 'number' },
              difficulty: { type: 'string' },
            },
            required: ['question_text', 'question_type', 'correct_answer', 'marks'],
          },
        },
      },
      required: ['questions'],
    },
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ draft: true, data: result.json });
}));

adminAndAiRouter.post('/ai/suggest-grade', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    questionOrTitle: z.string().min(3),
    studentResponse: z.string().min(2),
    maxMarks: z.number().positive(),
    rubricHint: z.string().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide the student response and maximum marks.' });
    return;
  }
  const d = parsed.data;
  const result = await runCentralAi({
    user: req.user!,
    module: 'grading',
    requestType: 'suggest_grade',
    prompt: `Question/Assignment: ${d.questionOrTitle}\nMax marks: ${d.maxMarks}\nRubric: ${d.rubricHint}\nStudent response: ${d.studentResponse}`,
    systemInstruction: 'Suggest a fair partial mark and constructive feedback highlighting what was covered and what was omitted. Human teacher will approve.',
    jsonSchema: {
      type: 'object',
      properties: {
        suggested_marks: { type: 'number' },
        feedback: { type: 'string' },
        missing_points: { type: 'array', items: { type: 'string' } },
      },
      required: ['suggested_marks', 'feedback'],
    },
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ humanInTheLoop: true, suggestion: result.json });
}));

adminAndAiRouter.get('/ai/admin-overview', requireAuth, requireRole('global_admin'), asyncHandler(async (_req, res) => {
  const totals = await db.prepare(`
    SELECT
      COUNT(*) as total_requests,
      COUNT(DISTINCT user_id) as active_ai_users,
      COALESCE(SUM(estimated_cost), 0) as total_cost,
      COALESCE(AVG(latency_ms), 0) as avg_latency_ms,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_requests
    FROM ai_requests
  `).get();
  const byRole = await db.prepare(`
    SELECT u.role, COUNT(*) as count FROM ai_requests r JOIN users u ON u.id = r.user_id GROUP BY u.role
  `).all();
  const quotas = await db.prepare(`
    SELECT l.*, s.school_name, p.name as plan_name
    FROM ai_usage_limits l
    JOIN schools s ON s.id = l.school_id
    LEFT JOIN subscription_plans p ON p.id = l.subscription_plan_id
  `).all();
  const recentLogs = await db.prepare('SELECT * FROM ai_audit_logs ORDER BY created_at DESC LIMIT 30').all();
  res.json({ totals, byRole, quotas, recentLogs });
}));
