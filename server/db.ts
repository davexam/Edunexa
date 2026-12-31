import { createClient, type Client, type InValue } from '@libsql/client';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY);

function getRemoteUrl(): string {
  return (process.env.TURSO_DATABASE_URL || '').trim().replace(/^["']|["']$/g, '');
}

function getAuthToken(): string | undefined {
  const token = (process.env.TURSO_AUTH_TOKEN || '').trim().replace(/^["']|["']$/g, '');
  return token || undefined;
}

export const isRemoteDb = Boolean(getRemoteUrl());

let cachedClient: Client | null = null;
let cachedUrl = '';

export function getLibsqlClient(): Client {
  const remoteUrl = getRemoteUrl();
  if (remoteUrl) {
    if (!/^(libsql|https?|wss?|file):/i.test(remoteUrl)) {
      const err = new Error('TURSO_DATABASE_URL must start with libsql://, https://, or wss://.');
      (err as Error & { code?: string }).code = 'DB_CONFIG_ERROR';
      throw err;
    }
    if (cachedClient && cachedUrl === remoteUrl) return cachedClient;
    cachedUrl = remoteUrl;
    cachedClient = createClient({
      url: remoteUrl,
      authToken: getAuthToken(),
    });
    return cachedClient;
  }

  if (isServerless) {
    const err = new Error(
      'Database is not configured. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Project Settings → Environment Variables, then redeploy.'
    );
    (err as Error & { code?: string }).code = 'DB_CONFIG_ERROR';
    throw err;
  }

  const DATA_DIR = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const localUrl = `file:${path.join(DATA_DIR, 'edunexa.sqlite')}`;
  if (cachedClient && cachedUrl === localUrl) return cachedClient;
  cachedUrl = localUrl;
  cachedClient = createClient({ url: localUrl });
  return cachedClient;
}

export async function getDbStatus(): Promise<{
  mode: 'turso' | 'local_sqlite' | 'unconfigured';
  configured: boolean;
  connected: boolean;
  error?: string;
}> {
  const remoteUrl = getRemoteUrl();
  if (!remoteUrl && isServerless) {
    return {
      mode: 'unconfigured',
      configured: false,
      connected: false,
      error: 'TURSO_DATABASE_URL is not set in Vercel Environment Variables.',
    };
  }
  try {
    const client = getLibsqlClient();
    await client.execute('SELECT 1');
    return {
      mode: remoteUrl ? 'turso' : 'local_sqlite',
      configured: true,
      connected: true,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach database.';
    return {
      mode: remoteUrl ? 'turso' : 'local_sqlite',
      configured: Boolean(remoteUrl || !isServerless),
      connected: false,
      error: message,
    };
  }
}

function normalizeArgs(rawArgs: unknown[]): InValue[] {
  return rawArgs.map((a) => {
    if (a === undefined) return null;
    if (typeof a === 'boolean') return a ? 1 : 0;
    return a as InValue;
  });
}

export const db = {
  async exec(sql: string): Promise<void> {
    await getLibsqlClient().executeMultiple(sql);
  },
  prepare(sql: string) {
    return {
      async get<T = Record<string, unknown>>(...args: unknown[]): Promise<T | undefined> {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        if (!res.rows.length) return undefined;
        return { ...res.rows[0] } as T;
      },
      async all<T = Record<string, unknown>>(...args: unknown[]): Promise<T[]> {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        return res.rows.map((r) => ({ ...r }) as T);
      },
      async run(...args: unknown[]): Promise<{ changes: number; lastInsertRowid: bigint | number | undefined }> {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        return { changes: res.rowsAffected, lastInsertRowid: res.lastInsertRowid };
      },
    };
  },
};

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export async function initSchema(): Promise<void> {
  await db.exec(`
    PRAGMA foreign_keys = ON;
    -- Core Tenancy & Subscription Tables
    CREATE TABLE IF NOT EXISTS subscription_plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      monthly_price REAL NOT NULL DEFAULT 0,
      term_price REAL NOT NULL DEFAULT 0,
      annual_price REAL NOT NULL DEFAULT 0,
      billing_model TEXT NOT NULL DEFAULT 'per_student',
      currency TEXT NOT NULL DEFAULT 'NGN',
      student_limit INTEGER NOT NULL DEFAULT 100,
      teacher_limit INTEGER NOT NULL DEFAULT 20,
      admin_limit INTEGER NOT NULL DEFAULT 3,
      storage_limit INTEGER NOT NULL DEFAULT 10240,
      live_class_limit INTEGER NOT NULL DEFAULT 10,
      live_participant_limit INTEGER NOT NULL DEFAULT 50,
      recording_allowance_mb INTEGER NOT NULL DEFAULT 5120,
      assessment_allowance INTEGER NOT NULL DEFAULT 50,
      ai_quota_limit INTEGER NOT NULL DEFAULT 200,
      trial_duration_days INTEGER NOT NULL DEFAULT 14,
      feature_configuration TEXT NOT NULL DEFAULT '{}',
      included_features TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schools (
      id TEXT PRIMARY KEY,
      school_name TEXT NOT NULL,
      school_logo TEXT DEFAULT '',
      institution_type TEXT NOT NULL DEFAULT 'Secondary School',
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'Lagos',
      country TEXT NOT NULL DEFAULT 'Nigeria',
      timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
      currency TEXT NOT NULL DEFAULT 'NGN',
      status TEXT NOT NULL DEFAULT 'pending_verification',
      grace_period_ends_at TEXT,
      report_primary_color TEXT NOT NULL DEFAULT '#2563EB',
      allow_ai_during_exams INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      student_count INTEGER NOT NULL DEFAULT 1,
      start_date TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      renewal_date TEXT,
      payment_status TEXT NOT NULL DEFAULT 'paid',
      subscription_status TEXT NOT NULL DEFAULT 'active',
      price_locked REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (plan_id) REFERENCES subscription_plans(id)
    );

    CREATE TABLE IF NOT EXISTS admin_roles (
      id TEXT PRIMARY KEY,
      role_name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      permissions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      avatar_url TEXT DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('student','teacher','parent','school_admin','global_admin')),
      admin_role_id TEXT,
      identifier_code TEXT,
      department_name TEXT DEFAULT '',
      class_id TEXT,
      designation TEXT DEFAULT '',
      account_status TEXT NOT NULL DEFAULT 'active',
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      two_factor_secret TEXT DEFAULT '',
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      lock_reason TEXT,
      last_login TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (admin_role_id) REFERENCES admin_roles(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      two_factor_verified INTEGER NOT NULL DEFAULT 1,
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS school_staff_permissions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role_label TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS parent_student_links (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      parent_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      relationship TEXT NOT NULL DEFAULT 'Parent',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(parent_id, student_id),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (parent_id) REFERENCES users(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- Academic Structure
    CREATE TABLE IF NOT EXISTS academic_sessions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS terms (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      academic_session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      next_term_begins TEXT DEFAULT '',
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (academic_session_id) REFERENCES academic_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      hod_user_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      department_id TEXT,
      academic_session_id TEXT,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      class_teacher_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (department_id) REFERENCES departments(id)
    );

    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      department_id TEXT,
      class_id TEXT,
      academic_session_id TEXT,
      teacher_id TEXT,
      title TEXT NOT NULL,
      code TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      syllabus TEXT NOT NULL DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (class_id) REFERENCES classes(id),
      FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS course_enrollments (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      last_lesson_id TEXT,
      enrolled_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(course_id, student_id),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      topic_name TEXT NOT NULL DEFAULT 'General',
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      video_url TEXT DEFAULT '',
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 1,
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    CREATE TABLE IF NOT EXISTS lecture_progress (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      lesson_id TEXT,
      recording_id TEXT,
      last_position_seconds INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS learning_materials (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      file_type TEXT NOT NULL DEFAULT 'PDF',
      file_size_kb INTEGER NOT NULL DEFAULT 0,
      file_url TEXT NOT NULL,
      allow_download INTEGER NOT NULL DEFAULT 1,
      moderation_status TEXT NOT NULL DEFAULT 'approved',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS timetable_entries (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      class_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      teacher_id TEXT NOT NULL,
      day_of_week TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT 'Online Classroom',
      meeting_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (class_id) REFERENCES classes(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      class_id TEXT,
      course_id TEXT,
      student_id TEXT NOT NULL,
      recorded_by TEXT NOT NULL,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('present','absent','late','excused')),
      source TEXT NOT NULL DEFAULT 'manual',
      reason TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      course_id TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL DEFAULT 'published',
      scheduled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (author_id) REFERENCES users(id)
    );

    -- Live Video Classrooms & Chat Rooms (PDF pp. 29-30)
    CREATE TABLE IF NOT EXISTS live_classes (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      class_id TEXT,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      scheduled_start TEXT NOT NULL,
      scheduled_end TEXT NOT NULL,
      actual_start TEXT,
      actual_end TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','paused','ended','cancelled')),
      recording_enabled INTEGER NOT NULL DEFAULT 1,
      is_recording INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0,
      chat_enabled INTEGER NOT NULL DEFAULT 1,
      allow_student_mic INTEGER NOT NULL DEFAULT 1,
      allow_student_cam INTEGER NOT NULL DEFAULT 1,
      timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS live_class_participants (
      id TEXT PRIMARY KEY,
      live_class_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      last_seen_at TEXT,
      left_at TEXT,
      rejoin_count INTEGER NOT NULL DEFAULT 0,
      connection_status TEXT NOT NULL DEFAULT 'connected',
      attendance_duration INTEGER NOT NULL DEFAULT 0,
      hand_raised INTEGER NOT NULL DEFAULT 0,
      is_muted INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (live_class_id) REFERENCES live_classes(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS live_class_recordings (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      live_class_id TEXT,
      course_id TEXT NOT NULL,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      storage_url TEXT NOT NULL,
      duration INTEGER NOT NULL DEFAULT 0,
      processing_status TEXT NOT NULL DEFAULT 'ready',
      access_permission TEXT NOT NULL DEFAULT 'enrolled',
      allow_download INTEGER NOT NULL DEFAULT 0,
      is_published INTEGER NOT NULL DEFAULT 1,
      size_mb REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (live_class_id) REFERENCES live_classes(id),
      FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    CREATE TABLE IF NOT EXISTS chat_rooms (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      room_name TEXT NOT NULL,
      room_type TEXT NOT NULL CHECK (room_type IN ('live_class','course_discussion','class_group','teacher_student')),
      course_id TEXT,
      class_id TEXT,
      live_class_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS chat_room_members (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(room_id, user_id),
      FOREIGN KEY (room_id) REFERENCES chat_rooms(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      reply_to_id TEXT,
      message TEXT NOT NULL,
      attachment_url TEXT DEFAULT '',
      is_announcement INTEGER NOT NULL DEFAULT 0,
      is_reported INTEGER NOT NULL DEFAULT 0,
      report_reason TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      deleted_at TEXT,
      FOREIGN KEY (room_id) REFERENCES chat_rooms(id),
      FOREIGN KEY (sender_id) REFERENCES users(id)
    );

    -- Assessments, Question Bank, Grading & Report Cards (PDF pp. 57-59)
    CREATE TABLE IF NOT EXISTS assessments (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      academic_session_id TEXT,
      term_id TEXT,
      class_id TEXT,
      course_id TEXT NOT NULL,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      assessment_type TEXT NOT NULL CHECK (assessment_type IN ('assignment','class_test','ca','midterm','final_exam','practical')),
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      total_marks REAL NOT NULL DEFAULT 100,
      pass_mark REAL NOT NULL DEFAULT 50,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      randomize_questions INTEGER NOT NULL DEFAULT 0,
      randomize_options INTEGER NOT NULL DEFAULT 0,
      allow_back_navigation INTEGER NOT NULL DEFAULT 1,
      allow_multiple_attempts INTEGER NOT NULL DEFAULT 0,
      show_results_immediately INTEGER NOT NULL DEFAULT 0,
      allow_review_after_submit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','published','active','closed','archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      assessment_id TEXT,
      subject TEXT NOT NULL DEFAULT '',
      topic TEXT NOT NULL DEFAULT '',
      class_level TEXT NOT NULL DEFAULT '',
      question_text TEXT NOT NULL,
      question_type TEXT NOT NULL CHECK (question_type IN ('mcq','true_false','fill_blank','short_answer','essay','matching','multiple_select','file_upload')),
      marks REAL NOT NULL DEFAULT 1,
      options TEXT NOT NULL DEFAULT '[]',
      correct_answer TEXT NOT NULL DEFAULT '',
      explanation TEXT NOT NULL DEFAULT '',
      difficulty TEXT NOT NULL DEFAULT 'medium',
      is_bank_item INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (assessment_id) REFERENCES assessments(id)
    );

    CREATE TABLE IF NOT EXISTS assessment_attempts (
      id TEXT PRIMARY KEY,
      assessment_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      submitted_at TEXT,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted','auto_submitted','graded')),
      score REAL,
      activity_log TEXT NOT NULL DEFAULT '[]',
      UNIQUE(assessment_id, student_id, attempt_number),
      FOREIGN KEY (assessment_id) REFERENCES assessments(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS student_answers (
      id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      answer TEXT NOT NULL DEFAULT '',
      awarded_marks REAL,
      feedback TEXT DEFAULT '',
      ai_suggested_marks REAL,
      ai_suggested_feedback TEXT DEFAULT '',
      graded_by TEXT,
      graded_at TEXT,
      UNIQUE(attempt_id, question_id),
      FOREIGN KEY (attempt_id) REFERENCES assessment_attempts(id),
      FOREIGN KEY (question_id) REFERENCES questions(id)
    );

    CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      class_id TEXT,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      accepted_formats TEXT NOT NULL DEFAULT 'PDF,DOCX,TXT',
      opening_date TEXT,
      deadline TEXT NOT NULL,
      total_marks REAL NOT NULL DEFAULT 20,
      allow_late_submission INTEGER NOT NULL DEFAULT 1,
      allow_resubmission INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','closed','archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (course_id) REFERENCES courses(id),
      FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS assignment_submissions (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      submission_text TEXT NOT NULL DEFAULT '',
      attachment_url TEXT DEFAULT '',
      attachment_name TEXT DEFAULT '',
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_late INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('not_started','in_progress','submitted','submitted_late','under_review','graded','returned')),
      marks_awarded REAL,
      feedback TEXT DEFAULT '',
      ai_suggested_marks REAL,
      ai_suggested_feedback TEXT DEFAULT '',
      graded_by TEXT,
      graded_at TEXT,
      FOREIGN KEY (assignment_id) REFERENCES assignments(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS grading_policies (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      academic_session_id TEXT,
      name TEXT NOT NULL,
      grading_scale TEXT NOT NULL,
      assessment_weightings TEXT NOT NULL,
      pass_mark REAL NOT NULL DEFAULT 50,
      rounding_rule TEXT NOT NULL DEFAULT 'nearest_integer',
      missing_policy TEXT NOT NULL DEFAULT 'zero',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS student_results (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      class_id TEXT,
      subject_id TEXT NOT NULL,
      academic_session_id TEXT,
      term_id TEXT,
      assignment_score REAL NOT NULL DEFAULT 0,
      test_score REAL NOT NULL DEFAULT 0,
      midterm_score REAL NOT NULL DEFAULT 0,
      exam_score REAL NOT NULL DEFAULT 0,
      total_score REAL NOT NULL DEFAULT 0,
      grade TEXT NOT NULL DEFAULT 'F',
      remarks TEXT NOT NULL DEFAULT '',
      teacher_comment TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','marking_in_progress','submitted_for_approval','returned_for_correction','approved','published','locked')),
      approved_by TEXT,
      published_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (student_id) REFERENCES users(id),
      FOREIGN KEY (subject_id) REFERENCES courses(id)
    );

    CREATE TABLE IF NOT EXISTS result_audit_logs (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      result_id TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      previous_value TEXT NOT NULL,
      new_value TEXT NOT NULL,
      reason TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (result_id) REFERENCES student_results(id),
      FOREIGN KEY (changed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS report_cards (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      academic_session_id TEXT,
      term_id TEXT,
      average_score REAL NOT NULL DEFAULT 0,
      overall_grade TEXT NOT NULL DEFAULT '',
      attendance_summary TEXT NOT NULL DEFAULT '',
      teacher_comment TEXT NOT NULL DEFAULT '',
      principal_comment TEXT NOT NULL DEFAULT '',
      generated_file_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- Financial, Payments & Promotions
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      subscription_id TEXT,
      student_fee_id TEXT,
      transaction_reference TEXT NOT NULL UNIQUE,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'NGN',
      payment_method TEXT NOT NULL DEFAULT 'card',
      payment_type TEXT NOT NULL DEFAULT 'subscription',
      payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','successful','failed','refunded','partially_refunded','cancelled')),
      evidence_note TEXT DEFAULT '',
      verified_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS fee_categories (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      name TEXT NOT NULL,
      amount REAL NOT NULL,
      due_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS student_fees (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      invoice_number TEXT NOT NULL UNIQUE,
      amount_due REAL NOT NULL,
      amount_paid REAL NOT NULL DEFAULT 0,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','partial','paid')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (school_id) REFERENCES schools(id),
      FOREIGN KEY (student_id) REFERENCES users(id),
      FOREIGN KEY (category_id) REFERENCES fee_categories(id)
    );

    CREATE TABLE IF NOT EXISTS promotions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage','fixed')),
      discount_value REAL NOT NULL,
      applicable_plan_id TEXT,
      start_date TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      usage_limit INTEGER NOT NULL DEFAULT 100,
      usage_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Platform Operations, Support, Notifications, Flags, Audits
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      link_section TEXT DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS platform_notifications (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      notification_type TEXT NOT NULL DEFAULT 'announcement',
      recipient_type TEXT NOT NULL DEFAULT 'all_schools',
      delivery_channel TEXT NOT NULL DEFAULT 'in_app',
      status TEXT NOT NULL DEFAULT 'sent',
      scheduled_at TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      ticket_ref TEXT NOT NULL UNIQUE,
      school_id TEXT,
      user_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Technical',
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','awaiting_response','resolved','closed')),
      assigned_to TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (ticket_id) REFERENCES support_tickets(id),
      FOREIGN KEY (sender_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS feature_flags (
      id TEXT PRIMARY KEY,
      feature_name TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      scope TEXT NOT NULL DEFAULT 'all',
      plan_ids TEXT NOT NULL DEFAULT '[]',
      school_ids TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      administrator_id TEXT,
      administrator_name TEXT NOT NULL DEFAULT 'System',
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      previous_value TEXT DEFAULT '',
      new_value TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contact_enquiries (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      institution_name TEXT DEFAULT '',
      category TEXT NOT NULL DEFAULT 'General',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      subscribed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Centralized AI Engine Tables (PDF pp. 118-120)
    CREATE TABLE IF NOT EXISTS ai_requests (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      user_id TEXT NOT NULL,
      module TEXT NOT NULL,
      request_type TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT 'gemini-helium',
      usage_amount INTEGER NOT NULL DEFAULT 1,
      estimated_cost REAL NOT NULL DEFAULT 0.002,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_conversations (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      user_id TEXT NOT NULL,
      module TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New Conversation',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_type TEXT NOT NULL CHECK (sender_type IN ('user','assistant','system')),
      message TEXT NOT NULL,
      feedback INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id)
    );

    CREATE TABLE IF NOT EXISTS ai_feature_settings (
      id TEXT PRIMARY KEY,
      feature_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      subscription_plan_id TEXT,
      school_id TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_usage_limits (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL UNIQUE,
      subscription_plan_id TEXT,
      usage_limit INTEGER NOT NULL DEFAULT 200,
      usage_consumed INTEGER NOT NULL DEFAULT 0,
      reset_date TEXT NOT NULL,
      FOREIGN KEY (school_id) REFERENCES schools(id)
    );

    CREATE TABLE IF NOT EXISTS ai_generated_content (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      created_by TEXT NOT NULL,
      content_type TEXT NOT NULL,
      content TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft','approved','rejected')),
      approved_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_audit_logs (
      id TEXT PRIMARY KEY,
      school_id TEXT,
      user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      school_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT 'Personal Calendar Feed',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      provider_event_id TEXT NOT NULL UNIQUE,
      transaction_reference TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT 'payment.update',
      status TEXT NOT NULL DEFAULT 'received',
      attempt_count INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL DEFAULT '{}',
      last_error TEXT DEFAULT '',
      processed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Indexes for tenancy & performance
    CREATE INDEX IF NOT EXISTS idx_users_school ON users(school_id);
    CREATE INDEX IF NOT EXISTS idx_courses_school ON courses(school_id);
    CREATE INDEX IF NOT EXISTS idx_assessments_school ON assessments(school_id);
    CREATE INDEX IF NOT EXISTS idx_live_classes_school ON live_classes(school_id);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_room ON chat_messages(room_id);
    CREATE INDEX IF NOT EXISTS idx_results_school_student ON student_results(school_id, student_id);
    CREATE INDEX IF NOT EXISTS idx_payments_school ON payments(school_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_calendar_tokens_user ON calendar_feed_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_webhook_events_ref ON webhook_events(transaction_reference);
  `);
  // Safe additive migrations for pre-existing local SQLite / Turso databases
  const migrations = [
    'ALTER TABLE live_class_participants ADD COLUMN last_seen_at TEXT',
    'ALTER TABLE subscription_plans ADD COLUMN term_price REAL NOT NULL DEFAULT 0',
    "ALTER TABLE subscription_plans ADD COLUMN billing_model TEXT NOT NULL DEFAULT 'per_student'",
    "ALTER TABLE subscription_plans ADD COLUMN included_features TEXT NOT NULL DEFAULT '[]'",
    'ALTER TABLE subscriptions ADD COLUMN student_count INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE payments ADD COLUMN idempotency_key TEXT',
    'ALTER TABLE payments ADD COLUMN provider_reference TEXT',
    'ALTER TABLE payments ADD COLUMN updated_at TEXT',
    "ALTER TABLE users ADD COLUMN mfa_type TEXT NOT NULL DEFAULT 'totp_or_code'",
  ];
  for (const stmt of migrations) {
    try {
      await db.prepare(stmt).run();
    } catch {
      // Column already exists
    }
  }
}

export const INSTITUTIONAL_PLANS = [
  {
    id: 'plan_basic',
    name: 'Basic',
    description: 'Essential digital school administration, attendance, materials, and assignments — teachers included free.',
    monthly_price: 500,
    term_price: 1500,
    annual_price: 6000,
    billing_model: 'per_student',
    student_limit: 500,
    teacher_limit: 100,
    admin_limit: 5,
    storage_limit: 10240,
    live_class_limit: 0,
    live_participant_limit: 0,
    recording_allowance_mb: 0,
    assessment_allowance: 100,
    ai_quota_limit: 0,
    trial_duration_days: 0,
    feature_configuration: JSON.stringify({
      parent_dashboard: false,
      online_exams: false,
      automated_grading: false,
      report_cards: false,
      fee_management: false,
      live_video: false,
      live_chat: false,
      recordings: false,
      ai_assistant: false,
      advanced_ai: false,
      advanced_analytics: false,
      custom_branding: false,
      priority_support: false,
    }),
    included_features: JSON.stringify([
      'School administrator dashboard',
      'Student and teacher dashboards',
      'Student and teacher registration',
      'Attendance management',
      'Course materials',
      'Assignment management',
      'Basic academic records',
      'School announcements',
    ]),
  },
  {
    id: 'plan_standard',
    name: 'Standard',
    description: 'Everything in Basic, plus CBT exams, automated grading, report cards, parent portal, fees, and basic AI.',
    monthly_price: 1000,
    term_price: 3000,
    annual_price: 12000,
    billing_model: 'per_student',
    student_limit: 1500,
    teacher_limit: 250,
    admin_limit: 10,
    storage_limit: 51200,
    live_class_limit: 0,
    live_participant_limit: 0,
    recording_allowance_mb: 0,
    assessment_allowance: 500,
    ai_quota_limit: 500,
    trial_duration_days: 0,
    feature_configuration: JSON.stringify({
      parent_dashboard: true,
      online_exams: true,
      automated_grading: true,
      report_cards: true,
      fee_management: true,
      live_video: false,
      live_chat: false,
      recordings: false,
      ai_assistant: true,
      advanced_ai: false,
      advanced_analytics: false,
      custom_branding: false,
      priority_support: false,
    }),
    included_features: JSON.stringify([
      'Everything in Basic, plus:',
      'Parent dashboard',
      'Online examinations and CBT',
      'Automated grading',
      'Digital report cards',
      'School fee management',
      'Basic AI learning assistant',
      'Student performance tracking',
    ]),
  },
  {
    id: 'plan_pro',
    name: 'Pro',
    description: 'Everything in Standard, plus live video classes, chat, recorded lectures, advanced AI tutoring, and analytics.',
    monthly_price: 5000,
    term_price: 15000,
    annual_price: 60000,
    billing_model: 'per_student',
    student_limit: 5000,
    teacher_limit: 500,
    admin_limit: 20,
    storage_limit: 204800,
    live_class_limit: 150,
    live_participant_limit: 250,
    recording_allowance_mb: 102400,
    assessment_allowance: 2500,
    ai_quota_limit: 2500,
    trial_duration_days: 0,
    feature_configuration: JSON.stringify({
      parent_dashboard: true,
      online_exams: true,
      automated_grading: true,
      report_cards: true,
      fee_management: true,
      live_video: true,
      live_chat: true,
      recordings: true,
      ai_assistant: true,
      advanced_ai: true,
      advanced_analytics: true,
      custom_branding: false,
      priority_support: false,
    }),
    included_features: JSON.stringify([
      'Everything in Standard, plus:',
      'Live video classes',
      'Live chat and messaging',
      'Recorded lectures',
      'Advanced AI tutoring',
      'AI-generated practice questions',
      'Advanced performance analytics',
      'Personalised learning recommendations',
    ]),
  },
  {
    id: 'plan_premium',
    name: 'Premium',
    description: 'Everything in Pro, plus personalised AI study plans, AI exam generators, custom branding, and priority support.',
    monthly_price: 10000,
    term_price: 30000,
    annual_price: 120000,
    billing_model: 'per_student',
    student_limit: 10000,
    teacher_limit: 1000,
    admin_limit: 50,
    storage_limit: 1048576,
    live_class_limit: 500,
    live_participant_limit: 500,
    recording_allowance_mb: 512000,
    assessment_allowance: 10000,
    ai_quota_limit: 10000,
    trial_duration_days: 0,
    feature_configuration: JSON.stringify({
      parent_dashboard: true,
      online_exams: true,
      automated_grading: true,
      report_cards: true,
      fee_management: true,
      live_video: true,
      live_chat: true,
      recordings: true,
      ai_assistant: true,
      advanced_ai: true,
      advanced_analytics: true,
      custom_branding: true,
      priority_support: true,
    }),
    included_features: JSON.stringify([
      'Everything in Pro, plus:',
      'Advanced AI-powered learning',
      'Personalised AI study plans',
      'AI-generated examinations and assignments',
      'Advanced institutional analytics',
      'Custom school branding',
      'Advanced reporting',
      'Priority technical support',
    ]),
  },
];

export async function syncSubscriptionPlans(): Promise<void> {
  // Archive legacy flat-rate/trial plans without deleting rows (preserves foreign keys)
  await db.prepare(`UPDATE subscription_plans SET status = 'archived' WHERE id IN ('plan_trial', 'plan_enterprise')`).run();

  for (const p of INSTITUTIONAL_PLANS) {
    const existing = (await db.prepare('SELECT id FROM subscription_plans WHERE id = ?').get(p.id)) as { id: string } | undefined;
    if (existing) {
      await db.prepare(`
        UPDATE subscription_plans
        SET name = ?, description = ?, monthly_price = ?, term_price = ?, annual_price = ?, billing_model = ?,
            currency = 'NGN', student_limit = ?, teacher_limit = ?, admin_limit = ?, storage_limit = ?,
            live_class_limit = ?, live_participant_limit = ?, recording_allowance_mb = ?,
            assessment_allowance = ?, ai_quota_limit = ?, trial_duration_days = ?,
            feature_configuration = ?, included_features = ?, status = 'active'
        WHERE id = ?
      `).run(
        p.name, p.description, p.monthly_price, p.term_price, p.annual_price, p.billing_model,
        p.student_limit, p.teacher_limit, p.admin_limit, p.storage_limit,
        p.live_class_limit, p.live_participant_limit, p.recording_allowance_mb,
        p.assessment_allowance, p.ai_quota_limit, p.trial_duration_days,
        p.feature_configuration, p.included_features, p.id,
      );
    } else {
      await db.prepare(`
        INSERT INTO subscription_plans (
          id, name, description, monthly_price, term_price, annual_price, billing_model, currency,
          student_limit, teacher_limit, admin_limit, storage_limit, live_class_limit,
          live_participant_limit, recording_allowance_mb, assessment_allowance, ai_quota_limit,
          trial_duration_days, feature_configuration, included_features, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NGN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
      `).run(
        p.id, p.name, p.description, p.monthly_price, p.term_price, p.annual_price, p.billing_model,
        p.student_limit, p.teacher_limit, p.admin_limit, p.storage_limit, p.live_class_limit,
        p.live_participant_limit, p.recording_allowance_mb, p.assessment_allowance, p.ai_quota_limit,
        p.trial_duration_days, p.feature_configuration, p.included_features,
      );
    }
  }

  // Align feature flag plan scoping with the new Pro/Premium tier breakdown
  await db.prepare(`
    UPDATE feature_flags SET plan_ids = ? WHERE feature_name IN ('recording_library', 'advanced_analytics')
  `).run(JSON.stringify(['plan_pro', 'plan_premium']));
  // Keep Meridian demo school linked to an active Basic tier record if it was on archived plan_trial
  await db.prepare(`UPDATE subscriptions SET plan_id = 'plan_basic' WHERE id = 'sub_meridian' AND plan_id = 'plan_trial'`).run();
}

export async function seedIfEmpty(): Promise<void> {
  const existing = (await db.prepare('SELECT COUNT(*) as c FROM schools').get()) as { c: number } | undefined;
  if ((existing?.c ?? 0) > 0) return;

  // Plans (Basic, Standard, Pro, Premium — per registered student, teachers included free)
  const insertPlan = db.prepare(`
    INSERT INTO subscription_plans (
      id, name, description, monthly_price, term_price, annual_price, billing_model, currency,
      student_limit, teacher_limit, admin_limit, storage_limit, live_class_limit,
      live_participant_limit, recording_allowance_mb, assessment_allowance, ai_quota_limit,
      trial_duration_days, feature_configuration, included_features, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NGN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `);
  for (const p of INSTITUTIONAL_PLANS) {
    await insertPlan.run(
      p.id, p.name, p.description, p.monthly_price, p.term_price, p.annual_price, p.billing_model,
      p.student_limit, p.teacher_limit, p.admin_limit, p.storage_limit, p.live_class_limit,
      p.live_participant_limit, p.recording_allowance_mb, p.assessment_allowance, p.ai_quota_limit,
      p.trial_duration_days, p.feature_configuration, p.included_features,
    );
  }

  // Admin roles
  const adminRoles = [
    ['ar_super', 'Super Administrator', 'Full platform configuration authority, security, and subscriptions.', JSON.stringify(['*'])],
    ['ar_finance', 'Finance Administrator', 'Payments, revenue reports, and authorized refunds.', JSON.stringify(['payments', 'revenue', 'refunds'])],
    ['ar_support', 'Support Administrator', 'Support tickets and school assistance.', JSON.stringify(['tickets', 'schools:view'])],
    ['ar_tech', 'Technical Administrator', 'System monitoring and infrastructure incident response.', JSON.stringify(['monitoring', 'live_infra', 'storage'])],
    ['ar_academic', 'Academic Administrator', 'Platform academic templates and feature configuration.', JSON.stringify(['academic_oversight', 'features'])],
  ];
  const insertAdminRole = db.prepare('INSERT INTO admin_roles (id, role_name, description, permissions) VALUES (?, ?, ?, ?)');
  for (const ar of adminRoles) await insertAdminRole.run(ar[0], ar[1], ar[2], ar[3]);

  // Two isolated schools
  await db.prepare(`
    INSERT INTO schools (id, school_name, school_logo, institution_type, email, phone, address, state, country, timezone, currency, status)
    VALUES
      ('sch_apex', 'Apex Scholars Academy', '', 'Secondary School', 'admin@apexscholars.edunexa.dev', '+234 803 555 0142', '14 Admiralty Way, Lekki Phase 1', 'Lagos', 'Nigeria', 'Africa/Lagos', 'NGN', 'active'),
      ('sch_meridian', 'Meridian Tutorial Centre', '', 'Tutorial Centre', 'hello@meridiantutors.edunexa.dev', '+234 809 555 0198', '28 Bodija Estate Road', 'Oyo', 'Nigeria', 'Africa/Lagos', 'NGN', 'trial')
  `).run();

  // Subscriptions (institutional per-student pricing: Apex 60 students × ₦30,000/term, Meridian 180 students × ₦1,500/term)
  await db.prepare(`
    INSERT INTO subscriptions (id, school_id, plan_id, billing_cycle, student_count, start_date, expiry_date, renewal_date, payment_status, subscription_status, price_locked)
    VALUES
      ('sub_apex', 'sch_apex', 'plan_premium', 'quarterly', 60, '2026-09-14', '2026-12-31', '2027-01-11', 'paid', 'active', 1800000),
      ('sub_meridian', 'sch_meridian', 'plan_basic', 'quarterly', 180, '2026-12-10', '2027-03-10', '2027-03-10', 'pending', 'trial', 270000)
  `).run();

  // AI usage limits
  await db.prepare(`
    INSERT INTO ai_usage_limits (id, school_id, subscription_plan_id, usage_limit, usage_consumed, reset_date)
    VALUES
      ('ail_apex', 'sch_apex', 'plan_premium', 10000, 142, '2027-01-11'),
      ('ail_meridian', 'sch_meridian', 'plan_basic', 0, 0, '2027-03-10')
  `).run();

  // Per-account unique hashes derived from env vars when provided (no shared literal password in source)
  const seedBase = process.env.DEMO_SEED_SECRET || crypto.randomBytes(24).toString('hex');
  const perAccountPw = (email: string) =>
    hashPassword(crypto.createHmac('sha256', seedBase).update(email).digest('base64url').slice(0, 16) + '!Aa1');
  const globalPwRaw = process.env.GLOBAL_ADMIN_BOOTSTRAP_PASSWORD || '';
  const globalMfaSecret = process.env.GLOBAL_ADMIN_MFA_SECRET || '';
  const insertUser = db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, admin_role_id, identifier_code, department_name, class_id, designation, account_status, two_factor_enabled, two_factor_secret, last_login)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, datetime('now', '-2 hours'))
  `);

  // Only create a seeded Global Admin if explicit bootstrap env credentials are provided;
  // otherwise operators claim the first Global Admin account via the one-time /admin-portal setup flow.
  if (globalPwRaw.length >= 10) {
    await insertUser.run('usr_global', null, 'Platform Administrator', 'admin@edunexa.dev', hashPassword(globalPwRaw), '+234 800 100 0001', 'global_admin', 'ar_super', 'ENX-GA-001', 'Platform Operations', null, 'Super Administrator', globalMfaSecret ? 1 : 0, globalMfaSecret);
  }
  await insertUser.run('usr_sadmin', 'sch_apex', 'Dr. Babatunde Adeyemi', 'admin@apexscholars.edunexa.dev', perAccountPw('admin@apexscholars.edunexa.dev'), '+234 803 555 0142', 'school_admin', null, 'APX-ADM-01', 'Administration', null, 'Principal', 0, '');
  await insertUser.run('usr_teacher1', 'sch_apex', 'Mrs. Chidinma Eze', 'teacher@apexscholars.edunexa.dev', perAccountPw('teacher@apexscholars.edunexa.dev'), '+234 803 555 0111', 'teacher', null, 'APX-STF-014', 'Commercial & Sciences', null, 'Senior Educator', 0, '');
  await insertUser.run('usr_teacher2', 'sch_apex', 'Mr. Emeka Nwosu', 'emeka@apexscholars.edunexa.dev', perAccountPw('emeka@apexscholars.edunexa.dev'), '+234 803 555 0112', 'teacher', null, 'APX-STF-019', 'Mathematics & ICT', null, 'Head of STEM', 0, '');
  await insertUser.run('usr_student1', 'sch_apex', 'Toluwani Ogunleye', 'student@apexscholars.edunexa.dev', perAccountPw('student@apexscholars.edunexa.dev'), '+234 803 555 0201', 'student', null, 'APX-2026-042', 'Commercial & Sciences', 'cls_ss2a', 'SS2 Student', 0, '');
  await insertUser.run('usr_student2', 'sch_apex', 'Zainab Ibrahim', 'zainab@apexscholars.edunexa.dev', perAccountPw('zainab@apexscholars.edunexa.dev'), '+234 803 555 0202', 'student', null, 'APX-2026-043', 'Commercial & Sciences', 'cls_ss2a', 'SS2 Student', 0, '');
  await insertUser.run('usr_student3', 'sch_apex', 'David Okafor', 'david@apexscholars.edunexa.dev', perAccountPw('david@apexscholars.edunexa.dev'), '+234 803 555 0203', 'student', null, 'APX-2026-044', 'Commercial & Sciences', 'cls_ss2a', 'SS2 Student', 0, '');
  await insertUser.run('usr_parent1', 'sch_apex', 'Engr. Folake Ogunleye', 'parent@apexscholars.edunexa.dev', perAccountPw('parent@apexscholars.edunexa.dev'), '+234 803 555 0301', 'parent', null, 'APX-PAR-042', '', null, 'Guardian', 0, '');

  // Second school users (tenant isolation check)
  await insertUser.run('usr_m_admin', 'sch_meridian', 'Mr. Kunle Balogun', 'hello@meridiantutors.edunexa.dev', perAccountPw('hello@meridiantutors.edunexa.dev'), '+234 809 555 0198', 'school_admin', null, 'MER-ADM-01', 'Management', null, 'Centre Director', 0, '');
  await insertUser.run('usr_m_student', 'sch_meridian', 'Sade Alabi', 'sade@meridiantutors.edunexa.dev', perAccountPw('sade@meridiantutors.edunexa.dev'), '+234 809 555 0210', 'student', null, 'MER-2026-009', 'JAMB Prep', null, 'Candidate', 0, '');

  // Parent-student link
  await db.prepare(`INSERT INTO parent_student_links (id, school_id, parent_id, student_id, relationship) VALUES ('psl_1', 'sch_apex', 'usr_parent1', 'usr_student1', 'Mother')`).run();

  // Academic sessions & terms
  await db.prepare(`
    INSERT INTO academic_sessions (id, school_id, name, start_date, end_date, is_active, status)
    VALUES
      ('ses_apex_26', 'sch_apex', '2026/2027', '2026-09-14', '2027-07-23', 1, 'active'),
      ('ses_mer_26', 'sch_meridian', '2026/2027', '2026-09-01', '2027-06-30', 1, 'active')
  `).run();

  await db.prepare(`
    INSERT INTO terms (id, school_id, academic_session_id, name, start_date, end_date, is_active, next_term_begins)
    VALUES
      ('trm_1', 'sch_apex', 'ses_apex_26', 'First Term', '2026-09-14', '2026-12-18', 1, '2027-01-11'),
      ('trm_2', 'sch_apex', 'ses_apex_26', 'Second Term', '2027-01-11', '2027-04-09', 0, '2027-04-26')
  `).run();

  // Departments & Classes
  await db.prepare(`
    INSERT INTO departments (id, school_id, name, hod_user_id, status)
    VALUES
      ('dep_comm', 'sch_apex', 'Commercial & Sciences', 'usr_teacher1', 'active'),
      ('dep_stem', 'sch_apex', 'Mathematics & ICT', 'usr_teacher2', 'active')
  `).run();

  await db.prepare(`
    INSERT INTO classes (id, school_id, department_id, academic_session_id, name, code, class_teacher_id, status)
    VALUES
      ('cls_ss2a', 'sch_apex', 'dep_comm', 'ses_apex_26', 'SS2 Gold', 'SS2-G', 'usr_teacher1', 'active'),
      ('cls_ss3a', 'sch_apex', 'dep_stem', 'ses_apex_26', 'SS3 Diamond', 'SS3-D', 'usr_teacher2', 'active')
  `).run();

  // Courses
  await db.prepare(`
    INSERT INTO courses (id, school_id, department_id, class_id, academic_session_id, teacher_id, title, code, description, syllabus, thumbnail_url, status)
    VALUES
      ('crs_acc', 'sch_apex', 'dep_comm', 'cls_ss2a', 'ses_apex_26', 'usr_teacher1', 'Financial Accounting', 'ACC-201', 'Double-entry bookkeeping, trial balance, depreciation, and final financial statements.', 'Week 1: Purpose of Accounting\nWeek 2: Double Entry & Ledgers\nWeek 3: Trial Balance Errors\nWeek 4: Depreciation Methods\nWeek 5: Profit & Loss Statements', '/src/assets/images/course_financial_accounting_1797934100710.jpg', 'active'),
      ('crs_mth', 'sch_apex', 'dep_stem', 'cls_ss2a', 'ses_apex_26', 'usr_teacher2', 'Further Mathematics', 'MTH-202', 'Quadratic equations, vectors, coordinate geometry, calculus, and probability distributions.', 'Week 1: Quadratic Theory\nWeek 2: Polynomials\nWeek 3: Trigonometric Identities\nWeek 4: Differentiation Basics\nWeek 5: Integration Applications', '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active'),
      ('crs_csc', 'sch_apex', 'dep_stem', 'cls_ss2a', 'ses_apex_26', 'usr_teacher2', 'Computer Science & Data', 'CSC-204', 'Relational databases, algorithms, web fundamentals, and structured data analysis.', 'Week 1: Data Models\nWeek 2: SQL & Normalization\nWeek 3: Algorithm Efficiency\nWeek 4: Networking Basics\nWeek 5: Security Principles', '/src/assets/images/course_computer_science_1797934101830.jpg', 'active'),
      ('crs_mer_1', 'sch_meridian', NULL, NULL, 'ses_mer_26', 'usr_m_admin', 'UTME Mathematics Intensive', 'JMB-MTH', 'Focused exam preparation covering algebra, geometry, and statistics.', 'Module 1: Algebra\nModule 2: Calculus\nModule 3: Statistics', '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active')
  `).run();

  // Enrollments
  await db.prepare(`
    INSERT INTO course_enrollments (id, school_id, course_id, student_id, progress_percent, last_lesson_id)
    VALUES
      ('enr_1', 'sch_apex', 'crs_acc', 'usr_student1', 68, 'les_2'),
      ('enr_2', 'sch_apex', 'crs_mth', 'usr_student1', 54, 'les_4'),
      ('enr_3', 'sch_apex', 'crs_csc', 'usr_student1', 75, 'les_5'),
      ('enr_4', 'sch_apex', 'crs_acc', 'usr_student2', 80, 'les_2'),
      ('enr_5', 'sch_apex', 'crs_mth', 'usr_student2', 62, 'les_4'),
      ('enr_6', 'sch_apex', 'crs_acc', 'usr_student3', 45, 'les_1'),
      ('enr_7', 'sch_apex', 'crs_mth', 'usr_student3', 48, 'les_4')
  `).run();

  // Lessons (all 5 weeks of CSC-204 aligned to its syllabus)
  await db.prepare(`
    INSERT INTO lessons (id, school_id, course_id, topic_name, title, content, duration_seconds, sort_order, is_published)
    VALUES
      ('les_1', 'sch_apex', 'crs_acc', 'Foundations', 'Purpose & Users of Financial Accounting', 'Learn how accounting records business events, supports financial decision-making, and provides stewardship accountability.', 1800, 1, 1),
      ('les_2', 'sch_apex', 'crs_acc', 'Ledgers', 'Preparing the Trial Balance', 'Step-by-step guide to extracting ledger balances, checking debit/credit totals, and identifying compensating errors.', 2400, 2, 1),
      ('les_3', 'sch_apex', 'crs_acc', 'Adjustments', 'Straight-Line vs Reducing Balance Depreciation', 'Calculate annual depreciation charges, accumulated depreciation schedules, and net book value reporting.', 2100, 3, 1),
      ('les_4', 'sch_apex', 'crs_mth', 'Calculus', 'First Principles & Power Rule Differentiation', 'Differentiate polynomial and rational expressions with worked exam problems.', 2700, 1, 1),
      ('les_csc_w1', 'sch_apex', 'crs_csc', 'Data Models', 'Week 1: Structured Data Models & ER Diagrams', 'Compare hierarchical, document, and relational data models. Map entities, attributes, cardinalities, and one-to-many school schemas.', 1950, 1, 1),
      ('les_5', 'sch_apex', 'crs_csc', 'Databases', 'Week 2: Relational Design & SQL Normalization', 'Master 1NF, 2NF, 3NF, primary keys, foreign keys, and tenant-safe queries.', 2250, 2, 1),
      ('les_csc_w3', 'sch_apex', 'crs_csc', 'Algorithms', 'Week 3: Algorithm Efficiency & Big-O Analysis', 'Analyze time and space complexity across linear search, binary search, sorting algorithms, and database index lookups.', 2400, 3, 1),
      ('les_csc_w4', 'sch_apex', 'crs_csc', 'Networking', 'Week 4: Networking Basics, HTTP & DNS', 'Understand IP addressing, DNS resolution, HTTPS/TLS encryption, REST APIs, and how browsers connect securely to cloud apps.', 2100, 4, 1),
      ('les_csc_w5', 'sch_apex', 'crs_csc', 'Security', 'Week 5: Application Security & Multi-Tenant Privacy', 'Apply password hashing, least-privilege role checks, server-side input validation, MFA, and institutional tenant isolation.', 2340, 5, 1)
  `).run();

  // Learning Materials
  await db.prepare(`
    INSERT INTO learning_materials (id, school_id, course_id, uploaded_by, title, description, file_type, file_size_kb, file_url, allow_download, moderation_status)
    VALUES
      ('mat_1', 'sch_apex', 'crs_acc', 'usr_teacher1', 'Trial Balance Practice Workbook', 'Comprehensive PDF workbook with 15 worked ledger exercises and solutions.', 'PDF', 1840, '#material-workbook-acc-201', 1, 'approved'),
      ('mat_2', 'sch_apex', 'crs_acc', 'usr_teacher1', 'Depreciation Formulas Slide Deck', 'Visual presentation comparing straight-line, sum-of-years, and reducing balance methods.', 'PPTX', 3250, '#material-slides-depr', 1, 'approved'),
      ('mat_3', 'sch_apex', 'crs_mth', 'usr_teacher2', 'Calculus Revision Cheat Sheet', 'Quick reference sheet for derivatives, chain rule, and product rule.', 'PDF', 920, '#material-calc-sheet', 0, 'approved'),
      ('mat_4', 'sch_apex', 'crs_csc', 'usr_teacher2', 'Database Normalization Diagrams', 'Annotated ERD and normalization flow diagrams.', 'DOCX', 1120, '#material-db-diagrams', 1, 'approved')
  `).run();

  // Lecture Progress
  await db.prepare(`
    INSERT INTO lecture_progress (id, school_id, user_id, lesson_id, recording_id, last_position_seconds, duration_seconds, completed)
    VALUES
      ('lp_1', 'sch_apex', 'usr_student1', 'les_1', NULL, 1800, 1800, 1),
      ('lp_2', 'sch_apex', 'usr_student1', 'les_2', NULL, 1020, 2400, 0)
  `).run();

  // Live Classes
  const now = new Date();
  const inTwoHours = new Date(now.getTime() + 2 * 3600_000).toISOString();
  const inThreeHours = new Date(now.getTime() + 3 * 3600_000).toISOString();
  const tomorrow = new Date(now.getTime() + 26 * 3600_000).toISOString();
  const tomorrowEnd = new Date(now.getTime() + 27 * 3600_000).toISOString();
  const startedAgo = new Date(now.getTime() - 15 * 60_000).toISOString();
  const endsSoon = new Date(now.getTime() + 45 * 60_000).toISOString();

  await db.prepare(`
    INSERT INTO live_classes (id, school_id, course_id, class_id, teacher_id, title, description, scheduled_start, scheduled_end, actual_start, status, recording_enabled, is_recording, timezone)
    VALUES
      ('lc_live1', 'sch_apex', 'crs_acc', 'cls_ss2a', 'usr_teacher1', 'Live Clinic: Trial Balance & Suspense Accounts', 'Interactive problem-solving session covering debit/credit reconciliation.', ?, ?, ?, 'live', 1, 1, 'Africa/Lagos'),
      ('lc_sched1', 'sch_apex', 'crs_mth', 'cls_ss2a', 'usr_teacher2', 'Differentiation Applications Workshop', 'Step-by-step stationary points and curve sketching.', ?, ?, NULL, 'scheduled', 1, 0, 'Africa/Lagos'),
      ('lc_sched2', 'sch_apex', 'crs_csc', 'cls_ss2a', 'usr_teacher2', 'SQL Joins & Schema Design Lab', 'Hands-on multi-table querying exercise.', ?, ?, NULL, 'scheduled', 1, 0, 'Africa/Lagos')
  `).run(startedAgo, endsSoon, startedAgo, inTwoHours, inThreeHours, tomorrow, tomorrowEnd);

  // Live Class Recordings
  await db.prepare(`
    INSERT INTO live_class_recordings (id, school_id, live_class_id, course_id, teacher_id, title, storage_url, duration, processing_status, access_permission, allow_download, is_published, size_mb)
    VALUES
      ('rec_1', 'sch_apex', 'lc_live1', 'crs_acc', 'usr_teacher1', 'Double-Entry Bookkeeping Fundamentals (Recorded)', '#recording-acc-101', 2640, 'ready', 'enrolled', 1, 1, 245.5),
      ('rec_2', 'sch_apex', NULL, 'crs_mth', 'usr_teacher2', 'Polynomial Factorisation Review Session', '#recording-mth-102', 1980, 'ready', 'enrolled', 0, 1, 188.2),
      ('rec_3', 'sch_apex', NULL, 'crs_csc', 'usr_teacher2', 'Introduction to Relational Keys & Indexes', '#recording-csc-103', 2310, 'ready', 'enrolled', 1, 1, 212.0)
  `).run();

  // Chat Rooms & Messages
  await db.prepare(`
    INSERT INTO chat_rooms (id, school_id, room_name, room_type, course_id, class_id, live_class_id, created_by)
    VALUES
      ('rm_lc1', 'sch_apex', 'Trial Balance Live Clinic Chat', 'live_class', 'crs_acc', 'cls_ss2a', 'lc_live1', 'usr_teacher1'),
      ('rm_acc', 'sch_apex', 'Financial Accounting Discussion', 'course_discussion', 'crs_acc', 'cls_ss2a', NULL, 'usr_teacher1'),
      ('rm_ss2', 'sch_apex', 'SS2 Gold Class Group', 'class_group', NULL, 'cls_ss2a', NULL, 'usr_teacher1'),
      ('rm_dm1', 'sch_apex', 'Toluwani & Mrs. Eze', 'teacher_student', 'crs_acc', 'cls_ss2a', NULL, 'usr_teacher1')
  `).run();

  await db.prepare(`
    INSERT INTO chat_room_members (id, room_id, user_id, role)
    VALUES
      ('crm_1', 'rm_lc1', 'usr_teacher1', 'moderator'),
      ('crm_2', 'rm_lc1', 'usr_student1', 'member'),
      ('crm_3', 'rm_lc1', 'usr_student2', 'member'),
      ('crm_4', 'rm_acc', 'usr_teacher1', 'moderator'),
      ('crm_5', 'rm_acc', 'usr_student1', 'member'),
      ('crm_6', 'rm_acc', 'usr_student2', 'member'),
      ('crm_7', 'rm_ss2', 'usr_teacher1', 'moderator'),
      ('crm_8', 'rm_ss2', 'usr_student1', 'member'),
      ('crm_9', 'rm_ss2', 'usr_student2', 'member'),
      ('crm_10', 'rm_ss2', 'usr_student3', 'member'),
      ('crm_11', 'rm_dm1', 'usr_teacher1', 'moderator'),
      ('crm_12', 'rm_dm1', 'usr_student1', 'member')
  `).run();

  await db.prepare(`
    INSERT INTO chat_messages (id, room_id, sender_id, message, is_announcement)
    VALUES
      ('msg_1', 'rm_lc1', 'usr_teacher1', 'Welcome to our Trial Balance clinic! Keep your ledgers open and raise your hand if you have a question.', 1),
      ('msg_2', 'rm_lc1', 'usr_student2', 'Good morning ma! Should carriage inwards always be placed on the debit side?', 0),
      ('msg_3', 'rm_acc', 'usr_teacher1', 'Reminder: please review Slide 14 of the Depreciation deck before Friday''s CA test.', 1)
  `).run();

  // Timetable
  await db.prepare(`
    INSERT INTO timetable_entries (id, school_id, class_id, course_id, teacher_id, day_of_week, start_time, end_time, location, status)
    VALUES
      ('tt_1', 'sch_apex', 'cls_ss2a', 'crs_acc', 'usr_teacher1', 'Monday', '08:30', '09:30', 'Live Classroom A', 'published'),
      ('tt_2', 'sch_apex', 'cls_ss2a', 'crs_mth', 'usr_teacher2', 'Monday', '10:00', '11:00', 'Room 204', 'published'),
      ('tt_3', 'sch_apex', 'cls_ss2a', 'crs_csc', 'usr_teacher2', 'Tuesday', '09:00', '10:00', 'ICT Lab 1', 'published'),
      ('tt_4', 'sch_apex', 'cls_ss2a', 'crs_acc', 'usr_teacher1', 'Wednesday', '11:00', '12:00', 'Live Classroom A', 'published'),
      ('tt_5', 'sch_apex', 'cls_ss2a', 'crs_mth', 'usr_teacher2', 'Thursday', '08:30', '09:30', 'Room 204', 'published'),
      ('tt_6', 'sch_apex', 'cls_ss2a', 'crs_csc', 'usr_teacher2', 'Friday', '10:30', '11:30', 'Online Classroom', 'published')
  `).run();

  // Attendance
  const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
  const insertAtt = db.prepare(`INSERT INTO attendance_records (id, school_id, class_id, course_id, student_id, recorded_by, attendance_date, status, source) VALUES (?, 'sch_apex', 'cls_ss2a', 'crs_acc', ?, 'usr_teacher1', ?, ?, 'manual')`);
  for (let idx = 0; idx < dates.length; idx++) {
    const d = dates[idx];
    await insertAtt.run(`att_s1_${idx}`, 'usr_student1', d, idx === 3 ? 'late' : 'present');
    await insertAtt.run(`att_s2_${idx}`, 'usr_student2', d, 'present');
    await insertAtt.run(`att_s3_${idx}`, 'usr_student3', d, idx === 2 ? 'absent' : 'present');
  }

  // Announcements
  await db.prepare(`
    INSERT INTO announcements (id, school_id, author_id, course_id, title, body, audience, status)
    VALUES
      ('ann_1', 'sch_apex', 'usr_sadmin', NULL, 'First Term Examination Timetable Released', 'First Term examinations begin on December 28, 2026. All students should verify their timetable and settle outstanding laboratory fees.', 'all', 'published'),
      ('ann_2', 'sch_apex', 'usr_teacher1', 'crs_acc', 'Depreciation Case Study Submission Extended', 'You now have until Friday at 5:00 PM Africa/Lagos time to upload your depreciation schedule.', 'students', 'published')
  `).run();

  // Grading Policy (weightings sum strictly to 100%)
  await db.prepare(`
    INSERT INTO grading_policies (id, school_id, academic_session_id, name, grading_scale, assessment_weightings, pass_mark, rounding_rule, is_active)
    VALUES
      ('gp_apex', 'sch_apex', 'ses_apex_26', 'Standard WAEC-Aligned Policy',
        ?, ?, 50, 'nearest_integer', 1)
  `).run(
    JSON.stringify([
      { grade: 'A', min: 75, max: 100, remark: 'Excellent' },
      { grade: 'B', min: 65, max: 74, remark: 'Very Good' },
      { grade: 'C', min: 55, max: 64, remark: 'Credit' },
      { grade: 'D', min: 50, max: 54, remark: 'Pass' },
      { grade: 'F', min: 0, max: 49, remark: 'Needs Support' },
    ]),
    JSON.stringify({ assignment: 10, test: 20, midterm: 20, final_exam: 50 })
  );

  // Assessments & Questions
  const windowStart = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const windowEnd = new Date(now.getTime() + 7 * 24 * 3600_000).toISOString();

  await db.prepare(`
    INSERT INTO assessments (id, school_id, academic_session_id, term_id, class_id, course_id, teacher_id, title, assessment_type, description, instructions, total_marks, pass_mark, start_time, end_time, duration_minutes, randomize_questions, allow_multiple_attempts, show_results_immediately, allow_review_after_submit, status)
    VALUES
      ('asm_ca1', 'sch_apex', 'ses_apex_26', 'trm_1', 'cls_ss2a', 'crs_acc', 'usr_teacher1', 'Financial Accounting CA Test 1', 'class_test', 'Timed objective and short-answer assessment on double entry, trial balance, and depreciation.', 'Read every question carefully. Your answers auto-save continuously and submit automatically when the server timer expires.', 20, 10, ?, ?, 20, 0, 1, 1, 1, 'active'),
      ('asm_exam1', 'sch_apex', 'ses_apex_26', 'trm_1', 'cls_ss2a', 'crs_mth', 'usr_teacher2', 'Further Mathematics Mid-Term Examination', 'midterm', 'Formal mid-term covering calculus and quadratic theory.', 'No external assistance permitted. AI assistant is restricted during active examinations.', 50, 25, ?, ?, 45, 1, 0, 0, 0, 'published')
  `).run(windowStart, windowEnd, windowStart, windowEnd);

  const insertQ = db.prepare(`
    INSERT INTO questions (id, school_id, assessment_id, subject, topic, class_level, question_text, question_type, marks, options, correct_answer, explanation, difficulty, is_bank_item)
    VALUES (?, 'sch_apex', ?, ?, ?, 'SS2', ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  await insertQ.run('q_1', 'asm_ca1', 'Financial Accounting', 'Double Entry', 'Which side of a ledger account records an increase in an asset?', 'mcq', 4, JSON.stringify(['Debit side', 'Credit side', 'Journal folio', 'Suspense side']), 'Debit side', 'Assets carry normal debit balances, so increases are debited.', 'easy', 1);
  await insertQ.run('q_2', 'asm_ca1', 'Financial Accounting', 'Trial Balance', 'A trial balance that agrees guarantees that zero accounting errors occurred.', 'true_false', 4, JSON.stringify(['True', 'False']), 'False', 'Errors of omission, commission, and compensating errors still allow a trial balance to agree.', 'easy', 1);
  await insertQ.run('q_3', 'asm_ca1', 'Financial Accounting', 'Depreciation', 'Select ALL methods used to calculate asset depreciation.', 'multiple_select', 4, JSON.stringify(['Straight-line method', 'Reducing balance method', 'LIFO inventory method', 'Sum-of-the-years-digits']), JSON.stringify(['Straight-line method', 'Reducing balance method', 'Sum-of-the-years-digits']), 'LIFO is an inventory valuation method, not a depreciation method.', 'medium', 1);
  await insertQ.run('q_4', 'asm_ca1', 'Financial Accounting', 'Financial Statements', 'The accounting equation is Assets = ______ + Equity.', 'fill_blank', 4, JSON.stringify([]), 'Liabilities', "Assets equal Liabilities plus Owner's Equity.", 'easy', 1);
  await insertQ.run('q_5', 'asm_ca1', 'Financial Accounting', 'Foundations', 'Explain the purpose of financial accounting for business decision-making.', 'essay', 4, JSON.stringify([]), '', 'Award marks for recording transactions, stewardship, profitability tracking, and supporting stakeholder decision-making.', 'medium', 1);

  await insertQ.run('q_6', 'asm_exam1', 'Further Mathematics', 'Calculus', 'What is the derivative of f(x) = 3x² + 5x - 7?', 'mcq', 10, JSON.stringify(['6x + 5', '3x + 5', '6x - 7', '3x² + 5']), '6x + 5', 'Apply the power rule term by term.', 'easy', 1);
  await insertQ.run('q_7', 'asm_exam1', 'Further Mathematics', 'Quadratics', 'Match each discriminant condition with its root nature.', 'matching', 10, JSON.stringify({ left: ['b² - 4ac > 0', 'b² - 4ac = 0', 'b² - 4ac < 0'], right: ['Two distinct real roots', 'Repeated real root', 'Complex conjugate roots'] }), JSON.stringify({ 'b² - 4ac > 0': 'Two distinct real roots', 'b² - 4ac = 0': 'Repeated real root', 'b² - 4ac < 0': 'Complex conjugate roots' }), 'Standard quadratic discriminant classification.', 'medium', 1);
  await insertQ.run('q_8', 'asm_exam1', 'Further Mathematics', 'Algebra', 'State briefly what a stationary point on a curve represents.', 'short_answer', 15, JSON.stringify([]), 'Where the first derivative equals zero', 'At a stationary point dy/dx = 0.', 'medium', 1);
  await insertQ.run('q_9', 'asm_exam1', 'Further Mathematics', 'Calculus', 'Upload your worked solution sheet showing the curve sketch and turning points.', 'file_upload', 15, JSON.stringify([]), '', 'Check gradient sign changes and intercepts.', 'hard', 1);

  // Assignments & Submissions
  const deadlineNextWeek = new Date(now.getTime() + 5 * 24 * 3600_000).toISOString();
  const deadlineYesterday = new Date(now.getTime() - 24 * 3600_000).toISOString();

  await db.prepare(`
    INSERT INTO assignments (id, school_id, course_id, class_id, teacher_id, title, instructions, accepted_formats, opening_date, deadline, total_marks, allow_late_submission, allow_resubmission, status)
    VALUES
      ('asg_1', 'sch_apex', 'crs_acc', 'cls_ss2a', 'usr_teacher1', 'Depreciation Schedule Case Study', 'Prepare a 4-year depreciation schedule for a delivery van costing ₦8,500,000 with salvage value ₦500,000 using both straight-line and reducing balance methods.', 'PDF,DOCX,TXT', '2026-12-10T08:00:00Z', ?, 20, 1, 1, 'published'),
      ('asg_2', 'sch_apex', 'crs_csc', 'cls_ss2a', 'usr_teacher2', 'Multi-Tenant Schema Normalization Report', 'Explain why every table in a school SaaS database requires school_id scoping and draw the core relationships.', 'PDF,DOCX', '2026-12-08T08:00:00Z', ?, 25, 1, 1, 'published')
  `).run(deadlineNextWeek, deadlineYesterday);

  await db.prepare(`
    INSERT INTO assignment_submissions (id, assignment_id, student_id, submission_text, attachment_name, status, marks_awarded, feedback)
    VALUES
      ('subm_1', 'asg_1', 'usr_student2', 'Annual straight-line depreciation is (8,500,000 - 500,000) / 4 = ₦2,000,000 per year. Year 4 NBV equals ₦500,000.', 'zainab_depreciation.pdf', 'submitted', NULL, ''),
      ('subm_2', 'asg_2', 'usr_student1', 'Every tenant record stores school_id and backend queries always filter by the authenticated user''s school_id so cross-school data leaks are impossible.', 'toluwani_schema.pdf', 'graded', 22, 'Clear explanation of multi-tenant isolation and indexing.')
  `).run();

  // Student Results across workflow states
  await db.prepare(`
    INSERT INTO student_results (id, school_id, student_id, class_id, subject_id, academic_session_id, term_id, assignment_score, test_score, midterm_score, exam_score, total_score, grade, remarks, teacher_comment, status, approved_by, published_at)
    VALUES
      ('res_1', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 9, 17, 16, 41, 83, 'A', 'Excellent', 'Strong grasp of double entry and trial balance reconciliation.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_2', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_mth', 'ses_apex_26', 'trm_1', 8, 15, 14, 37, 74, 'B', 'Very Good', 'Consistent accuracy; revise chain rule edge cases.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_3', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_csc', 'ses_apex_26', 'trm_1', 9, 18, 17, 42, 86, 'A', 'Excellent', 'Outstanding relational modeling and SQL clarity.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_4', 'sch_apex', 'usr_student2', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 9, 18, 17, 40, 84, 'A', 'Excellent', 'Ready for administrator review.', 'submitted_for_approval', NULL, NULL),
      ('res_5', 'sch_apex', 'usr_student3', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 6, 10, 9, 21, 46, 'F', 'Needs Support', 'Recommended for afternoon remedial clinic.', 'submitted_for_approval', NULL, NULL)
  `).run();

  // Report Card
  await db.prepare(`
    INSERT INTO report_cards (id, school_id, student_id, academic_session_id, term_id, average_score, overall_grade, attendance_summary, teacher_comment, principal_comment, status)
    VALUES
      ('rc_1', 'sch_apex', 'usr_student1', 'ses_apex_26', 'trm_1', 81.0, 'A', '4/5 Present · 1 Late · 0 Absent (100% Attended)', 'Toluwani demonstrates strong analytical consistency across all three core subjects.', 'Commendable first term performance. Keep up the discipline.', 'published')
  `).run();

  // Fees & Payments
  await db.prepare(`
    INSERT INTO fee_categories (id, school_id, name, amount, due_date)
    VALUES
      ('fc_tuition', 'sch_apex', 'First Term Tuition Fee', 250000, '2026-12-30'),
      ('fc_ict', 'sch_apex', 'Digital Classroom & Lab Levy', 35000, '2026-12-30')
  `).run();

  await db.prepare(`
    INSERT INTO student_fees (id, school_id, student_id, category_id, invoice_number, amount_due, amount_paid, due_date, status)
    VALUES
      ('sf_1', 'sch_apex', 'usr_student1', 'fc_tuition', 'INV-APX-2026-042', 250000, 200000, '2026-12-30', 'partial'),
      ('sf_2', 'sch_apex', 'usr_student1', 'fc_ict', 'INV-APX-2026-043', 35000, 35000, '2026-12-30', 'paid'),
      ('sf_3', 'sch_apex', 'usr_student2', 'fc_tuition', 'INV-APX-2026-044', 250000, 250000, '2026-12-30', 'paid')
  `).run();

  await db.prepare(`
    INSERT INTO payments (id, school_id, subscription_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, verified_at, created_at)
    VALUES
      ('pay_1', 'sch_apex', 'sub_apex', NULL, 'ENX-SUB-20260115-01', 1800000, 'NGN', 'bank_transfer', 'subscription', 'successful', '2026-01-15T10:20:00Z', '2026-01-15T10:15:00Z'),
      ('pay_2', 'sch_apex', NULL, 'sf_1', 'ENX-FEE-20261110-42', 200000, 'NGN', 'card', 'school_fee', 'successful', '2026-11-10T14:05:00Z', '2026-11-10T14:04:00Z'),
      ('pay_3', 'sch_apex', NULL, 'sf_2', 'ENX-FEE-20261112-43', 35000, 'NGN', 'card', 'school_fee', 'successful', '2026-11-12T09:30:00Z', '2026-11-12T09:29:00Z'),
      ('pay_4', 'sch_apex', 'sub_apex', NULL, 'ENX-SUB-20260615-02', 180000, 'NGN', 'card', 'addon', 'successful', '2026-06-15T11:00:00Z', '2026-06-15T10:58:00Z'),
      ('pay_5', 'sch_meridian', 'sub_meridian', NULL, 'ENX-SUB-20261215-09', 270000, 'NGN', 'card', 'subscription', 'pending', NULL, '2026-12-15T16:40:00Z')
  `).run();

  // Promotions
  await db.prepare(`
    INSERT INTO promotions (id, name, code, discount_type, discount_value, applicable_plan_id, start_date, expiry_date, usage_limit, usage_count, status)
    VALUES
      ('prm_1', 'New School Launch Offer', 'WELCOME20', 'percentage', 20, 'plan_standard', '2026-01-01', '2027-06-30', 200, 14, 'active'),
      ('prm_2', 'Termly Upgrade Discount', 'TERMLY10', 'percentage', 10, 'plan_premium', '2026-01-01', '2027-12-31', 100, 6, 'active')
  `).run();

  // Feature Flags
  const flags = [
    ['ff_live', 'live_video', 'Live Video Classrooms', 'Real-time multi-party classrooms and screen sharing', 1, 'selected_plans'],
    ['ff_chat', 'chat_rooms', 'Real-Time Chat Rooms', 'Course discussions, live class chat, and permitted DMs', 1, 'selected_plans'],
    ['ff_exams', 'online_exams', 'Online Examinations', 'Server-timed assessments with auto-save and auto-grading', 1, 'all'],
    ['ff_rec', 'recording_library', 'Recording Library', 'Recorded live class hosting and resume playback', 1, 'selected_plans'],
    ['ff_reports', 'report_cards', 'Digital Report Cards', 'PDF and printable institutional report cards', 1, 'all'],
    ['ff_ai', 'ai_assistance', 'AI Assistance Engine', 'Centralized role-aware AI copilot, generators, and grading hints', 1, 'all'],
    ['ff_analytics', 'advanced_analytics', 'Advanced Analytics', 'Cross-term comparisons and early risk detection', 1, 'selected_plans'],
  ];
  const insertFlag = db.prepare(`INSERT INTO feature_flags (id, feature_name, label, description, enabled, scope, plan_ids) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const f of flags) {
    await insertFlag.run(f[0], f[1], f[2], f[3], f[4], f[5], f[5] === 'selected_plans' ? JSON.stringify(['plan_pro', 'plan_premium']) : '[]');
  }

  // Notifications
  await db.prepare(`
    INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section, is_read)
    VALUES
      ('ntf_1', 'sch_apex', 'usr_student1', 'live_class', 'Live Class In Progress', 'Mrs. Chidinma Eze started Trial Balance & Suspense Accounts.', 'live_classes', 0),
      ('ntf_2', 'sch_apex', 'usr_student1', 'assignment', 'Assignment Due Soon', 'Depreciation Schedule Case Study is due in 5 days.', 'assignments', 0),
      ('ntf_3', 'sch_apex', 'usr_student1', 'result', 'First Term Results Published', 'Your approved First Term report card is now ready to download.', 'results', 1),
      ('ntf_4', 'sch_apex', 'usr_sadmin', 'approval', 'Results Awaiting Approval', '2 Financial Accounting results have been submitted for approval.', 'results', 0),
      ('ntf_5', 'sch_apex', 'usr_teacher1', 'submission', 'New Assignment Submission', 'Zainab Ibrahim submitted Depreciation Schedule Case Study.', 'assignments', 0),
      ('ntf_6', 'sch_apex', 'usr_parent1', 'fee', 'Tuition Balance Reminder', '₦50,000 remains on Toluwani Ogunleye''s First Term Tuition invoice.', 'fees', 0)
  `).run();

  const hasGlobalSeed = globalPwRaw.length >= 10;

  // Support Tickets
  await db.prepare(`
    INSERT INTO support_tickets (id, ticket_ref, school_id, user_id, subject, description, category, priority, status, assigned_to)
    VALUES
      ('tkt_1', 'ENX-TKT-1042', 'sch_apex', 'usr_sadmin', 'Custom Report Card Crest Placement', 'Requesting confirmation on PNG dimensions for uploading our school crest onto printed report cards.', 'Academic Setup', 'medium', 'in_progress', ?),
      ('tkt_2', 'ENX-TKT-1043', 'sch_meridian', 'usr_m_admin', 'Upgrade Quote for Standard Plan', 'We expect 180 JAMB candidates next term and want to review quarterly per-student pricing (₦3,000/student) with WELCOME20.', 'Billing', 'high', 'open', NULL)
  `).run(hasGlobalSeed ? 'usr_global' : null);

  await db.prepare(`
    INSERT INTO ticket_messages (id, ticket_id, sender_id, message)
    VALUES ('tm_1', 'tkt_1', 'usr_sadmin', 'Hello team, please advise on optimal logo aspect ratio for A4 report cards.')
  `).run();

  if (hasGlobalSeed) {
    await db.prepare(`
      INSERT INTO ticket_messages (id, ticket_id, sender_id, message)
      VALUES ('tm_2', 'tkt_1', 'usr_global', 'We recommend a square or 4:1 transparent PNG at 300 DPI. You can update it under School Settings.')
    `).run();
  }

  // Audit Logs
  await db.prepare(`
    INSERT INTO audit_logs (id, school_id, administrator_id, administrator_name, action, resource_type, resource_id, previous_value, new_value, reason)
    VALUES ('aud_1', 'sch_apex', 'usr_sadmin', 'Dr. Babatunde Adeyemi', 'result.published', 'student_result', 'res_1', 'approved', 'published', 'End of First Term release')
  `).run();

  if (hasGlobalSeed) {
    await db.prepare(`
      INSERT INTO audit_logs (id, school_id, administrator_id, administrator_name, action, resource_type, resource_id, previous_value, new_value, reason)
      VALUES
        ('aud_2', 'sch_apex', 'usr_global', 'Platform Administrator', 'subscription.verified', 'subscription', 'sub_apex', 'pending', 'active', 'Annual bank transfer verified'),
        ('aud_3', NULL, 'usr_global', 'Platform Administrator', 'feature_flag.updated', 'feature_flag', 'ff_ai', 'disabled', 'enabled', 'Platform AI rollout enabled')
    `).run();
  }

  // AI Requests seed
  await db.prepare(`
    INSERT INTO ai_requests (id, school_id, user_id, module, request_type, provider, model, usage_amount, estimated_cost, latency_ms, status)
    VALUES
      ('air_1', 'sch_apex', 'usr_teacher1', 'examinations', 'generate_questions', 'gemini', 'gemini-helium', 3, 0.008, 1240, 'success'),
      ('air_2', 'sch_apex', 'usr_student1', 'courses', 'assistant_chat', 'gemini', 'gemini-helium', 1, 0.002, 820, 'success'),
      ('air_3', 'sch_apex', 'usr_sadmin', 'results', 'analytics_summary', 'gemini', 'gemini-helium', 2, 0.005, 1105, 'success')
  `).run();

  // Platform settings
  const settings: Array<[string, string]> = [
    ['platform_name', 'EduNexa'],
    ['platform_description', 'Integrated multi-tenant video learning, live classroom, and school management platform.'],
    ['contact_email', 'support@edunexa.dev'],
    ['support_phone', '+234 800 EDUNEXA'],
    ['default_timezone', 'Africa/Lagos'],
    ['default_currency', 'NGN'],
    ['maintenance_mode', 'false'],
  ];
  const insertSet = db.prepare('INSERT INTO platform_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of settings) await insertSet.run(k, v);
}

// Idempotent backfill so existing Turso / SQLite databases have all 5 CSC-204 lessons
// matching the 5-week syllabus without altering user records.
async function syncCourseLessons(): Promise<void> {
  const csc = (await db.prepare(`SELECT id, school_id FROM courses WHERE id = 'crs_csc'`).get()) as
    | { id: string; school_id: string }
    | undefined;
  if (!csc) return;

  const cscLessons: Array<[string, string, string, string, number, number]> = [
    ['les_csc_w1', 'Data Models', 'Week 1: Structured Data Models & ER Diagrams', 'Compare hierarchical, document, and relational data models. Map entities, attributes, cardinalities, and one-to-many school schemas.', 1950, 1],
    ['les_5', 'Databases', 'Week 2: Relational Design & SQL Normalization', 'Master 1NF, 2NF, 3NF, primary keys, foreign keys, and tenant-safe queries.', 2250, 2],
    ['les_csc_w3', 'Algorithms', 'Week 3: Algorithm Efficiency & Big-O Analysis', 'Analyze time and space complexity across linear search, binary search, sorting algorithms, and database index lookups.', 2400, 3],
    ['les_csc_w4', 'Networking', 'Week 4: Networking Basics, HTTP & DNS', 'Understand IP addressing, DNS resolution, HTTPS/TLS encryption, REST APIs, and how browsers connect securely to cloud apps.', 2100, 4],
    ['les_csc_w5', 'Security', 'Week 5: Application Security & Multi-Tenant Privacy', 'Apply password hashing, least-privilege role checks, server-side input validation, MFA, and institutional tenant isolation.', 2340, 5],
  ];

  for (const [id, topic, title, content, duration, sortOrder] of cscLessons) {
    const existing = await db.prepare('SELECT id FROM lessons WHERE id = ?').get(id);
    if (!existing) {
      await db.prepare(`
        INSERT INTO lessons (id, school_id, course_id, topic_name, title, content, duration_seconds, sort_order, is_published)
        VALUES (?, ?, 'crs_csc', ?, ?, ?, ?, ?, 1)
      `).run(id, csc.school_id, topic, title, content, duration, sortOrder);
    } else if (id === 'les_5') {
      await db.prepare(`UPDATE lessons SET title = ?, sort_order = 2, topic_name = 'Databases' WHERE id = 'les_5'`).run(title);
    }
  }
}

// Idempotent update to migrate legacy contact email setting from .edu to .dev
async function syncContactSettings(): Promise<void> {
  try {
    await db.prepare(`UPDATE platform_settings SET value = 'support@edunexa.dev', updated_at = datetime('now') WHERE key = 'contact_email' AND value LIKE '%.edu'`).run();
    await db.prepare(`UPDATE support_tickets SET description = REPLACE(description, 'edunexa.edu', 'edunexa.dev') WHERE description LIKE '%edunexa.edu%'`).run();
  } catch {
    // Non-fatal
  }
}

let initPromise: Promise<void> | null = null;
export function ensureDbReady(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await initSchema();
      await seedIfEmpty();
      await syncSubscriptionPlans();
      await syncCourseLessons();
      await syncContactSettings();
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}
