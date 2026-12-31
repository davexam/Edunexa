import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, newId } from '../db.ts';
import { asyncHandler, isFeatureEnabledForSchool, requireAuth, requireRole, recordAudit } from '../auth.ts';
import { canAccessChatRoom, getLiveRoster, pushUserNotification } from '../ws.ts';

export const academicsRouter = Router();

// ===== COURSES & LESSONS =====
academicsRouter.get('/courses', requireAuth, asyncHandler(async (req, res) => {
  const u = req.user!;
  if (u.role === 'student') {
    const courses = await db.prepare(`
      SELECT c.*, u.full_name as teacher_name, u.email as teacher_email,
             e.progress_percent, e.last_lesson_id,
             (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) as lesson_count,
             (SELECT COUNT(*) FROM learning_materials m WHERE m.course_id = c.id AND m.moderation_status = 'approved') as material_count
      FROM course_enrollments e
      JOIN courses c ON c.id = e.course_id
      LEFT JOIN users u ON u.id = c.teacher_id
      WHERE e.student_id = ? AND c.school_id = ?
      ORDER BY c.title ASC
    `).all(u.id, u.school_id);
    res.json({ courses });
    return;
  }
  if (u.role === 'teacher') {
    const courses = await db.prepare(`
      SELECT c.*, u.full_name as teacher_name,
             cl.name as class_name,
             (SELECT COUNT(*) FROM course_enrollments e WHERE e.course_id = c.id) as student_count,
             (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) as lesson_count
      FROM courses c
      LEFT JOIN users u ON u.id = c.teacher_id
      LEFT JOIN classes cl ON cl.id = c.class_id
      WHERE c.school_id = ? AND c.teacher_id = ?
      ORDER BY c.created_at DESC
    `).all(u.school_id, u.id);
    res.json({ courses });
    return;
  }
  if (u.role === 'school_admin') {
    const courses = await db.prepare(`
      SELECT c.*, u.full_name as teacher_name, cl.name as class_name,
             (SELECT COUNT(*) FROM course_enrollments e WHERE e.course_id = c.id) as student_count,
             (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) as lesson_count
      FROM courses c
      LEFT JOIN users u ON u.id = c.teacher_id
      LEFT JOIN classes cl ON cl.id = c.class_id
      WHERE c.school_id = ?
      ORDER BY c.created_at DESC
    `).all(u.school_id);
    res.json({ courses });
    return;
  }
  const courses = await db.prepare(`SELECT c.*, s.school_name, u.full_name as teacher_name FROM courses c LEFT JOIN schools s ON s.id = c.school_id LEFT JOIN users u ON u.id = c.teacher_id`).all();
  res.json({ courses });
}));

academicsRouter.get('/courses/:id', requireAuth, asyncHandler(async (req, res) => {
  const course = (await db.prepare(`
    SELECT c.*, u.full_name as teacher_name, u.email as teacher_email, u.phone as teacher_phone, cl.name as class_name
    FROM courses c
    LEFT JOIN users u ON u.id = c.teacher_id
    LEFT JOIN classes cl ON cl.id = c.class_id
    WHERE c.id = ?
  `).get(req.params.id)) as Record<string, unknown> | undefined;

  if (!course || (req.user!.role !== 'global_admin' && course.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Course not found.' });
    return;
  }
  const lessons = await db.prepare(`
    SELECT l.*, lp.last_position_seconds, lp.completed
    FROM lessons l
    LEFT JOIN lecture_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
    WHERE l.course_id = ?
    ORDER BY l.sort_order ASC
  `).all(req.user!.id, req.params.id);
  const materials = await db.prepare(`SELECT * FROM learning_materials WHERE course_id = ? ORDER BY created_at DESC`).all(req.params.id);
  const assignments = await db.prepare(`SELECT id, title, deadline, total_marks, status FROM assignments WHERE course_id = ? ORDER BY deadline ASC`).all(req.params.id);
  const assessments = await db.prepare(`SELECT id, title, assessment_type, start_time, end_time, duration_minutes, total_marks, status FROM assessments WHERE course_id = ? ORDER BY start_time ASC`).all(req.params.id);
  const announcements = await db.prepare(`SELECT a.*, u.full_name as author_name FROM announcements a JOIN users u ON u.id = a.author_id WHERE a.course_id = ? ORDER BY a.created_at DESC`).all(req.params.id);
  res.json({ course, lessons, materials, assignments, assessments, announcements });
}));

academicsRouter.post('/courses', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    title: z.string().trim().min(2).max(120),
    code: z.string().trim().min(2).max(30),
    description: z.string().trim().max(1000).optional().default(''),
    syllabus: z.string().trim().max(2000).optional().default(''),
    classId: z.string().trim().optional().nullable(),
    teacherId: z.string().trim().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Course title and code are required.' });
    return;
  }
  const id = newId('crs');
  const teacherId = req.user!.role === 'teacher' ? req.user!.id : parsed.data.teacherId || req.user!.id;
  await db.prepare(`
    INSERT INTO courses (id, school_id, class_id, teacher_id, title, code, description, syllabus, thumbnail_url, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active')
  `).run(id, req.user!.school_id, parsed.data.classId || null, teacherId, parsed.data.title, parsed.data.code, parsed.data.description, parsed.data.syllabus);

  if (parsed.data.classId) {
    const students = (await db.prepare('SELECT id FROM users WHERE school_id = ? AND class_id = ? AND role = ?').all(req.user!.school_id, parsed.data.classId, 'student')) as Array<{ id: string }>;
    for (const s of students) {
      await db.prepare('INSERT OR IGNORE INTO course_enrollments (id, school_id, course_id, student_id) VALUES (?, ?, ?, ?)').run(newId('enr'), req.user!.school_id, id, s.id);
    }
  }
  await recordAudit(req.user!, 'course.created', 'course', id, '', parsed.data.title, 'Course added');
  res.status(201).json({ ok: true, id });
}));

academicsRouter.post('/courses/:id/lessons', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const course = (await db.prepare('SELECT school_id FROM courses WHERE id = ?').get(req.params.id)) as { school_id: string } | undefined;
  if (!course || course.school_id !== req.user!.school_id) {
    res.status(404).json({ error: 'Course not found.' });
    return;
  }
  const schema = z.object({
    topicName: z.string().trim().min(1).max(100),
    title: z.string().trim().min(2).max(160),
    content: z.string().trim().max(5000).optional().default(''),
    durationSeconds: z.number().int().min(0).max(36000).optional().default(1800),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Lesson title and topic are required.' });
    return;
  }
  const id = newId('les');
  const maxRow = (await db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM lessons WHERE course_id = ?').get(req.params.id)) as { m: number } | undefined;
  const maxOrder = Number(maxRow?.m || 0);
  await db.prepare(`INSERT INTO lessons (id, school_id, course_id, topic_name, title, content, duration_seconds, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, req.user!.school_id, req.params.id, parsed.data.topicName, parsed.data.title, parsed.data.content, parsed.data.durationSeconds, maxOrder + 1
  );
  res.status(201).json({ ok: true, id });
}));

academicsRouter.post('/progress/save', requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    lessonId: z.string().optional().nullable(),
    recordingId: z.string().optional().nullable(),
    lastPositionSeconds: z.number().min(0),
    durationSeconds: z.number().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid progress payload.' });
    return;
  }
  const { lessonId, recordingId, lastPositionSeconds, durationSeconds } = parsed.data;
  const completed = lastPositionSeconds / durationSeconds >= 0.9 ? 1 : 0;

  if (lessonId) {
    const existing = (await db.prepare('SELECT id FROM lecture_progress WHERE user_id = ? AND lesson_id = ?').get(req.user!.id, lessonId)) as { id: string } | undefined;
    if (existing) {
      await db.prepare(`UPDATE lecture_progress SET last_position_seconds = ?, duration_seconds = ?, completed = ?, updated_at = datetime('now') WHERE id = ?`).run(Math.round(lastPositionSeconds), Math.round(durationSeconds), completed, existing.id);
    } else {
      await db.prepare(`INSERT INTO lecture_progress (id, school_id, user_id, lesson_id, last_position_seconds, duration_seconds, completed) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(newId('lp'), req.user!.school_id, req.user!.id, lessonId, Math.round(lastPositionSeconds), Math.round(durationSeconds), completed);
    }
  } else if (recordingId) {
    const existing = (await db.prepare('SELECT id FROM lecture_progress WHERE user_id = ? AND recording_id = ?').get(req.user!.id, recordingId)) as { id: string } | undefined;
    if (existing) {
      await db.prepare(`UPDATE lecture_progress SET last_position_seconds = ?, duration_seconds = ?, completed = ?, updated_at = datetime('now') WHERE id = ?`).run(Math.round(lastPositionSeconds), Math.round(durationSeconds), completed, existing.id);
    } else {
      await db.prepare(`INSERT INTO lecture_progress (id, school_id, user_id, recording_id, last_position_seconds, duration_seconds, completed) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(newId('lp'), req.user!.school_id, req.user!.id, recordingId, Math.round(lastPositionSeconds), Math.round(durationSeconds), completed);
    }
  }
  res.json({ ok: true, completed: Boolean(completed) });
}));

// ===== LEARNING MATERIALS =====
academicsRouter.get('/materials', requireAuth, asyncHandler(async (req, res) => {
  const courseId = req.query.courseId ? String(req.query.courseId) : null;
  const search = req.query.search ? `%${String(req.query.search).toLowerCase()}%` : null;
  let sql = `
    SELECT m.*, c.title as course_title, c.code as course_code, u.full_name as uploaded_by_name
    FROM learning_materials m
    JOIN courses c ON c.id = m.course_id
    LEFT JOIN users u ON u.id = m.uploaded_by
    WHERE m.school_id = ?
  `;
  const params: Array<string | number | null> = [req.user!.school_id];
  if (courseId) {
    sql += ' AND m.course_id = ?';
    params.push(courseId);
  }
  if (search) {
    sql += ' AND (LOWER(m.title) LIKE ? OR LOWER(m.description) LIKE ?)';
    params.push(search, search);
  }
  if (req.user!.role === 'student') {
    sql += ` AND m.moderation_status = 'approved'`;
  }
  sql += ' ORDER BY m.created_at DESC';
  const materials = await db.prepare(sql).all(...params);
  res.json({ materials });
}));

academicsRouter.post('/materials', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    courseId: z.string().min(1),
    title: z.string().trim().min(2).max(150),
    description: z.string().trim().max(1000).optional().default(''),
    fileType: z.enum(['PDF', 'DOC', 'DOCX', 'PPT', 'PPTX', 'IMAGE', 'AUDIO', 'VIDEO']),
    fileUrl: z.string().trim().min(1).max(500),
    fileSizeKb: z.number().int().min(1).max(500000).optional().default(1024),
    allowDownload: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required material fields.' });
    return;
  }
  const id = newId('mat');
  await db.prepare(`
    INSERT INTO learning_materials (id, school_id, course_id, uploaded_by, title, description, file_type, file_size_kb, file_url, allow_download, moderation_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved')
  `).run(id, req.user!.school_id, parsed.data.courseId, req.user!.id, parsed.data.title, parsed.data.description, parsed.data.fileType, parsed.data.fileSizeKb, parsed.data.fileUrl, parsed.data.allowDownload ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));

academicsRouter.get('/materials/:id/download', requireAuth, asyncHandler(async (req, res) => {
  const mat = (await db.prepare('SELECT * FROM learning_materials WHERE id = ?').get(req.params.id)) as Record<string, unknown> | undefined;
  if (!mat || (req.user!.role !== 'global_admin' && mat.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Material not found.' });
    return;
  }
  if (req.user!.role === 'student' && Number(mat.allow_download) !== 1) {
    res.status(403).json({ error: 'Downloads are disabled for this material by your institution.' });
    return;
  }
  res.json({ ok: true, title: mat.title, fileType: mat.file_type, content: `EduNexa Verified Learning Material\nTitle: ${mat.title}\nType: ${mat.file_type}\nDescription: ${mat.description}\n` });
}));

academicsRouter.patch('/materials/:id/moderate', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || 'approved');
  if (!['approved', 'rejected', 'archived'].includes(status)) {
    res.status(400).json({ error: 'Invalid moderation status.' });
    return;
  }
  await db.prepare('UPDATE learning_materials SET moderation_status = ? WHERE id = ? AND school_id = ?').run(status, req.params.id, req.user!.school_id);
  res.json({ ok: true });
}));

// ===== RECORDED LECTURES =====
academicsRouter.get('/recordings', requireAuth, asyncHandler(async (req, res) => {
  if (!(await isFeatureEnabledForSchool('recording_library', req.user!.school_id)) && req.user!.role !== 'global_admin') {
    res.json({ recordings: [], featureDisabled: true });
    return;
  }
  const recs = await db.prepare(`
    SELECT r.*, c.title as course_title, u.full_name as teacher_name,
           COALESCE(lp.last_position_seconds, 0) as last_position_seconds,
           COALESCE(lp.completed, 0) as completed
    FROM live_class_recordings r
    JOIN courses c ON c.id = r.course_id
    LEFT JOIN users u ON u.id = r.teacher_id
    LEFT JOIN lecture_progress lp ON lp.recording_id = r.id AND lp.user_id = ?
    WHERE r.school_id = ? ${req.user!.role === 'student' ? 'AND r.is_published = 1' : ''}
    ORDER BY r.created_at DESC
  `).all(req.user!.id, req.user!.school_id);
  res.json({ recordings: recs });
}));

academicsRouter.post('/recordings', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    courseId: z.string().min(1),
    title: z.string().trim().min(2).max(160),
    duration: z.number().int().min(60).max(36000).optional().default(1800),
    allowDownload: z.boolean().optional().default(false),
    isPublished: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Course and lecture title are required.' });
    return;
  }
  const id = newId('rec');
  await db.prepare(`
    INSERT INTO live_class_recordings (id, school_id, course_id, teacher_id, title, storage_url, duration, allow_download, is_published, size_mb)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 180.0)
  `).run(id, req.user!.school_id, parsed.data.courseId, req.user!.id, parsed.data.title, `#recording-${id}`, parsed.data.duration, parsed.data.allowDownload ? 1 : 0, parsed.data.isPublished ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));

academicsRouter.patch('/recordings/:id', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const isPublished = req.body?.isPublished ? 1 : 0;
  await db.prepare('UPDATE live_class_recordings SET is_published = ? WHERE id = ? AND school_id = ?').run(isPublished, req.params.id, req.user!.school_id);
  res.json({ ok: true });
}));

// ===== LIVE CLASSES (Serverless REST Sync) =====
academicsRouter.get('/live-classes', requireAuth, asyncHandler(async (req, res) => {
  const u = req.user!;
  if (u.role === 'global_admin') {
    const rows = await db.prepare(`
      SELECT lc.*, s.school_name, c.title as course_title, u.full_name as teacher_name,
             (SELECT COUNT(*) FROM live_class_participants p WHERE p.live_class_id = lc.id AND p.connection_status = 'connected') as active_participants
      FROM live_classes lc
      JOIN schools s ON s.id = lc.school_id
      JOIN courses c ON c.id = lc.course_id
      JOIN users u ON u.id = lc.teacher_id
      ORDER BY lc.scheduled_start DESC
    `).all();
    res.json({ liveClasses: rows });
    return;
  }
  const rows = await db.prepare(`
    SELECT lc.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name,
           (SELECT id FROM chat_rooms cr WHERE cr.live_class_id = lc.id LIMIT 1) as chat_room_id,
           (SELECT COUNT(*) FROM live_class_participants p WHERE p.live_class_id = lc.id) as participant_count
    FROM live_classes lc
    JOIN courses c ON c.id = lc.course_id
    JOIN users u ON u.id = lc.teacher_id
    WHERE lc.school_id = ?
    ORDER BY CASE lc.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, lc.scheduled_start ASC
  `).all(u.school_id);
  res.json({ liveClasses: rows });
}));

academicsRouter.post('/live-classes', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    courseId: z.string().min(1),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().max(1000).optional().default(''),
    scheduledStart: z.string().min(10),
    durationMinutes: z.number().int().min(15).max(300).optional().default(60),
    recordingEnabled: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required live class fields.' });
    return;
  }
  const school = (await db.prepare('SELECT timezone FROM schools WHERE id = ?').get(req.user!.school_id)) as { timezone: string } | undefined;
  const startMs = new Date(parsed.data.scheduledStart).getTime();
  if (Number.isNaN(startMs)) {
    res.status(400).json({ error: 'Invalid start date/time.' });
    return;
  }
  const endIso = new Date(startMs + parsed.data.durationMinutes * 60_000).toISOString();
  const id = newId('lc');
  await db.prepare(`
    INSERT INTO live_classes (id, school_id, course_id, teacher_id, title, description, scheduled_start, scheduled_end, status, recording_enabled, timezone)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)
  `).run(id, req.user!.school_id, parsed.data.courseId, req.user!.id, parsed.data.title, parsed.data.description, new Date(startMs).toISOString(), endIso, parsed.data.recordingEnabled ? 1 : 0, school?.timezone || 'Africa/Lagos');

  const roomId = newId('rm');
  await db.prepare(`
    INSERT INTO chat_rooms (id, school_id, room_name, room_type, course_id, live_class_id, created_by)
    VALUES (?, ?, ?, 'live_class', ?, ?, ?)
  `).run(roomId, req.user!.school_id, `${parsed.data.title} Chat`, parsed.data.courseId, id, req.user!.id);
  await db.prepare(`INSERT INTO chat_room_members (id, room_id, user_id, role) VALUES (?, ?, ?, 'moderator')`).run(newId('crm'), roomId, req.user!.id);

  const enrolled = (await db.prepare('SELECT student_id FROM course_enrollments WHERE course_id = ?').all(parsed.data.courseId)) as Array<{ student_id: string }>;
  for (const e of enrolled) {
    const nId = newId('ntf');
    const title = 'New Live Class Scheduled';
    const msg = `${req.user!.full_name} scheduled "${parsed.data.title}".`;
    await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'live_class', ?, ?, 'live_classes')`).run(nId, req.user!.school_id, e.student_id, title, msg);
    pushUserNotification(e.student_id, { id: nId, title, message: msg, category: 'live_class', link_section: 'live_classes', is_read: 0 });
  }
  res.status(201).json({ ok: true, id, chatRoomId: roomId });
}));

academicsRouter.post('/live-classes/:id/join-token', requireAuth, asyncHandler(async (req, res) => {
  const lc = (await db.prepare(`
    SELECT lc.*, c.title as course_title, u.full_name as teacher_name,
           (SELECT id FROM chat_rooms cr WHERE cr.live_class_id = lc.id LIMIT 1) as chat_room_id
    FROM live_classes lc
    JOIN courses c ON c.id = lc.course_id
    JOIN users u ON u.id = lc.teacher_id
    WHERE lc.id = ?
  `).get(req.params.id)) as Record<string, unknown> | undefined;

  if (!lc) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  if (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id) {
    res.status(403).json({ error: 'You do not have permission to join this classroom.' });
    return;
  }
  if (lc.status === 'ended') {
    res.status(409).json({ error: 'This live class has ended.' });
    return;
  }
  if (req.user!.role === 'student' && lc.status === 'scheduled') {
    res.status(403).json({ error: 'This class has not started yet. Please wait for your teacher.' });
    return;
  }
  if (req.user!.role === 'student' && Number(lc.is_locked) === 1) {
    res.status(403).json({ error: 'This classroom is currently locked by the teacher.' });
    return;
  }

  const joinToken = crypto.randomBytes(24).toString('base64url');
  res.json({
    ok: true,
    joinToken,
    expiresInSeconds: 3600,
    liveClass: lc,
  });
}));

academicsRouter.post('/live-classes/:id/join', requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare(`
    SELECT lc.*, c.title as course_title, u.full_name as teacher_name,
           (SELECT id FROM chat_rooms cr WHERE cr.live_class_id = lc.id LIMIT 1) as chat_room_id
    FROM live_classes lc
    JOIN courses c ON c.id = lc.course_id
    JOIN users u ON u.id = lc.teacher_id
    WHERE lc.id = ?
  `).get(liveClassId)) as Record<string, unknown> | undefined;

  if (!lc) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  if (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id) {
    res.status(403).json({ error: 'You do not have permission to join this classroom.' });
    return;
  }
  if (lc.status === 'ended') {
    res.status(409).json({ error: 'This live class has ended.' });
    return;
  }
  if (req.user!.role === 'student' && lc.status === 'scheduled') {
    res.status(403).json({ error: 'This class has not started yet. Please wait for your teacher.' });
    return;
  }
  if (req.user!.role === 'student' && Number(lc.is_locked) === 1) {
    res.status(403).json({ error: 'This classroom is currently locked by the teacher.' });
    return;
  }

  const existingRow = (await db.prepare('SELECT id, rejoin_count, connection_status FROM live_class_participants WHERE live_class_id = ? AND user_id = ?').get(liveClassId, req.user!.id)) as
    | { id: string; rejoin_count: number; connection_status: string }
    | undefined;

  if (existingRow && existingRow.connection_status === 'removed' && req.user!.role === 'student') {
    res.status(403).json({ error: 'You have been removed from this classroom by the moderator.' });
    return;
  }

  let participantId: string;
  if (existingRow) {
    participantId = existingRow.id;
    await db.prepare(`
      UPDATE live_class_participants
      SET connection_status = 'connected', rejoin_count = ?, last_seen_at = datetime('now')
      WHERE id = ?
    `).run(Number(existingRow.rejoin_count || 0) + 1, participantId);
  } else {
    participantId = newId('lcp');
    await db.prepare(`
      INSERT INTO live_class_participants (id, live_class_id, user_id, joined_at, last_seen_at, connection_status, attendance_duration)
      VALUES (?, ?, ?, datetime('now'), datetime('now'), 'connected', 0)
    `).run(participantId, liveClassId, req.user!.id);
  }

  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, participantId, liveClass: lc, participants });
}));

function computeServerElapsedSeconds(lastSeenAt: unknown): number {
  if (!lastSeenAt) return 0;
  const raw = String(lastSeenAt);
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const lastMs = new Date(iso).getTime();
  if (Number.isNaN(lastMs)) return 0;
  return Math.max(0, Math.min(60, Math.round((Date.now() - lastMs) / 1000)));
}

academicsRouter.post('/live-classes/:id/heartbeat', requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare('SELECT * FROM live_classes WHERE id = ?').get(liveClassId)) as Record<string, unknown> | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }

  const row = (await db.prepare('SELECT id, attendance_duration, last_seen_at, connection_status, is_muted FROM live_class_participants WHERE live_class_id = ? AND user_id = ?').get(liveClassId, req.user!.id)) as
    | { id: string; attendance_duration: number; last_seen_at: string | null; connection_status: string; is_muted: number }
    | undefined;

  if (row && row.connection_status !== 'removed') {
    const deltaSec = computeServerElapsedSeconds(row.last_seen_at);
    const nextDuration = Number(row.attendance_duration || 0) + deltaSec;
    await db.prepare(`
      UPDATE live_class_participants
      SET attendance_duration = ?, last_seen_at = datetime('now'), connection_status = 'connected'
      WHERE id = ?
    `).run(nextDuration, row.id);
  }

  const participants = await getLiveRoster(liveClassId);
  res.json({
    ok: true,
    liveClass: lc,
    participants,
    removed: row?.connection_status === 'removed',
  });
}));

academicsRouter.post('/live-classes/:id/leave', requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare('SELECT school_id FROM live_classes WHERE id = ?').get(liveClassId)) as { school_id: string } | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.json({ ok: true });
    return;
  }
  const row = (await db.prepare('SELECT id, attendance_duration, last_seen_at, connection_status FROM live_class_participants WHERE live_class_id = ? AND user_id = ?').get(liveClassId, req.user!.id)) as
    | { id: string; attendance_duration: number; last_seen_at: string | null; connection_status: string }
    | undefined;
  if (row && row.connection_status !== 'removed') {
    const deltaSec = computeServerElapsedSeconds(row.last_seen_at);
    const nextDuration = Number(row.attendance_duration || 0) + deltaSec;
    await db.prepare(`
      UPDATE live_class_participants
      SET left_at = datetime('now'), last_seen_at = datetime('now'), connection_status = 'disconnected', attendance_duration = ?
      WHERE id = ?
    `).run(nextDuration, row.id);
  }
  res.json({ ok: true });
}));

academicsRouter.get('/live-classes/:id/state', requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare('SELECT * FROM live_classes WHERE id = ?').get(liveClassId)) as Record<string, unknown> | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  const participants = await getLiveRoster(liveClassId);
  const mine = (participants as Array<Record<string, unknown>>).find((p) => String(p.user_id) === req.user!.id);
  res.json({
    ok: true,
    liveClass: lc,
    participants,
    removed: mine?.connection_status === 'removed',
  });
}));

academicsRouter.post('/live-classes/:id/hand', requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare('SELECT school_id FROM live_classes WHERE id = ?').get(liveClassId)) as { school_id: string } | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  const raised = req.body?.raised ? 1 : 0;
  await db.prepare('UPDATE live_class_participants SET hand_raised = ? WHERE live_class_id = ? AND user_id = ?').run(raised, liveClassId, req.user!.id);
  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, participants });
}));

academicsRouter.post('/live-classes/:id/moderate', requireAuth, requireRole('teacher', 'school_admin', 'global_admin'), asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = (await db.prepare('SELECT * FROM live_classes WHERE id = ?').get(liveClassId)) as Record<string, unknown> | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  const action = String(req.body?.action || '');
  if (action === 'mute_all') {
    await db.prepare('UPDATE live_class_participants SET is_muted = 1 WHERE live_class_id = ? AND user_id != ?').run(liveClassId, req.user!.id);
    await db.prepare('UPDATE live_classes SET allow_student_mic = 0 WHERE id = ?').run(liveClassId);
  } else if (action === 'mute_student') {
    const targetId = String(req.body?.userId || '');
    const muted = req.body?.muted ? 1 : 0;
    await db.prepare('UPDATE live_class_participants SET is_muted = ? WHERE live_class_id = ? AND user_id = ?').run(muted, liveClassId, targetId);
  } else if (action === 'lock') {
    const locked = req.body?.locked ? 1 : 0;
    await db.prepare('UPDATE live_classes SET is_locked = ? WHERE id = ?').run(locked, liveClassId);
  } else if (action === 'chat_toggle') {
    const enabled = req.body?.enabled ? 1 : 0;
    await db.prepare('UPDATE live_classes SET chat_enabled = ? WHERE id = ?').run(enabled, liveClassId);
  } else if (action === 'recording_toggle') {
    const recording = req.body?.recording ? 1 : 0;
    await db.prepare('UPDATE live_classes SET is_recording = ? WHERE id = ?').run(recording, liveClassId);
  } else if (action === 'remove_participant') {
    const targetId = String(req.body?.userId || '');
    await db.prepare(`UPDATE live_class_participants SET connection_status = 'removed', left_at = datetime('now') WHERE live_class_id = ? AND user_id = ?`).run(liveClassId, targetId);
  } else if (action === 'end') {
    await db.prepare(`UPDATE live_classes SET status = 'ended', actual_end = datetime('now'), is_recording = 0 WHERE id = ?`).run(liveClassId);
  } else {
    res.status(400).json({ error: 'Unsupported moderation action.' });
    return;
  }

  const updated = await db.prepare('SELECT * FROM live_classes WHERE id = ?').get(liveClassId);
  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, liveClass: updated, participants });
}));

academicsRouter.post('/live-classes/:id/status', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const action = String(req.body?.action || '');
  const lc = (await db.prepare('SELECT * FROM live_classes WHERE id = ? AND school_id = ?').get(req.params.id, req.user!.school_id)) as Record<string, unknown> | undefined;
  if (!lc) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  if (action === 'start') {
    await db.prepare(`UPDATE live_classes SET status = 'live', actual_start = COALESCE(actual_start, datetime('now')) WHERE id = ?`).run(req.params.id);
  } else if (action === 'pause') {
    await db.prepare(`UPDATE live_classes SET status = 'paused' WHERE id = ?`).run(req.params.id);
  } else if (action === 'end') {
    await db.prepare(`UPDATE live_classes SET status = 'ended', actual_end = datetime('now'), is_recording = 0 WHERE id = ?`).run(req.params.id);
  } else if (action === 'cancel') {
    await db.prepare(`UPDATE live_classes SET status = 'cancelled' WHERE id = ?`).run(req.params.id);
  } else {
    res.status(400).json({ error: 'Unsupported action.' });
    return;
  }
  await recordAudit(req.user!, `live_class.${action}`, 'live_class', req.params.id, String(lc.status), action, 'Classroom control');
  res.json({ ok: true });
}));

academicsRouter.get('/live-classes/:id/attendance', requireAuth, requireRole('teacher', 'school_admin', 'global_admin'), asyncHandler(async (req, res) => {
  const lc = (await db.prepare('SELECT school_id FROM live_classes WHERE id = ?').get(req.params.id)) as { school_id: string } | undefined;
  if (!lc || (req.user!.role !== 'global_admin' && lc.school_id !== req.user!.school_id)) {
    res.status(404).json({ error: 'Live class not found.' });
    return;
  }
  const rows = await db.prepare(`
    SELECT p.*, u.full_name, u.identifier_code, u.role
    FROM live_class_participants p
    JOIN users u ON u.id = p.user_id
    WHERE p.live_class_id = ?
    ORDER BY p.joined_at ASC
  `).all(req.params.id);
  res.json({ participants: rows });
}));

// ===== CHAT ROOMS (Serverless REST Sync) =====
academicsRouter.get('/chat/rooms', requireAuth, asyncHandler(async (req, res) => {
  const rooms = (await db.prepare(`
    SELECT r.*, c.title as course_title,
           (SELECT COUNT(*) FROM chat_room_members m WHERE m.room_id = r.id) as member_count,
           (SELECT COUNT(*) FROM chat_messages msg WHERE msg.room_id = r.id AND msg.deleted_at IS NULL) as message_count
    FROM chat_rooms r
    LEFT JOIN courses c ON c.id = r.course_id
    WHERE r.school_id = ?
    ORDER BY r.created_at DESC
  `).all(req.user!.school_id)) as Array<{ id: string }>;
  const allowed: Array<{ id: string }> = [];
  for (const r of rooms) {
    if (await canAccessChatRoom(req.user!, r.id)) {
      allowed.push(r);
    }
  }
  res.json({ rooms: allowed });
}));

academicsRouter.get('/chat/rooms/:roomId/messages', requireAuth, asyncHandler(async (req, res) => {
  if (!(await canAccessChatRoom(req.user!, req.params.roomId))) {
    res.status(403).json({ error: 'You do not have permission to access this room.' });
    return;
  }
  const messages = await db.prepare(`
    SELECT m.*, u.full_name as sender_name, u.role as sender_role
    FROM chat_messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.room_id = ?
    ORDER BY m.created_at ASC
  `).all(req.params.roomId);
  res.json({ messages });
}));

academicsRouter.post('/chat/rooms/:roomId/messages', requireAuth, asyncHandler(async (req, res) => {
  const roomId = String(req.params.roomId);
  if (!(await canAccessChatRoom(req.user!, roomId))) {
    res.status(403).json({ error: 'You do not have permission to post in this room.' });
    return;
  }
  const schema = z.object({
    message: z.string().trim().min(1).max(2000),
    replyToId: z.string().optional().nullable(),
    isAnnouncement: z.boolean().optional().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }

  // Enforce live classroom chat_enabled flag for students
  if (req.user!.role === 'student') {
    const room = (await db.prepare('SELECT live_class_id FROM chat_rooms WHERE id = ?').get(roomId)) as { live_class_id: string | null } | undefined;
    if (room?.live_class_id) {
      const lc = (await db.prepare('SELECT chat_enabled FROM live_classes WHERE id = ?').get(room.live_class_id)) as { chat_enabled: number } | undefined;
      if (lc && Number(lc.chat_enabled) === 0) {
        res.status(403).json({ error: 'Chat is currently disabled by the teacher.' });
        return;
      }
    }
  }

  const id = newId('msg');
  const isAnn = req.user!.role === 'teacher' || req.user!.role === 'school_admin' ? (parsed.data.isAnnouncement ? 1 : 0) : 0;
  await db.prepare(`
    INSERT INTO chat_messages (id, room_id, sender_id, reply_to_id, message, is_announcement)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, roomId, req.user!.id, parsed.data.replyToId || null, parsed.data.message, isAnn);

  const created = await db.prepare(`
    SELECT m.*, u.full_name as sender_name, u.role as sender_role
    FROM chat_messages m JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(id);
  res.status(201).json({ ok: true, message: created });
}));

academicsRouter.patch('/chat/messages/:id', requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({ message: z.string().trim().min(1).max(2000) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  const existing = (await db.prepare('SELECT room_id, sender_id FROM chat_messages WHERE id = ?').get(req.params.id)) as { room_id: string; sender_id: string } | undefined;
  if (!existing || !(await canAccessChatRoom(req.user!, existing.room_id))) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  if (existing.sender_id !== req.user!.id) {
    res.status(403).json({ error: 'You can only edit your own messages.' });
    return;
  }
  await db.prepare(`UPDATE chat_messages SET message = ?, updated_at = datetime('now') WHERE id = ?`).run(parsed.data.message, req.params.id);
  res.json({ ok: true, messageId: req.params.id, message: parsed.data.message });
}));

academicsRouter.delete('/chat/messages/:id', requireAuth, asyncHandler(async (req, res) => {
  const existing = (await db.prepare('SELECT room_id, sender_id FROM chat_messages WHERE id = ?').get(req.params.id)) as { room_id: string; sender_id: string } | undefined;
  if (!existing || !(await canAccessChatRoom(req.user!, existing.room_id))) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  if (existing.sender_id !== req.user!.id && !['teacher', 'school_admin', 'global_admin'].includes(req.user!.role)) {
    res.status(403).json({ error: 'You do not have permission to delete this message.' });
    return;
  }
  await db.prepare(`UPDATE chat_messages SET deleted_at = datetime('now'), message = '[Message removed]' WHERE id = ?`).run(req.params.id);
  res.json({ ok: true, messageId: req.params.id });
}));

academicsRouter.post('/chat/messages/:id/report', requireAuth, asyncHandler(async (req, res) => {
  const existing = (await db.prepare('SELECT room_id FROM chat_messages WHERE id = ?').get(req.params.id)) as { room_id: string } | undefined;
  if (!existing || !(await canAccessChatRoom(req.user!, existing.room_id))) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  const reason = String(req.body?.reason || 'Inappropriate content').slice(0, 300);
  await db.prepare('UPDATE chat_messages SET is_reported = 1, report_reason = ? WHERE id = ?').run(reason, req.params.id);
  res.json({ ok: true, message: 'Message flagged for moderator review.' });
}));

// ===== TIMETABLE (with conflict detection) =====
academicsRouter.get('/timetable', requireAuth, asyncHandler(async (req, res) => {
  const u = req.user!;
  if (u.role === 'student' && u.class_id) {
    const entries = await db.prepare(`
      SELECT t.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name, cl.name as class_name
      FROM timetable_entries t
      JOIN courses c ON c.id = t.course_id
      JOIN users u ON u.id = t.teacher_id
      JOIN classes cl ON cl.id = t.class_id
      WHERE t.school_id = ? AND t.class_id = ?
      ORDER BY t.day_of_week, t.start_time
    `).all(u.school_id, u.class_id);
    res.json({ entries });
    return;
  }
  if (u.role === 'teacher') {
    const entries = await db.prepare(`
      SELECT t.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name, cl.name as class_name
      FROM timetable_entries t
      JOIN courses c ON c.id = t.course_id
      JOIN users u ON u.id = t.teacher_id
      JOIN classes cl ON cl.id = t.class_id
      WHERE t.school_id = ? AND t.teacher_id = ?
      ORDER BY t.day_of_week, t.start_time
    `).all(u.school_id, u.id);
    res.json({ entries });
    return;
  }
  const entries = await db.prepare(`
    SELECT t.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name, cl.name as class_name
    FROM timetable_entries t
    JOIN courses c ON c.id = t.course_id
    JOIN users u ON u.id = t.teacher_id
    JOIN classes cl ON cl.id = t.class_id
    WHERE t.school_id = ?
    ORDER BY t.day_of_week, t.start_time
  `).all(u.school_id);
  res.json({ entries });
}));

academicsRouter.post('/timetable', requireAuth, requireRole('school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    classId: z.string().min(1),
    courseId: z.string().min(1),
    teacherId: z.string().min(1),
    dayOfWeek: z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
    startTime: z.string().min(4),
    endTime: z.string().min(4),
    location: z.string().trim().min(1).max(120),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all timetable fields.' });
    return;
  }
  const d = parsed.data;
  const conflict = await db.prepare(`
    SELECT id, location FROM timetable_entries
    WHERE school_id = ? AND day_of_week = ?
    AND (teacher_id = ? OR class_id = ?)
    AND start_time < ? AND end_time > ?
  `).get(req.user!.school_id, d.dayOfWeek, d.teacherId, d.classId, d.endTime, d.startTime);
  if (conflict) {
    res.status(409).json({ error: 'Scheduling conflict detected: teacher or class is already assigned during this slot.' });
    return;
  }
  const id = newId('tt');
  await db.prepare(`
    INSERT INTO timetable_entries (id, school_id, class_id, course_id, teacher_id, day_of_week, start_time, end_time, location)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user!.school_id, d.classId, d.courseId, d.teacherId, d.dayOfWeek, d.startTime, d.endTime, d.location);
  res.status(201).json({ ok: true, id });
}));

// ===== CALENDAR SYNC (Google Calendar & Apple Calendar .ics / webcal:// feeds) =====
function escapeIcsText(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function formatIcsUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function nextWeekdayDate(dayName: string, hhmm: string): { start: Date; byDay: string } {
  const dayMap: Record<string, { idx: number; code: string }> = {
    Sunday: { idx: 0, code: 'SU' },
    Monday: { idx: 1, code: 'MO' },
    Tuesday: { idx: 2, code: 'TU' },
    Wednesday: { idx: 3, code: 'WE' },
    Thursday: { idx: 4, code: 'TH' },
    Friday: { idx: 5, code: 'FR' },
    Saturday: { idx: 6, code: 'SA' },
  };
  const info = dayMap[dayName] || { idx: 1, code: 'MO' };
  const [hStr, mStr] = (hhmm || '09:00').split(':');
  const now = new Date();
  const diff = (info.idx - now.getUTCDay() + 7) % 7;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff, Math.max(0, Number(hStr || 9) - 1), Number(mStr || 0), 0));
  // Africa/Lagos is UTC+1 year-round, so subtract 1 hour for accurate UTC storage
  return { start, byDay: info.code };
}

function buildCalendarHash(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

academicsRouter.get('/calendar/token', requireAuth, asyncHandler(async (req, res) => {
  const active = (await db.prepare(`
    SELECT id, label, created_at, last_used_at FROM calendar_feed_tokens
    WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1
  `).get(req.user!.id)) as Record<string, unknown> | undefined;
  res.json({ active: Boolean(active), feed: active || null });
}));

academicsRouter.post('/calendar/token/rotate', requireAuth, asyncHandler(async (req, res) => {
  const label = String(req.body?.label || 'EduNexa Schedule').trim().slice(0, 80);
  await db.prepare(`UPDATE calendar_feed_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(req.user!.id);
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = buildCalendarHash(rawToken);
  const id = newId('cft');
  await db.prepare(`
    INSERT INTO calendar_feed_tokens (id, user_id, school_id, token_hash, label)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, req.user!.id, req.user!.school_id, tokenHash, label);
  res.status(201).json({
    ok: true,
    id,
    token: rawToken,
    feedPath: `/api/calendar/feed/${rawToken}.ics`,
    message: 'New private calendar feed link generated. Previous links have been revoked.',
  });
}));

academicsRouter.delete('/calendar/token', requireAuth, asyncHandler(async (req, res) => {
  await db.prepare(`UPDATE calendar_feed_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(req.user!.id);
  res.json({ ok: true, message: 'Calendar feed access revoked. Existing subscriptions will stop updating.' });
}));

academicsRouter.get('/calendar/feed/:token.ics', asyncHandler(async (req, res) => {
  const rawToken = String(req.params.token || '').replace(/\.ics$/i, '').trim();
  if (!rawToken || rawToken.length < 16) {
    res.status(404).type('text/plain').send('Calendar feed not found.');
    return;
  }
  const tokenHash = buildCalendarHash(rawToken);
  const tokenRow = (await db.prepare(`
    SELECT c.id as token_id, c.user_id, c.school_id, u.role, u.class_id, u.full_name, u.account_status,
           COALESCE(sc.school_name, 'EduNexa') as school_name
    FROM calendar_feed_tokens c
    JOIN users u ON u.id = c.user_id
    LEFT JOIN schools sc ON sc.id = c.school_id
    WHERE c.token_hash = ? AND c.revoked_at IS NULL
  `).get(tokenHash)) as
    | {
        token_id: string;
        user_id: string;
        school_id: string | null;
        role: string;
        class_id: string | null;
        full_name: string;
        account_status: string;
        school_name: string;
      }
    | undefined;

  if (!tokenRow || tokenRow.account_status !== 'active') {
    res.status(404).type('text/plain').send('Calendar feed revoked or unavailable.');
    return;
  }

  await db.prepare(`UPDATE calendar_feed_tokens SET last_used_at = datetime('now') WHERE id = ?`).run(tokenRow.token_id);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EduNexa//School Schedule//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`${tokenRow.school_name} — ${tokenRow.full_name}`)}`,
    'X-WR-TIMEZONE:Africa/Lagos',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];

  const dtStamp = formatIcsUtc(new Date());
  const pushEvent = (uid: string, start: Date, end: Date, summary: string, description: string, location: string, rrule?: string) => {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}@edunexa.dev`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${formatIcsUtc(start)}`);
    lines.push(`DTEND:${formatIcsUtc(end)}`);
    if (rrule) lines.push(`RRULE:${rrule}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
    lines.push('END:VEVENT');
  };

  if (tokenRow.school_id) {
    // 1. Weekly Timetable Entries scoped strictly to user role & school
    let classIds: string[] = [];
    if (tokenRow.role === 'student' && tokenRow.class_id) {
      classIds = [tokenRow.class_id];
    } else if (tokenRow.role === 'parent') {
      const linked = (await db.prepare(`
        SELECT u.class_id FROM parent_student_links l
        JOIN users u ON u.id = l.student_id
        WHERE l.parent_id = ? AND l.school_id = ? AND u.class_id IS NOT NULL
      `).all(tokenRow.user_id, tokenRow.school_id)) as Array<{ class_id: string }>;
      classIds = Array.from(new Set(linked.map((l) => l.class_id)));
    }

    let ttRows: Array<Record<string, unknown>> = [];
    if (tokenRow.role === 'teacher') {
      ttRows = (await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        WHERE t.school_id = ? AND t.teacher_id = ?
      `).all(tokenRow.school_id, tokenRow.user_id)) as Array<Record<string, unknown>>;
    } else if (classIds.length > 0) {
      const ph = classIds.map(() => '?').join(',');
      ttRows = (await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name, u.full_name as teacher_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        JOIN users u ON u.id = t.teacher_id
        WHERE t.school_id = ? AND t.class_id IN (${ph})
      `).all(tokenRow.school_id, ...classIds)) as Array<Record<string, unknown>>;
    } else if (tokenRow.role === 'school_admin') {
      ttRows = (await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name, u.full_name as teacher_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        JOIN users u ON u.id = t.teacher_id
        WHERE t.school_id = ?
      `).all(tokenRow.school_id)) as Array<Record<string, unknown>>;
    }

    for (const row of ttRows) {
      const { start, byDay } = nextWeekdayDate(String(row.day_of_week), String(row.start_time));
      const [sh, sm] = String(row.start_time || '09:00').split(':').map(Number);
      const [eh, em] = String(row.end_time || '10:00').split(':').map(Number);
      const durMin = Math.max(30, (eh * 60 + em) - (sh * 60 + sm));
      const end = new Date(start.getTime() + durMin * 60_000);
      pushEvent(
        `tt-${String(row.id)}`,
        start,
        end,
        `${String(row.course_code || '')}: ${String(row.course_title || 'Class')}`,
        `Class: ${String(row.class_name || '')}${row.teacher_name ? ` | Instructor: ${String(row.teacher_name)}` : ''}`,
        String(row.location || tokenRow.school_name),
        `FREQ=WEEKLY;BYDAY=${byDay};COUNT=14`
      );
    }

    // 2. Upcoming live classes for school
    const liveRows = (await db.prepare(`
      SELECT id, title, description, scheduled_start, scheduled_end FROM live_classes
      WHERE school_id = ? AND status IN ('scheduled', 'live')
      ORDER BY scheduled_start ASC LIMIT 20
    `).all(tokenRow.school_id)) as Array<Record<string, unknown>>;

    for (const lc of liveRows) {
      const start = new Date(String(lc.scheduled_start));
      const end = new Date(String(lc.scheduled_end));
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
      pushEvent(
        `lc-${String(lc.id)}`,
        start,
        end,
        `Live Class: ${String(lc.title)}`,
        String(lc.description || 'Join inside EduNexa'),
        `${tokenRow.school_name} Online Classroom`
      );
    }

    // 3. Published assignment deadlines
    const asgRows = (await db.prepare(`
      SELECT a.id, a.title, a.deadline, c.title as course_title
      FROM assignments a
      JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.status = 'published'
      ORDER BY a.deadline ASC LIMIT 20
    `).all(tokenRow.school_id)) as Array<Record<string, unknown>>;

    for (const a of asgRows) {
      const due = new Date(String(a.deadline));
      if (Number.isNaN(due.getTime())) continue;
      const start = new Date(due.getTime() - 30 * 60_000);
      pushEvent(
        `asg-${String(a.id)}`,
        start,
        due,
        `Due: ${String(a.title)}`,
        `Course: ${String(a.course_title || '')}. Submit inside EduNexa.`,
        'EduNexa Assignments'
      );
    }
  }

  lines.push('END:VCALENDAR');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="edunexa-schedule.ics"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(lines.join('\r\n') + '\r\n');
}));

// ===== ATTENDANCE =====
academicsRouter.get('/attendance', requireAuth, asyncHandler(async (req, res) => {
  const u = req.user!;
  if (u.role === 'student') {
    const records = await db.prepare(`
      SELECT a.*, c.title as course_title FROM attendance_records a
      LEFT JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.student_id = ?
      ORDER BY a.attendance_date DESC
    `).all(u.school_id, u.id);
    res.json({ records });
    return;
  }
  if (u.role === 'parent') {
    const studentId = req.query.studentId ? String(req.query.studentId) : null;
    const linked = (await db.prepare('SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?').all(u.id, u.school_id)) as Array<{ student_id: string }>;
    const allowedIds = linked.map((l) => l.student_id);
    const targetId = studentId && allowedIds.includes(studentId) ? studentId : allowedIds[0];
    if (!targetId) {
      res.json({ records: [] });
      return;
    }
    const records = await db.prepare(`
      SELECT a.*, c.title as course_title FROM attendance_records a
      LEFT JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.student_id = ?
      ORDER BY a.attendance_date DESC
    `).all(u.school_id, targetId);
    res.json({ records });
    return;
  }
  const records = await db.prepare(`
    SELECT a.*, u.full_name as student_name, u.identifier_code, c.title as course_title
    FROM attendance_records a
    JOIN users u ON u.id = a.student_id
    LEFT JOIN courses c ON c.id = a.course_id
    WHERE a.school_id = ?
    ORDER BY a.attendance_date DESC LIMIT 200
  `).all(u.school_id);
  res.json({ records });
}));

academicsRouter.post('/attendance/mark', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    classId: z.string().optional().nullable(),
    courseId: z.string().optional().nullable(),
    attendanceDate: z.string().min(8),
    entries: z.array(z.object({
      studentId: z.string(),
      status: z.enum(['present', 'absent', 'late', 'excused']),
      reason: z.string().optional().default(''),
    })).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid attendance payload.' });
    return;
  }
  const { classId, courseId, attendanceDate, entries } = parsed.data;
  for (const e of entries) {
    const existing = (await db.prepare(`SELECT id, status FROM attendance_records WHERE school_id = ? AND student_id = ? AND attendance_date = ? AND COALESCE(course_id,'') = COALESCE(?, '')`).get(req.user!.school_id, e.studentId, attendanceDate, courseId || null)) as { id: string; status: string } | undefined;
    if (existing) {
      await db.prepare(`UPDATE attendance_records SET status = ?, reason = ?, recorded_by = ?, updated_at = datetime('now') WHERE id = ?`).run(e.status, e.reason, req.user!.id, existing.id);
      if (existing.status !== e.status) {
        await recordAudit(req.user!, 'attendance.corrected', 'attendance', existing.id, existing.status, e.status, e.reason || 'Register correction');
      }
    } else {
      await db.prepare(`
        INSERT INTO attendance_records (id, school_id, class_id, course_id, student_id, recorded_by, attendance_date, status, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(newId('att'), req.user!.school_id, classId || null, courseId || null, e.studentId, req.user!.id, attendanceDate, e.status, e.reason);
    }
  }
  res.json({ ok: true, saved: entries.length });
}));

// ===== ANNOUNCEMENTS & NOTIFICATIONS =====
academicsRouter.get('/announcements', requireAuth, asyncHandler(async (req, res) => {
  const rows = await db.prepare(`
    SELECT a.*, u.full_name as author_name, c.title as course_title
    FROM announcements a
    JOIN users u ON u.id = a.author_id
    LEFT JOIN courses c ON c.id = a.course_id
    WHERE a.school_id = ?
    ORDER BY a.created_at DESC
  `).all(req.user!.school_id);
  res.json({ announcements: rows });
}));

academicsRouter.post('/announcements', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const schema = z.object({
    title: z.string().trim().min(2).max(160),
    body: z.string().trim().min(4).max(3000),
    audience: z.string().default('all'),
    courseId: z.string().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Announcement title and body are required.' });
    return;
  }
  const id = newId('ann');
  await db.prepare(`INSERT INTO announcements (id, school_id, author_id, course_id, title, body, audience) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    id, req.user!.school_id, req.user!.id, parsed.data.courseId || null, parsed.data.title, parsed.data.body, parsed.data.audience
  );
  res.status(201).json({ ok: true, id });
}));

academicsRouter.get('/notifications', requireAuth, asyncHandler(async (req, res) => {
  const notifications = await db.prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`).all(req.user!.id);
  res.json({ notifications });
}));

academicsRouter.post('/notifications/:id/read', requireAuth, asyncHandler(async (req, res) => {
  await db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.id);
  res.json({ ok: true });
}));

academicsRouter.post('/notifications/read-all', requireAuth, asyncHandler(async (req, res) => {
  await db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
}));

academicsRouter.delete('/notifications/:id', requireAuth, asyncHandler(async (req, res) => {
  await db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.id);
  res.json({ ok: true });
}));

// ===== TEACHER STUDENTS ROSTER =====
academicsRouter.get('/students/my', requireAuth, requireRole('teacher', 'school_admin'), asyncHandler(async (req, res) => {
  const students = await db.prepare(`
    SELECT u.id, u.full_name, u.email, u.identifier_code, u.class_id, u.account_status,
           cl.name as class_name,
           (SELECT COUNT(*) FROM course_enrollments e WHERE e.student_id = u.id) as course_count,
           (SELECT COALESCE(AVG(total_score), 0) FROM student_results r WHERE r.student_id = u.id) as average_score,
           (SELECT ROUND(100.0 * SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) / MAX(COUNT(*), 1), 0) FROM attendance_records a WHERE a.student_id = u.id) as attendance_rate
    FROM users u
    LEFT JOIN classes cl ON cl.id = u.class_id
    WHERE u.school_id = ? AND u.role = 'student'
    ORDER BY u.full_name ASC
  `).all(req.user!.school_id);
  res.json({ students });
}));
