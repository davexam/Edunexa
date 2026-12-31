// server/app.ts
import express from "express";

// server/routes/publicAndAuth.ts
import crypto3 from "node:crypto";
import { Router } from "express";
import { z } from "zod";

// server/db.ts
import { createClient } from "@libsql/client";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY);
function getRemoteUrl() {
  return (process.env.TURSO_DATABASE_URL || "").trim().replace(/^["']|["']$/g, "");
}
function getAuthToken() {
  const token = (process.env.TURSO_AUTH_TOKEN || "").trim().replace(/^["']|["']$/g, "");
  return token || void 0;
}
var isRemoteDb = Boolean(getRemoteUrl());
var cachedClient = null;
var cachedUrl = "";
function getLibsqlClient() {
  const remoteUrl = getRemoteUrl();
  if (remoteUrl) {
    if (!/^(libsql|https?|wss?|file):/i.test(remoteUrl)) {
      const err = new Error("TURSO_DATABASE_URL must start with libsql://, https://, or wss://.");
      err.code = "DB_CONFIG_ERROR";
      throw err;
    }
    if (cachedClient && cachedUrl === remoteUrl) return cachedClient;
    cachedUrl = remoteUrl;
    cachedClient = createClient({
      url: remoteUrl,
      authToken: getAuthToken()
    });
    return cachedClient;
  }
  if (isServerless) {
    const err = new Error(
      "Database is not configured. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Project Settings \u2192 Environment Variables, then redeploy."
    );
    err.code = "DB_CONFIG_ERROR";
    throw err;
  }
  const DATA_DIR = path.resolve(process.cwd(), "data");
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const localUrl = `file:${path.join(DATA_DIR, "edunexa.sqlite")}`;
  if (cachedClient && cachedUrl === localUrl) return cachedClient;
  cachedUrl = localUrl;
  cachedClient = createClient({ url: localUrl });
  return cachedClient;
}
async function getDbStatus() {
  const remoteUrl = getRemoteUrl();
  if (!remoteUrl && isServerless) {
    return {
      mode: "unconfigured",
      configured: false,
      connected: false,
      error: "TURSO_DATABASE_URL is not set in Vercel Environment Variables."
    };
  }
  try {
    const client = getLibsqlClient();
    await client.execute("SELECT 1");
    return {
      mode: remoteUrl ? "turso" : "local_sqlite",
      configured: true,
      connected: true
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to reach database.";
    return {
      mode: remoteUrl ? "turso" : "local_sqlite",
      configured: Boolean(remoteUrl || !isServerless),
      connected: false,
      error: message
    };
  }
}
function normalizeArgs(rawArgs) {
  return rawArgs.map((a) => {
    if (a === void 0) return null;
    if (typeof a === "boolean") return a ? 1 : 0;
    return a;
  });
}
var db = {
  async exec(sql) {
    await getLibsqlClient().executeMultiple(sql);
  },
  prepare(sql) {
    return {
      async get(...args) {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        if (!res.rows.length) return void 0;
        return { ...res.rows[0] };
      },
      async all(...args) {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        return res.rows.map((r) => ({ ...r }));
      },
      async run(...args) {
        const res = await getLibsqlClient().execute({ sql, args: normalizeArgs(args) });
        return { changes: res.rowsAffected, lastInsertRowid: res.lastInsertRowid };
      }
    };
  }
};
function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}
async function initSchema() {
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
  const migrations = [
    "ALTER TABLE live_class_participants ADD COLUMN last_seen_at TEXT",
    "ALTER TABLE subscription_plans ADD COLUMN term_price REAL NOT NULL DEFAULT 0",
    "ALTER TABLE subscription_plans ADD COLUMN billing_model TEXT NOT NULL DEFAULT 'per_student'",
    "ALTER TABLE subscription_plans ADD COLUMN included_features TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE subscriptions ADD COLUMN student_count INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE payments ADD COLUMN idempotency_key TEXT",
    "ALTER TABLE payments ADD COLUMN provider_reference TEXT",
    "ALTER TABLE payments ADD COLUMN updated_at TEXT",
    "ALTER TABLE users ADD COLUMN mfa_type TEXT NOT NULL DEFAULT 'totp_or_code'"
  ];
  for (const stmt of migrations) {
    try {
      await db.prepare(stmt).run();
    } catch {
    }
  }
}
var INSTITUTIONAL_PLANS = [
  {
    id: "plan_basic",
    name: "Basic",
    description: "Essential digital school administration, attendance, materials, and assignments \u2014 teachers included free.",
    monthly_price: 500,
    term_price: 1500,
    annual_price: 6e3,
    billing_model: "per_student",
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
      priority_support: false
    }),
    included_features: JSON.stringify([
      "School administrator dashboard",
      "Student and teacher dashboards",
      "Student and teacher registration",
      "Attendance management",
      "Course materials",
      "Assignment management",
      "Basic academic records",
      "School announcements"
    ])
  },
  {
    id: "plan_standard",
    name: "Standard",
    description: "Everything in Basic, plus CBT exams, automated grading, report cards, parent portal, fees, and basic AI.",
    monthly_price: 1e3,
    term_price: 3e3,
    annual_price: 12e3,
    billing_model: "per_student",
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
      priority_support: false
    }),
    included_features: JSON.stringify([
      "Everything in Basic, plus:",
      "Parent dashboard",
      "Online examinations and CBT",
      "Automated grading",
      "Digital report cards",
      "School fee management",
      "Basic AI learning assistant",
      "Student performance tracking"
    ])
  },
  {
    id: "plan_pro",
    name: "Pro",
    description: "Everything in Standard, plus live video classes, chat, recorded lectures, advanced AI tutoring, and analytics.",
    monthly_price: 5e3,
    term_price: 15e3,
    annual_price: 6e4,
    billing_model: "per_student",
    student_limit: 5e3,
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
      priority_support: false
    }),
    included_features: JSON.stringify([
      "Everything in Standard, plus:",
      "Live video classes",
      "Live chat and messaging",
      "Recorded lectures",
      "Advanced AI tutoring",
      "AI-generated practice questions",
      "Advanced performance analytics",
      "Personalised learning recommendations"
    ])
  },
  {
    id: "plan_premium",
    name: "Premium",
    description: "Everything in Pro, plus personalised AI study plans, AI exam generators, custom branding, and priority support.",
    monthly_price: 1e4,
    term_price: 3e4,
    annual_price: 12e4,
    billing_model: "per_student",
    student_limit: 1e4,
    teacher_limit: 1e3,
    admin_limit: 50,
    storage_limit: 1048576,
    live_class_limit: 500,
    live_participant_limit: 500,
    recording_allowance_mb: 512e3,
    assessment_allowance: 1e4,
    ai_quota_limit: 1e4,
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
      priority_support: true
    }),
    included_features: JSON.stringify([
      "Everything in Pro, plus:",
      "Advanced AI-powered learning",
      "Personalised AI study plans",
      "AI-generated examinations and assignments",
      "Advanced institutional analytics",
      "Custom school branding",
      "Advanced reporting",
      "Priority technical support"
    ])
  }
];
async function syncSubscriptionPlans() {
  await db.prepare(`UPDATE subscription_plans SET status = 'archived' WHERE id IN ('plan_trial', 'plan_enterprise')`).run();
  for (const p of INSTITUTIONAL_PLANS) {
    const existing = await db.prepare("SELECT id FROM subscription_plans WHERE id = ?").get(p.id);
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
        p.name,
        p.description,
        p.monthly_price,
        p.term_price,
        p.annual_price,
        p.billing_model,
        p.student_limit,
        p.teacher_limit,
        p.admin_limit,
        p.storage_limit,
        p.live_class_limit,
        p.live_participant_limit,
        p.recording_allowance_mb,
        p.assessment_allowance,
        p.ai_quota_limit,
        p.trial_duration_days,
        p.feature_configuration,
        p.included_features,
        p.id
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
        p.id,
        p.name,
        p.description,
        p.monthly_price,
        p.term_price,
        p.annual_price,
        p.billing_model,
        p.student_limit,
        p.teacher_limit,
        p.admin_limit,
        p.storage_limit,
        p.live_class_limit,
        p.live_participant_limit,
        p.recording_allowance_mb,
        p.assessment_allowance,
        p.ai_quota_limit,
        p.trial_duration_days,
        p.feature_configuration,
        p.included_features
      );
    }
  }
  await db.prepare(`
    UPDATE feature_flags SET plan_ids = ? WHERE feature_name IN ('recording_library', 'advanced_analytics')
  `).run(JSON.stringify(["plan_pro", "plan_premium"]));
  await db.prepare(`UPDATE subscriptions SET plan_id = 'plan_basic' WHERE id = 'sub_meridian' AND plan_id = 'plan_trial'`).run();
}
async function seedIfEmpty() {
  const existing = await db.prepare("SELECT COUNT(*) as c FROM schools").get();
  if ((existing?.c ?? 0) > 0) return;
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
      p.id,
      p.name,
      p.description,
      p.monthly_price,
      p.term_price,
      p.annual_price,
      p.billing_model,
      p.student_limit,
      p.teacher_limit,
      p.admin_limit,
      p.storage_limit,
      p.live_class_limit,
      p.live_participant_limit,
      p.recording_allowance_mb,
      p.assessment_allowance,
      p.ai_quota_limit,
      p.trial_duration_days,
      p.feature_configuration,
      p.included_features
    );
  }
  const adminRoles = [
    ["ar_super", "Super Administrator", "Full platform configuration authority, security, and subscriptions.", JSON.stringify(["*"])],
    ["ar_finance", "Finance Administrator", "Payments, revenue reports, and authorized refunds.", JSON.stringify(["payments", "revenue", "refunds"])],
    ["ar_support", "Support Administrator", "Support tickets and school assistance.", JSON.stringify(["tickets", "schools:view"])],
    ["ar_tech", "Technical Administrator", "System monitoring and infrastructure incident response.", JSON.stringify(["monitoring", "live_infra", "storage"])],
    ["ar_academic", "Academic Administrator", "Platform academic templates and feature configuration.", JSON.stringify(["academic_oversight", "features"])]
  ];
  const insertAdminRole = db.prepare("INSERT INTO admin_roles (id, role_name, description, permissions) VALUES (?, ?, ?, ?)");
  for (const ar of adminRoles) await insertAdminRole.run(ar[0], ar[1], ar[2], ar[3]);
  await db.prepare(`
    INSERT INTO schools (id, school_name, school_logo, institution_type, email, phone, address, state, country, timezone, currency, status)
    VALUES
      ('sch_apex', 'Apex Scholars Academy', '', 'Secondary School', 'admin@apexscholars.edunexa.dev', '+234 803 555 0142', '14 Admiralty Way, Lekki Phase 1', 'Lagos', 'Nigeria', 'Africa/Lagos', 'NGN', 'active'),
      ('sch_meridian', 'Meridian Tutorial Centre', '', 'Tutorial Centre', 'hello@meridiantutors.edunexa.dev', '+234 809 555 0198', '28 Bodija Estate Road', 'Oyo', 'Nigeria', 'Africa/Lagos', 'NGN', 'trial')
  `).run();
  await db.prepare(`
    INSERT INTO subscriptions (id, school_id, plan_id, billing_cycle, student_count, start_date, expiry_date, renewal_date, payment_status, subscription_status, price_locked)
    VALUES
      ('sub_apex', 'sch_apex', 'plan_premium', 'quarterly', 60, '2026-09-14', '2026-12-31', '2027-01-11', 'paid', 'active', 1800000),
      ('sub_meridian', 'sch_meridian', 'plan_basic', 'quarterly', 180, '2026-12-10', '2027-03-10', '2027-03-10', 'pending', 'trial', 270000)
  `).run();
  await db.prepare(`
    INSERT INTO ai_usage_limits (id, school_id, subscription_plan_id, usage_limit, usage_consumed, reset_date)
    VALUES
      ('ail_apex', 'sch_apex', 'plan_premium', 10000, 142, '2027-01-11'),
      ('ail_meridian', 'sch_meridian', 'plan_basic', 0, 0, '2027-03-10')
  `).run();
  const seedBase = process.env.DEMO_SEED_SECRET || crypto.randomBytes(24).toString("hex");
  const perAccountPw = (email) => hashPassword(crypto.createHmac("sha256", seedBase).update(email).digest("base64url").slice(0, 16) + "!Aa1");
  const globalPwRaw = process.env.GLOBAL_ADMIN_BOOTSTRAP_PASSWORD || "";
  const globalMfaSecret = process.env.GLOBAL_ADMIN_MFA_SECRET || "";
  const insertUser = db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, admin_role_id, identifier_code, department_name, class_id, designation, account_status, two_factor_enabled, two_factor_secret, last_login)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, datetime('now', '-2 hours'))
  `);
  if (globalPwRaw.length >= 10) {
    await insertUser.run("usr_global", null, "Platform Administrator", "admin@edunexa.dev", hashPassword(globalPwRaw), "+234 800 100 0001", "global_admin", "ar_super", "ENX-GA-001", "Platform Operations", null, "Super Administrator", globalMfaSecret ? 1 : 0, globalMfaSecret);
  }
  await insertUser.run("usr_sadmin", "sch_apex", "Dr. Babatunde Adeyemi", "admin@apexscholars.edunexa.dev", perAccountPw("admin@apexscholars.edunexa.dev"), "+234 803 555 0142", "school_admin", null, "APX-ADM-01", "Administration", null, "Principal", 0, "");
  await insertUser.run("usr_teacher1", "sch_apex", "Mrs. Chidinma Eze", "teacher@apexscholars.edunexa.dev", perAccountPw("teacher@apexscholars.edunexa.dev"), "+234 803 555 0111", "teacher", null, "APX-STF-014", "Commercial & Sciences", null, "Senior Educator", 0, "");
  await insertUser.run("usr_teacher2", "sch_apex", "Mr. Emeka Nwosu", "emeka@apexscholars.edunexa.dev", perAccountPw("emeka@apexscholars.edunexa.dev"), "+234 803 555 0112", "teacher", null, "APX-STF-019", "Mathematics & ICT", null, "Head of STEM", 0, "");
  await insertUser.run("usr_student1", "sch_apex", "Toluwani Ogunleye", "student@apexscholars.edunexa.dev", perAccountPw("student@apexscholars.edunexa.dev"), "+234 803 555 0201", "student", null, "APX-2026-042", "Commercial & Sciences", "cls_ss2a", "SS2 Student", 0, "");
  await insertUser.run("usr_student2", "sch_apex", "Zainab Ibrahim", "zainab@apexscholars.edunexa.dev", perAccountPw("zainab@apexscholars.edunexa.dev"), "+234 803 555 0202", "student", null, "APX-2026-043", "Commercial & Sciences", "cls_ss2a", "SS2 Student", 0, "");
  await insertUser.run("usr_student3", "sch_apex", "David Okafor", "david@apexscholars.edunexa.dev", perAccountPw("david@apexscholars.edunexa.dev"), "+234 803 555 0203", "student", null, "APX-2026-044", "Commercial & Sciences", "cls_ss2a", "SS2 Student", 0, "");
  await insertUser.run("usr_parent1", "sch_apex", "Engr. Folake Ogunleye", "parent@apexscholars.edunexa.dev", perAccountPw("parent@apexscholars.edunexa.dev"), "+234 803 555 0301", "parent", null, "APX-PAR-042", "", null, "Guardian", 0, "");
  await insertUser.run("usr_m_admin", "sch_meridian", "Mr. Kunle Balogun", "hello@meridiantutors.edunexa.dev", perAccountPw("hello@meridiantutors.edunexa.dev"), "+234 809 555 0198", "school_admin", null, "MER-ADM-01", "Management", null, "Centre Director", 0, "");
  await insertUser.run("usr_m_student", "sch_meridian", "Sade Alabi", "sade@meridiantutors.edunexa.dev", perAccountPw("sade@meridiantutors.edunexa.dev"), "+234 809 555 0210", "student", null, "MER-2026-009", "JAMB Prep", null, "Candidate", 0, "");
  await db.prepare(`INSERT INTO parent_student_links (id, school_id, parent_id, student_id, relationship) VALUES ('psl_1', 'sch_apex', 'usr_parent1', 'usr_student1', 'Mother')`).run();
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
  await db.prepare(`
    INSERT INTO courses (id, school_id, department_id, class_id, academic_session_id, teacher_id, title, code, description, syllabus, thumbnail_url, status)
    VALUES
      ('crs_acc', 'sch_apex', 'dep_comm', 'cls_ss2a', 'ses_apex_26', 'usr_teacher1', 'Financial Accounting', 'ACC-201', 'Double-entry bookkeeping, trial balance, depreciation, and final financial statements.', 'Week 1: Purpose of Accounting
Week 2: Double Entry & Ledgers
Week 3: Trial Balance Errors
Week 4: Depreciation Methods
Week 5: Profit & Loss Statements', '/src/assets/images/course_financial_accounting_1797934100710.jpg', 'active'),
      ('crs_mth', 'sch_apex', 'dep_stem', 'cls_ss2a', 'ses_apex_26', 'usr_teacher2', 'Further Mathematics', 'MTH-202', 'Quadratic equations, vectors, coordinate geometry, calculus, and probability distributions.', 'Week 1: Quadratic Theory
Week 2: Polynomials
Week 3: Trigonometric Identities
Week 4: Differentiation Basics
Week 5: Integration Applications', '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active'),
      ('crs_csc', 'sch_apex', 'dep_stem', 'cls_ss2a', 'ses_apex_26', 'usr_teacher2', 'Computer Science & Data', 'CSC-204', 'Relational databases, algorithms, web fundamentals, and structured data analysis.', 'Week 1: Data Models
Week 2: SQL & Normalization
Week 3: Algorithm Efficiency
Week 4: Networking Basics
Week 5: Security Principles', '/src/assets/images/course_computer_science_1797934101830.jpg', 'active'),
      ('crs_mer_1', 'sch_meridian', NULL, NULL, 'ses_mer_26', 'usr_m_admin', 'UTME Mathematics Intensive', 'JMB-MTH', 'Focused exam preparation covering algebra, geometry, and statistics.', 'Module 1: Algebra
Module 2: Calculus
Module 3: Statistics', '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active')
  `).run();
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
  await db.prepare(`
    INSERT INTO learning_materials (id, school_id, course_id, uploaded_by, title, description, file_type, file_size_kb, file_url, allow_download, moderation_status)
    VALUES
      ('mat_1', 'sch_apex', 'crs_acc', 'usr_teacher1', 'Trial Balance Practice Workbook', 'Comprehensive PDF workbook with 15 worked ledger exercises and solutions.', 'PDF', 1840, '#material-workbook-acc-201', 1, 'approved'),
      ('mat_2', 'sch_apex', 'crs_acc', 'usr_teacher1', 'Depreciation Formulas Slide Deck', 'Visual presentation comparing straight-line, sum-of-years, and reducing balance methods.', 'PPTX', 3250, '#material-slides-depr', 1, 'approved'),
      ('mat_3', 'sch_apex', 'crs_mth', 'usr_teacher2', 'Calculus Revision Cheat Sheet', 'Quick reference sheet for derivatives, chain rule, and product rule.', 'PDF', 920, '#material-calc-sheet', 0, 'approved'),
      ('mat_4', 'sch_apex', 'crs_csc', 'usr_teacher2', 'Database Normalization Diagrams', 'Annotated ERD and normalization flow diagrams.', 'DOCX', 1120, '#material-db-diagrams', 1, 'approved')
  `).run();
  await db.prepare(`
    INSERT INTO lecture_progress (id, school_id, user_id, lesson_id, recording_id, last_position_seconds, duration_seconds, completed)
    VALUES
      ('lp_1', 'sch_apex', 'usr_student1', 'les_1', NULL, 1800, 1800, 1),
      ('lp_2', 'sch_apex', 'usr_student1', 'les_2', NULL, 1020, 2400, 0)
  `).run();
  const now = /* @__PURE__ */ new Date();
  const inTwoHours = new Date(now.getTime() + 2 * 36e5).toISOString();
  const inThreeHours = new Date(now.getTime() + 3 * 36e5).toISOString();
  const tomorrow = new Date(now.getTime() + 26 * 36e5).toISOString();
  const tomorrowEnd = new Date(now.getTime() + 27 * 36e5).toISOString();
  const startedAgo = new Date(now.getTime() - 15 * 6e4).toISOString();
  const endsSoon = new Date(now.getTime() + 45 * 6e4).toISOString();
  await db.prepare(`
    INSERT INTO live_classes (id, school_id, course_id, class_id, teacher_id, title, description, scheduled_start, scheduled_end, actual_start, status, recording_enabled, is_recording, timezone)
    VALUES
      ('lc_live1', 'sch_apex', 'crs_acc', 'cls_ss2a', 'usr_teacher1', 'Live Clinic: Trial Balance & Suspense Accounts', 'Interactive problem-solving session covering debit/credit reconciliation.', ?, ?, ?, 'live', 1, 1, 'Africa/Lagos'),
      ('lc_sched1', 'sch_apex', 'crs_mth', 'cls_ss2a', 'usr_teacher2', 'Differentiation Applications Workshop', 'Step-by-step stationary points and curve sketching.', ?, ?, NULL, 'scheduled', 1, 0, 'Africa/Lagos'),
      ('lc_sched2', 'sch_apex', 'crs_csc', 'cls_ss2a', 'usr_teacher2', 'SQL Joins & Schema Design Lab', 'Hands-on multi-table querying exercise.', ?, ?, NULL, 'scheduled', 1, 0, 'Africa/Lagos')
  `).run(startedAgo, endsSoon, startedAgo, inTwoHours, inThreeHours, tomorrow, tomorrowEnd);
  await db.prepare(`
    INSERT INTO live_class_recordings (id, school_id, live_class_id, course_id, teacher_id, title, storage_url, duration, processing_status, access_permission, allow_download, is_published, size_mb)
    VALUES
      ('rec_1', 'sch_apex', 'lc_live1', 'crs_acc', 'usr_teacher1', 'Double-Entry Bookkeeping Fundamentals (Recorded)', '#recording-acc-101', 2640, 'ready', 'enrolled', 1, 1, 245.5),
      ('rec_2', 'sch_apex', NULL, 'crs_mth', 'usr_teacher2', 'Polynomial Factorisation Review Session', '#recording-mth-102', 1980, 'ready', 'enrolled', 0, 1, 188.2),
      ('rec_3', 'sch_apex', NULL, 'crs_csc', 'usr_teacher2', 'Introduction to Relational Keys & Indexes', '#recording-csc-103', 2310, 'ready', 'enrolled', 1, 1, 212.0)
  `).run();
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
  const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
  const insertAtt = db.prepare(`INSERT INTO attendance_records (id, school_id, class_id, course_id, student_id, recorded_by, attendance_date, status, source) VALUES (?, 'sch_apex', 'cls_ss2a', 'crs_acc', ?, 'usr_teacher1', ?, ?, 'manual')`);
  for (let idx = 0; idx < dates.length; idx++) {
    const d = dates[idx];
    await insertAtt.run(`att_s1_${idx}`, "usr_student1", d, idx === 3 ? "late" : "present");
    await insertAtt.run(`att_s2_${idx}`, "usr_student2", d, "present");
    await insertAtt.run(`att_s3_${idx}`, "usr_student3", d, idx === 2 ? "absent" : "present");
  }
  await db.prepare(`
    INSERT INTO announcements (id, school_id, author_id, course_id, title, body, audience, status)
    VALUES
      ('ann_1', 'sch_apex', 'usr_sadmin', NULL, 'First Term Examination Timetable Released', 'First Term examinations begin on December 28, 2026. All students should verify their timetable and settle outstanding laboratory fees.', 'all', 'published'),
      ('ann_2', 'sch_apex', 'usr_teacher1', 'crs_acc', 'Depreciation Case Study Submission Extended', 'You now have until Friday at 5:00 PM Africa/Lagos time to upload your depreciation schedule.', 'students', 'published')
  `).run();
  await db.prepare(`
    INSERT INTO grading_policies (id, school_id, academic_session_id, name, grading_scale, assessment_weightings, pass_mark, rounding_rule, is_active)
    VALUES
      ('gp_apex', 'sch_apex', 'ses_apex_26', 'Standard WAEC-Aligned Policy',
        ?, ?, 50, 'nearest_integer', 1)
  `).run(
    JSON.stringify([
      { grade: "A", min: 75, max: 100, remark: "Excellent" },
      { grade: "B", min: 65, max: 74, remark: "Very Good" },
      { grade: "C", min: 55, max: 64, remark: "Credit" },
      { grade: "D", min: 50, max: 54, remark: "Pass" },
      { grade: "F", min: 0, max: 49, remark: "Needs Support" }
    ]),
    JSON.stringify({ assignment: 10, test: 20, midterm: 20, final_exam: 50 })
  );
  const windowStart = new Date(now.getTime() - 24 * 36e5).toISOString();
  const windowEnd = new Date(now.getTime() + 7 * 24 * 36e5).toISOString();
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
  await insertQ.run("q_1", "asm_ca1", "Financial Accounting", "Double Entry", "Which side of a ledger account records an increase in an asset?", "mcq", 4, JSON.stringify(["Debit side", "Credit side", "Journal folio", "Suspense side"]), "Debit side", "Assets carry normal debit balances, so increases are debited.", "easy", 1);
  await insertQ.run("q_2", "asm_ca1", "Financial Accounting", "Trial Balance", "A trial balance that agrees guarantees that zero accounting errors occurred.", "true_false", 4, JSON.stringify(["True", "False"]), "False", "Errors of omission, commission, and compensating errors still allow a trial balance to agree.", "easy", 1);
  await insertQ.run("q_3", "asm_ca1", "Financial Accounting", "Depreciation", "Select ALL methods used to calculate asset depreciation.", "multiple_select", 4, JSON.stringify(["Straight-line method", "Reducing balance method", "LIFO inventory method", "Sum-of-the-years-digits"]), JSON.stringify(["Straight-line method", "Reducing balance method", "Sum-of-the-years-digits"]), "LIFO is an inventory valuation method, not a depreciation method.", "medium", 1);
  await insertQ.run("q_4", "asm_ca1", "Financial Accounting", "Financial Statements", "The accounting equation is Assets = ______ + Equity.", "fill_blank", 4, JSON.stringify([]), "Liabilities", "Assets equal Liabilities plus Owner's Equity.", "easy", 1);
  await insertQ.run("q_5", "asm_ca1", "Financial Accounting", "Foundations", "Explain the purpose of financial accounting for business decision-making.", "essay", 4, JSON.stringify([]), "", "Award marks for recording transactions, stewardship, profitability tracking, and supporting stakeholder decision-making.", "medium", 1);
  await insertQ.run("q_6", "asm_exam1", "Further Mathematics", "Calculus", "What is the derivative of f(x) = 3x\xB2 + 5x - 7?", "mcq", 10, JSON.stringify(["6x + 5", "3x + 5", "6x - 7", "3x\xB2 + 5"]), "6x + 5", "Apply the power rule term by term.", "easy", 1);
  await insertQ.run("q_7", "asm_exam1", "Further Mathematics", "Quadratics", "Match each discriminant condition with its root nature.", "matching", 10, JSON.stringify({ left: ["b\xB2 - 4ac > 0", "b\xB2 - 4ac = 0", "b\xB2 - 4ac < 0"], right: ["Two distinct real roots", "Repeated real root", "Complex conjugate roots"] }), JSON.stringify({ "b\xB2 - 4ac > 0": "Two distinct real roots", "b\xB2 - 4ac = 0": "Repeated real root", "b\xB2 - 4ac < 0": "Complex conjugate roots" }), "Standard quadratic discriminant classification.", "medium", 1);
  await insertQ.run("q_8", "asm_exam1", "Further Mathematics", "Algebra", "State briefly what a stationary point on a curve represents.", "short_answer", 15, JSON.stringify([]), "Where the first derivative equals zero", "At a stationary point dy/dx = 0.", "medium", 1);
  await insertQ.run("q_9", "asm_exam1", "Further Mathematics", "Calculus", "Upload your worked solution sheet showing the curve sketch and turning points.", "file_upload", 15, JSON.stringify([]), "", "Check gradient sign changes and intercepts.", "hard", 1);
  const deadlineNextWeek = new Date(now.getTime() + 5 * 24 * 36e5).toISOString();
  const deadlineYesterday = new Date(now.getTime() - 24 * 36e5).toISOString();
  await db.prepare(`
    INSERT INTO assignments (id, school_id, course_id, class_id, teacher_id, title, instructions, accepted_formats, opening_date, deadline, total_marks, allow_late_submission, allow_resubmission, status)
    VALUES
      ('asg_1', 'sch_apex', 'crs_acc', 'cls_ss2a', 'usr_teacher1', 'Depreciation Schedule Case Study', 'Prepare a 4-year depreciation schedule for a delivery van costing \u20A68,500,000 with salvage value \u20A6500,000 using both straight-line and reducing balance methods.', 'PDF,DOCX,TXT', '2026-12-10T08:00:00Z', ?, 20, 1, 1, 'published'),
      ('asg_2', 'sch_apex', 'crs_csc', 'cls_ss2a', 'usr_teacher2', 'Multi-Tenant Schema Normalization Report', 'Explain why every table in a school SaaS database requires school_id scoping and draw the core relationships.', 'PDF,DOCX', '2026-12-08T08:00:00Z', ?, 25, 1, 1, 'published')
  `).run(deadlineNextWeek, deadlineYesterday);
  await db.prepare(`
    INSERT INTO assignment_submissions (id, assignment_id, student_id, submission_text, attachment_name, status, marks_awarded, feedback)
    VALUES
      ('subm_1', 'asg_1', 'usr_student2', 'Annual straight-line depreciation is (8,500,000 - 500,000) / 4 = \u20A62,000,000 per year. Year 4 NBV equals \u20A6500,000.', 'zainab_depreciation.pdf', 'submitted', NULL, ''),
      ('subm_2', 'asg_2', 'usr_student1', 'Every tenant record stores school_id and backend queries always filter by the authenticated user''s school_id so cross-school data leaks are impossible.', 'toluwani_schema.pdf', 'graded', 22, 'Clear explanation of multi-tenant isolation and indexing.')
  `).run();
  await db.prepare(`
    INSERT INTO student_results (id, school_id, student_id, class_id, subject_id, academic_session_id, term_id, assignment_score, test_score, midterm_score, exam_score, total_score, grade, remarks, teacher_comment, status, approved_by, published_at)
    VALUES
      ('res_1', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 9, 17, 16, 41, 83, 'A', 'Excellent', 'Strong grasp of double entry and trial balance reconciliation.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_2', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_mth', 'ses_apex_26', 'trm_1', 8, 15, 14, 37, 74, 'B', 'Very Good', 'Consistent accuracy; revise chain rule edge cases.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_3', 'sch_apex', 'usr_student1', 'cls_ss2a', 'crs_csc', 'ses_apex_26', 'trm_1', 9, 18, 17, 42, 86, 'A', 'Excellent', 'Outstanding relational modeling and SQL clarity.', 'published', 'usr_sadmin', '2026-12-18T12:00:00Z'),
      ('res_4', 'sch_apex', 'usr_student2', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 9, 18, 17, 40, 84, 'A', 'Excellent', 'Ready for administrator review.', 'submitted_for_approval', NULL, NULL),
      ('res_5', 'sch_apex', 'usr_student3', 'cls_ss2a', 'crs_acc', 'ses_apex_26', 'trm_1', 6, 10, 9, 21, 46, 'F', 'Needs Support', 'Recommended for afternoon remedial clinic.', 'submitted_for_approval', NULL, NULL)
  `).run();
  await db.prepare(`
    INSERT INTO report_cards (id, school_id, student_id, academic_session_id, term_id, average_score, overall_grade, attendance_summary, teacher_comment, principal_comment, status)
    VALUES
      ('rc_1', 'sch_apex', 'usr_student1', 'ses_apex_26', 'trm_1', 81.0, 'A', '4/5 Present \xB7 1 Late \xB7 0 Absent (100% Attended)', 'Toluwani demonstrates strong analytical consistency across all three core subjects.', 'Commendable first term performance. Keep up the discipline.', 'published')
  `).run();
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
  await db.prepare(`
    INSERT INTO promotions (id, name, code, discount_type, discount_value, applicable_plan_id, start_date, expiry_date, usage_limit, usage_count, status)
    VALUES
      ('prm_1', 'New School Launch Offer', 'WELCOME20', 'percentage', 20, 'plan_standard', '2026-01-01', '2027-06-30', 200, 14, 'active'),
      ('prm_2', 'Termly Upgrade Discount', 'TERMLY10', 'percentage', 10, 'plan_premium', '2026-01-01', '2027-12-31', 100, 6, 'active')
  `).run();
  const flags = [
    ["ff_live", "live_video", "Live Video Classrooms", "Real-time multi-party classrooms and screen sharing", 1, "selected_plans"],
    ["ff_chat", "chat_rooms", "Real-Time Chat Rooms", "Course discussions, live class chat, and permitted DMs", 1, "selected_plans"],
    ["ff_exams", "online_exams", "Online Examinations", "Server-timed assessments with auto-save and auto-grading", 1, "all"],
    ["ff_rec", "recording_library", "Recording Library", "Recorded live class hosting and resume playback", 1, "selected_plans"],
    ["ff_reports", "report_cards", "Digital Report Cards", "PDF and printable institutional report cards", 1, "all"],
    ["ff_ai", "ai_assistance", "AI Assistance Engine", "Centralized role-aware AI copilot, generators, and grading hints", 1, "all"],
    ["ff_analytics", "advanced_analytics", "Advanced Analytics", "Cross-term comparisons and early risk detection", 1, "selected_plans"]
  ];
  const insertFlag = db.prepare(`INSERT INTO feature_flags (id, feature_name, label, description, enabled, scope, plan_ids) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const f of flags) {
    await insertFlag.run(f[0], f[1], f[2], f[3], f[4], f[5], f[5] === "selected_plans" ? JSON.stringify(["plan_pro", "plan_premium"]) : "[]");
  }
  await db.prepare(`
    INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section, is_read)
    VALUES
      ('ntf_1', 'sch_apex', 'usr_student1', 'live_class', 'Live Class In Progress', 'Mrs. Chidinma Eze started Trial Balance & Suspense Accounts.', 'live_classes', 0),
      ('ntf_2', 'sch_apex', 'usr_student1', 'assignment', 'Assignment Due Soon', 'Depreciation Schedule Case Study is due in 5 days.', 'assignments', 0),
      ('ntf_3', 'sch_apex', 'usr_student1', 'result', 'First Term Results Published', 'Your approved First Term report card is now ready to download.', 'results', 1),
      ('ntf_4', 'sch_apex', 'usr_sadmin', 'approval', 'Results Awaiting Approval', '2 Financial Accounting results have been submitted for approval.', 'results', 0),
      ('ntf_5', 'sch_apex', 'usr_teacher1', 'submission', 'New Assignment Submission', 'Zainab Ibrahim submitted Depreciation Schedule Case Study.', 'assignments', 0),
      ('ntf_6', 'sch_apex', 'usr_parent1', 'fee', 'Tuition Balance Reminder', '\u20A650,000 remains on Toluwani Ogunleye''s First Term Tuition invoice.', 'fees', 0)
  `).run();
  const hasGlobalSeed = globalPwRaw.length >= 10;
  await db.prepare(`
    INSERT INTO support_tickets (id, ticket_ref, school_id, user_id, subject, description, category, priority, status, assigned_to)
    VALUES
      ('tkt_1', 'ENX-TKT-1042', 'sch_apex', 'usr_sadmin', 'Custom Report Card Crest Placement', 'Requesting confirmation on PNG dimensions for uploading our school crest onto printed report cards.', 'Academic Setup', 'medium', 'in_progress', ?),
      ('tkt_2', 'ENX-TKT-1043', 'sch_meridian', 'usr_m_admin', 'Upgrade Quote for Standard Plan', 'We expect 180 JAMB candidates next term and want to review quarterly per-student pricing (\u20A63,000/student) with WELCOME20.', 'Billing', 'high', 'open', NULL)
  `).run(hasGlobalSeed ? "usr_global" : null);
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
  await db.prepare(`
    INSERT INTO ai_requests (id, school_id, user_id, module, request_type, provider, model, usage_amount, estimated_cost, latency_ms, status)
    VALUES
      ('air_1', 'sch_apex', 'usr_teacher1', 'examinations', 'generate_questions', 'gemini', 'gemini-helium', 3, 0.008, 1240, 'success'),
      ('air_2', 'sch_apex', 'usr_student1', 'courses', 'assistant_chat', 'gemini', 'gemini-helium', 1, 0.002, 820, 'success'),
      ('air_3', 'sch_apex', 'usr_sadmin', 'results', 'analytics_summary', 'gemini', 'gemini-helium', 2, 0.005, 1105, 'success')
  `).run();
  const settings = [
    ["platform_name", "EduNexa"],
    ["platform_description", "Integrated multi-tenant video learning, live classroom, and school management platform."],
    ["contact_email", "support@edunexa.dev"],
    ["support_phone", "+234 800 EDUNEXA"],
    ["default_timezone", "Africa/Lagos"],
    ["default_currency", "NGN"],
    ["maintenance_mode", "false"]
  ];
  const insertSet = db.prepare("INSERT INTO platform_settings (key, value) VALUES (?, ?)");
  for (const [k, v] of settings) await insertSet.run(k, v);
}
async function syncCourseLessons() {
  const csc = await db.prepare(`SELECT id, school_id FROM courses WHERE id = 'crs_csc'`).get();
  if (!csc) return;
  const cscLessons = [
    ["les_csc_w1", "Data Models", "Week 1: Structured Data Models & ER Diagrams", "Compare hierarchical, document, and relational data models. Map entities, attributes, cardinalities, and one-to-many school schemas.", 1950, 1],
    ["les_5", "Databases", "Week 2: Relational Design & SQL Normalization", "Master 1NF, 2NF, 3NF, primary keys, foreign keys, and tenant-safe queries.", 2250, 2],
    ["les_csc_w3", "Algorithms", "Week 3: Algorithm Efficiency & Big-O Analysis", "Analyze time and space complexity across linear search, binary search, sorting algorithms, and database index lookups.", 2400, 3],
    ["les_csc_w4", "Networking", "Week 4: Networking Basics, HTTP & DNS", "Understand IP addressing, DNS resolution, HTTPS/TLS encryption, REST APIs, and how browsers connect securely to cloud apps.", 2100, 4],
    ["les_csc_w5", "Security", "Week 5: Application Security & Multi-Tenant Privacy", "Apply password hashing, least-privilege role checks, server-side input validation, MFA, and institutional tenant isolation.", 2340, 5]
  ];
  for (const [id, topic, title, content, duration, sortOrder] of cscLessons) {
    const existing = await db.prepare("SELECT id FROM lessons WHERE id = ?").get(id);
    if (!existing) {
      await db.prepare(`
        INSERT INTO lessons (id, school_id, course_id, topic_name, title, content, duration_seconds, sort_order, is_published)
        VALUES (?, ?, 'crs_csc', ?, ?, ?, ?, ?, 1)
      `).run(id, csc.school_id, topic, title, content, duration, sortOrder);
    } else if (id === "les_5") {
      await db.prepare(`UPDATE lessons SET title = ?, sort_order = 2, topic_name = 'Databases' WHERE id = 'les_5'`).run(title);
    }
  }
}
async function syncContactSettings() {
  try {
    await db.prepare(`UPDATE platform_settings SET value = 'support@edunexa.dev', updated_at = datetime('now') WHERE key = 'contact_email' AND value LIKE '%.edu'`).run();
    await db.prepare(`UPDATE support_tickets SET description = REPLACE(description, 'edunexa.edu', 'edunexa.dev') WHERE description LIKE '%edunexa.edu%'`).run();
  } catch {
  }
}
var initPromise = null;
function ensureDbReady() {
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

// server/auth.ts
import crypto2 from "node:crypto";
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
function hashToken(raw) {
  return crypto2.createHash("sha256").update(raw).digest("hex");
}
async function createSession(userId, twoFactorVerified, ip = "", ua = "") {
  const token = crypto2.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const sessionId = newId("ses");
  const expiresAt = new Date(Date.now() + 24 * 36e5).toISOString();
  await db.prepare(`
      INSERT INTO sessions (id, token_hash, user_id, two_factor_verified, ip_address, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(sessionId, tokenHash, userId, twoFactorVerified ? 1 : 0, ip, ua.slice(0, 200), expiresAt);
  return { token, expiresAt, sessionId };
}
async function getUserByToken(rawToken) {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const row = await db.prepare(`
      SELECT s.id as session_id, s.two_factor_verified, s.expires_at, s.revoked_at,
             u.id, u.school_id, u.full_name, u.email, u.phone, u.avatar_url, u.role,
             u.admin_role_id, u.identifier_code, u.department_name, u.class_id, u.designation,
             u.account_status, u.two_factor_enabled,
             sc.school_name, COALESCE(sc.timezone, 'Africa/Lagos') as timezone
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN schools sc ON sc.id = u.school_id
      WHERE s.token_hash = ?
    `).get(tokenHash);
  if (!row) return null;
  if (row.revoked_at) return null;
  if (new Date(String(row.expires_at)).getTime() < Date.now()) return null;
  if (row.account_status !== "active") return null;
  return {
    sessionId: String(row.session_id),
    twoFactorVerified: Number(row.two_factor_verified) === 1,
    user: {
      id: String(row.id),
      school_id: row.school_id ? String(row.school_id) : null,
      full_name: String(row.full_name),
      email: String(row.email),
      phone: String(row.phone || ""),
      avatar_url: String(row.avatar_url || ""),
      role: row.role,
      admin_role_id: row.admin_role_id ? String(row.admin_role_id) : null,
      identifier_code: row.identifier_code ? String(row.identifier_code) : null,
      department_name: row.department_name ? String(row.department_name) : null,
      class_id: row.class_id ? String(row.class_id) : null,
      designation: row.designation ? String(row.designation) : null,
      account_status: String(row.account_status),
      two_factor_enabled: Number(row.two_factor_enabled || 0),
      school_name: row.school_name ? String(row.school_name) : null,
      timezone: String(row.timezone || "Africa/Lagos")
    }
  };
}
function extractBearer(req) {
  const header = req.headers.authorization;
  if (header && header.startsWith("Bearer ")) return header.slice(7).trim();
  return void 0;
}
function requireAuth(req, res, next) {
  const token = extractBearer(req);
  getUserByToken(token).then((found) => {
    if (!found || !found.twoFactorVerified) {
      res.status(401).json({ error: "Authentication required. Please sign in." });
      return;
    }
    req.user = found.user;
    req.sessionId = found.sessionId;
    next();
  }).catch(next);
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "You do not have permission to perform this action." });
      return;
    }
    next();
  };
}
async function isFeatureEnabledForSchool(featureName, schoolId) {
  const flag = await db.prepare("SELECT enabled, scope, plan_ids, school_ids FROM feature_flags WHERE feature_name = ?").get(featureName);
  if (!flag) return true;
  if (!flag.enabled) return false;
  if (flag.scope === "all" || !schoolId) return true;
  if (flag.scope === "selected_schools") {
    const ids = JSON.parse(flag.school_ids || "[]");
    return ids.includes(schoolId);
  }
  if (flag.scope === "selected_plans") {
    const sub = await db.prepare(`SELECT plan_id FROM subscriptions WHERE school_id = ? ORDER BY created_at DESC LIMIT 1`).get(schoolId);
    if (!sub) return false;
    const planIds = JSON.parse(flag.plan_ids || "[]");
    return planIds.includes(sub.plan_id);
  }
  return true;
}
async function recordAudit(user, action, resourceType, resourceId, previousValue = "", newValue = "", reason = "", schoolId) {
  await db.prepare(`
      INSERT INTO audit_logs (id, school_id, administrator_id, administrator_name, action, resource_type, resource_id, previous_value, new_value, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
    newId("aud"),
    schoolId !== void 0 ? schoolId : user?.school_id ?? null,
    user?.id ?? null,
    user?.full_name ?? "System",
    action,
    resourceType,
    resourceId,
    typeof previousValue === "string" ? previousValue : JSON.stringify(previousValue),
    typeof newValue === "string" ? newValue : JSON.stringify(newValue),
    reason
  );
}
function validatePasswordPolicy(password) {
  const checks = {
    minLength: password.length >= 10,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password)
  };
  const valid = Object.values(checks).every(Boolean);
  return {
    valid,
    checks,
    message: valid ? "Strong password." : "Password must be at least 10 characters and include an uppercase letter, lowercase letter, number, and symbol."
  };
}
var BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function generateBase32Secret(byteLength = 20) {
  const bytes = crypto2.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = value << 8 | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[value >>> bits - 5 & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[value << 5 - bits & 31];
  }
  return out;
}
function decodeBase32(secret) {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = value << 5 | idx;
    bits += 5;
    if (bits >= 8) {
      out.push(value >>> bits - 8 & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function generateTotpCode(base32Secret, counterOffset = 0) {
  const key = decodeBase32(base32Secret);
  if (key.length === 0) return "";
  const counter = Math.floor(Date.now() / 3e4) + counterOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto2.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const code = ((hmac[offset] & 127) << 24 | (hmac[offset + 1] & 255) << 16 | (hmac[offset + 2] & 255) << 8 | hmac[offset + 3] & 255) % 1e6;
  return String(code).padStart(6, "0");
}
function verifyMfaCode(storedSecret, submittedCode) {
  const secret = (storedSecret || "").trim();
  const code = (submittedCode || "").trim();
  if (!secret || !/^\d{6}$/.test(code)) return false;
  if (/^\d{6}$/.test(secret)) {
    return crypto2.timingSafeEqual(Buffer.from(secret), Buffer.from(code));
  }
  for (const drift of [-1, 0, 1]) {
    const candidate = generateTotpCode(secret, drift);
    if (candidate.length === 6 && crypto2.timingSafeEqual(Buffer.from(candidate), Buffer.from(code))) {
      return true;
    }
  }
  return false;
}
function buildOtpAuthUri(email, base32Secret, issuer = "EduNexa") {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(base32Secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
var rateBuckets = /* @__PURE__ */ new Map();
function rateLimit(bucket, maxRequests, windowMs) {
  return (req, res, next) => {
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "local").split(",")[0].trim();
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    const remaining = Math.max(0, maxRequests - list.length);
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    if (list.length >= maxRequests) {
      const oldest = list[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"} and try again.`,
        retryAfterSeconds
      });
      return;
    }
    list.push(now);
    rateBuckets.set(key, list);
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - list.length)));
    next();
  };
}

// server/routes/publicAndAuth.ts
var publicAndAuthRouter = Router();
publicAndAuthRouter.get("/public/plans", asyncHandler(async (_req, res) => {
  const plans = await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC`).all();
  res.json({
    plans: plans.map((p) => {
      let featureConfig = {};
      let includedFeatures = [];
      try {
        featureConfig = JSON.parse(String(p.feature_configuration || "{}"));
      } catch {
        featureConfig = {};
      }
      try {
        includedFeatures = JSON.parse(String(p.included_features || "[]"));
      } catch {
        includedFeatures = [];
      }
      return {
        ...p,
        term_price: Number(p.term_price || Number(p.monthly_price || 0) * 3),
        billing_model: String(p.billing_model || "per_student"),
        feature_configuration: featureConfig,
        included_features: includedFeatures
      };
    })
  });
}));
publicAndAuthRouter.get("/public/stats", asyncHandler(async (_req, res) => {
  const stats = await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM schools WHERE status IN ('active','trial')) as schools_count,
      (SELECT COUNT(*) FROM courses WHERE status = 'active') as courses_count,
      (SELECT COUNT(*) FROM live_classes) as live_classes_count,
      (SELECT COUNT(*) FROM assessments WHERE status != 'archived') as assessments_count
  `).get();
  res.json({ stats });
}));
publicAndAuthRouter.post("/public/contact", rateLimit("contact", 10, 6e4), asyncHandler(async (req, res) => {
  if (req.body && req.body.website) {
    res.json({ ok: true, message: "Thank you for contacting EduNexa." });
    return;
  }
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(150),
    institutionName: z.string().trim().max(150).optional().default(""),
    category: z.string().trim().min(2).max(60).optional().default("General"),
    message: z.string().trim().min(10).max(2e3)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required fields with valid information." });
    return;
  }
  const id = newId("enq");
  await db.prepare(`
    INSERT INTO contact_enquiries (id, full_name, email, institution_name, category, message)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, parsed.data.fullName, parsed.data.email, parsed.data.institutionName, parsed.data.category, parsed.data.message);
  res.status(201).json({ ok: true, id, message: "Your enquiry has been submitted. Our team will respond shortly." });
}));
publicAndAuthRouter.post("/public/newsletter", rateLimit("newsletter", 10, 6e4), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please provide a valid email address." });
    return;
  }
  await db.prepare(`INSERT OR IGNORE INTO newsletter_subscribers (id, email) VALUES (?, ?)`).run(newId("nws"), parsed.data.email.toLowerCase());
  res.json({ ok: true, message: "Subscribed to EduNexa updates." });
}));
publicAndAuthRouter.post("/public/register-school", rateLimit("reg_school", 5, 6e4), asyncHandler(async (req, res) => {
  const schema = z.object({
    schoolName: z.string().trim().min(3).max(160),
    institutionType: z.string().trim().min(2).max(80),
    schoolEmail: z.string().trim().email(),
    phone: z.string().trim().min(6).max(40),
    address: z.string().trim().min(4).max(250),
    state: z.string().trim().min(2).max(80).optional().default("Lagos"),
    country: z.string().trim().min(2).max(80).optional().default("Nigeria"),
    timezone: z.string().trim().min(2).max(80).optional().default("Africa/Lagos"),
    adminName: z.string().trim().min(2).max(120),
    adminEmail: z.string().trim().email(),
    adminPassword: z.string().min(10).max(128),
    planId: z.string().trim().default("plan_basic"),
    billingCycle: z.enum(["monthly", "quarterly"]).default("monthly"),
    studentCount: z.coerce.number().int().min(1).max(5e4).default(100),
    promoCode: z.string().trim().optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please check your institution details and ensure the administrator password meets the strength requirements." });
    return;
  }
  const d = parsed.data;
  const pwCheck = validatePasswordPolicy(d.adminPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dupSchool = await db.prepare("SELECT id FROM schools WHERE LOWER(email) = LOWER(?)").get(d.schoolEmail);
  if (dupSchool) {
    res.status(409).json({ error: "An institution with this email is already registered." });
    return;
  }
  const dupUser = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(d.adminEmail);
  if (dupUser) {
    res.status(409).json({ error: "An account with this administrator email already exists." });
    return;
  }
  const plan = await db.prepare("SELECT * FROM subscription_plans WHERE id = ? AND status = ?").get(d.planId, "active");
  const chosenPlan = plan || await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC LIMIT 1`).get();
  const unitPrice = d.billingCycle === "quarterly" ? Number(chosenPlan.term_price || chosenPlan.monthly_price * 3) : Number(chosenPlan.monthly_price);
  const subtotal = unitPrice * d.studentCount;
  let discount = 0;
  if (d.promoCode) {
    const promo = await db.prepare(`
      SELECT * FROM promotions WHERE UPPER(code) = UPPER(?) AND status = 'active'
      AND date(start_date) <= date('now') AND date(expiry_date) >= date('now')
      AND usage_count < usage_limit
    `).get(d.promoCode);
    if (promo && (!promo.applicable_plan_id || promo.applicable_plan_id === chosenPlan.id)) {
      discount = promo.discount_type === "percentage" ? subtotal * promo.discount_value / 100 : promo.discount_value;
      await db.prepare("UPDATE promotions SET usage_count = usage_count + 1 WHERE id = ?").run(promo.id);
    }
  }
  const totalAmount = Math.max(0, Math.round(subtotal - discount));
  const schoolId = newId("sch");
  const adminId = newId("usr");
  const subId = newId("sub");
  const nowDate = /* @__PURE__ */ new Date();
  const durationDays = d.billingCycle === "quarterly" ? 90 : 30;
  const expiry = new Date(nowDate.getTime() + durationDays * 864e5).toISOString().slice(0, 10);
  await db.prepare(`
    INSERT INTO schools (id, school_name, institution_type, email, phone, address, state, country, timezone, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification')
  `).run(schoolId, d.schoolName, d.institutionType, d.schoolEmail.toLowerCase(), d.phone, d.address, d.state, d.country, d.timezone);
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, designation, account_status)
    VALUES (?, ?, ?, ?, ?, ?, 'school_admin', ?, 'School Administrator', 'active')
  `).run(adminId, schoolId, d.adminName, d.adminEmail.toLowerCase(), hashPassword(d.adminPassword), d.phone, `ADM-${crypto3.randomInt(1e3, 9999)}`);
  await db.prepare(`
    INSERT INTO subscriptions (id, school_id, plan_id, billing_cycle, student_count, start_date, expiry_date, renewal_date, payment_status, subscription_status, price_locked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?)
  `).run(subId, schoolId, chosenPlan.id, d.billingCycle, d.studentCount, nowDate.toISOString().slice(0, 10), expiry, expiry, totalAmount);
  await db.prepare(`
    INSERT INTO ai_usage_limits (id, school_id, subscription_plan_id, usage_limit, usage_consumed, reset_date)
    VALUES (?, ?, ?, ?, 0, ?)
  `).run(newId("ail"), schoolId, chosenPlan.id, chosenPlan.ai_quota_limit, expiry);
  await db.prepare(`
    INSERT INTO academic_sessions (id, school_id, name, start_date, end_date, is_active, status)
    VALUES (?, ?, '2026/2027', '2026-09-01', '2027-07-31', 1, 'active')
  `).run(newId("ses"), schoolId);
  await db.prepare(`
    INSERT INTO grading_policies (id, school_id, name, grading_scale, assessment_weightings, pass_mark, is_active)
    VALUES (?, ?, 'Default Policy', ?, ?, 50, 1)
  `).run(
    newId("gp"),
    schoolId,
    JSON.stringify([
      { grade: "A", min: 75, max: 100, remark: "Excellent" },
      { grade: "B", min: 65, max: 74, remark: "Very Good" },
      { grade: "C", min: 55, max: 64, remark: "Credit" },
      { grade: "D", min: 50, max: 54, remark: "Pass" },
      { grade: "F", min: 0, max: 49, remark: "Needs Support" }
    ]),
    JSON.stringify({ assignment: 10, test: 20, midterm: 20, final_exam: 50 })
  );
  await recordAudit(null, "school.registered", "school", schoolId, "", d.schoolName, `${chosenPlan.name} (${d.billingCycle}, ${d.studentCount} students, teachers included)`, schoolId);
  res.status(201).json({
    ok: true,
    schoolId,
    status: "pending_verification",
    billingSummary: {
      planName: chosenPlan.name,
      billingCycle: d.billingCycle,
      studentCount: d.studentCount,
      unitPrice,
      discount: Math.round(discount),
      totalAmount
    },
    message: `Institution registered on the ${chosenPlan.name} plan (${d.studentCount} students, ${d.billingCycle === "quarterly" ? "per term" : "monthly"} \u2014 teachers included free). Total due: \u20A6${totalAmount.toLocaleString("en-NG")}. Verification and payment confirmation are required to activate full access.`
  });
}));
function buildSafeUser(user) {
  return {
    id: String(user.id),
    school_id: user.school_id ? String(user.school_id) : null,
    full_name: String(user.full_name),
    email: String(user.email),
    phone: String(user.phone || ""),
    avatar_url: String(user.avatar_url || ""),
    role: String(user.role),
    identifier_code: user.identifier_code ? String(user.identifier_code) : null,
    department_name: user.department_name ? String(user.department_name) : null,
    class_id: user.class_id ? String(user.class_id) : null,
    designation: user.designation ? String(user.designation) : null,
    school_name: user.school_name ? String(user.school_name) : null,
    timezone: String(user.timezone || "Africa/Lagos"),
    two_factor_enabled: Number(user.two_factor_enabled || 0)
  };
}
async function handleCredentialVerification(req, email, password, portalScope) {
  const user = await db.prepare(`
    SELECT u.*, sc.school_name, COALESCE(sc.timezone, 'Africa/Lagos') as timezone
    FROM users u
    LEFT JOIN schools sc ON sc.id = u.school_id
    WHERE LOWER(u.email) = LOWER(?)
  `).get(email);
  if (!user) {
    return { status: 401, body: { error: "Incorrect email or password." } };
  }
  if (portalScope === "standard" && user.role === "global_admin") {
    return {
      status: 403,
      body: { error: "Platform administrator accounts must sign in through the dedicated administrator portal." }
    };
  }
  if (portalScope === "global_admin" && user.role !== "global_admin") {
    return {
      status: 403,
      body: { error: "This portal is restricted to platform administrators. Please use the standard EduNexa sign-in page." }
    };
  }
  if (user.account_status !== "active") {
    return {
      status: 403,
      body: { error: `This account is currently ${user.account_status}. Please contact your school administrator or support@edunexa.dev.` }
    };
  }
  if (user.locked_until && new Date(String(user.locked_until)).getTime() > Date.now()) {
    const lockedUntil = String(user.locked_until);
    const remainingSec = Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 1e3));
    return {
      status: 423,
      body: {
        error: String(user.lock_reason || "Account temporarily locked after repeated failed sign-in attempts. Please wait 15 minutes or contact support@edunexa.dev."),
        lockedUntil,
        retryAfterSeconds: remainingSec
      }
    };
  }
  const ok = verifyPassword(password, String(user.password_hash));
  if (!ok) {
    const nextAttempts = Number(user.failed_login_attempts || 0) + 1;
    if (nextAttempts >= 5) {
      const lockUntil = new Date(Date.now() + 15 * 6e4).toISOString();
      const reason = "Account temporarily locked after 5 failed sign-in attempts. Try again in 15 minutes or contact support@edunexa.dev.";
      await db.prepare("UPDATE users SET failed_login_attempts = ?, locked_until = ?, lock_reason = ? WHERE id = ?").run(nextAttempts, lockUntil, reason, String(user.id));
      return { status: 423, body: { error: reason, lockedUntil: lockUntil, retryAfterSeconds: 900, attemptsRemaining: 0 } };
    }
    const attemptsRemaining = Math.max(0, 5 - nextAttempts);
    await db.prepare("UPDATE users SET failed_login_attempts = ? WHERE id = ?").run(nextAttempts, String(user.id));
    return {
      status: 401,
      body: {
        error: `Incorrect email or password. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? "" : "s"} remaining before temporary lockout.`,
        attemptsRemaining
      }
    };
  }
  await db.prepare(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL, lock_reason = NULL, last_login = datetime('now') WHERE id = ?`).run(String(user.id));
  const requires2fa = Number(user.two_factor_enabled) === 1;
  const session = await createSession(String(user.id), !requires2fa, String(req.ip || ""), String(req.headers["user-agent"] || ""));
  const safeUser = buildSafeUser(user);
  if (requires2fa) {
    return {
      status: 200,
      body: {
        requires2fa: true,
        pendingToken: session.token,
        message: "Enter the 6-digit verification code from your authenticator app to continue."
      }
    };
  }
  await recordAudit(
    safeUser,
    portalScope === "global_admin" ? "auth.global_admin_login" : "auth.login",
    "user",
    safeUser.id,
    "",
    "Signed in",
    "Password verified",
    safeUser.school_id
  );
  return {
    status: 200,
    body: {
      token: session.token,
      expiresAt: session.expiresAt,
      user: safeUser
    }
  };
}
publicAndAuthRouter.post("/auth/login", rateLimit("login", 20, 6e4), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid email address and password." });
    return;
  }
  const result = await handleCredentialVerification(req, parsed.data.email, parsed.data.password, "standard");
  res.status(result.status).json(result.body);
}));
publicAndAuthRouter.post("/auth/global-admin/login", rateLimit("global_login", 10, 6e4), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid administrator email and password." });
    return;
  }
  const result = await handleCredentialVerification(req, parsed.data.email, parsed.data.password, "global_admin");
  res.status(result.status).json(result.body);
}));
publicAndAuthRouter.get("/auth/global-admin/bootstrap-status", asyncHandler(async (_req, res) => {
  const row = await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'global_admin'`).get();
  res.json({ needsBootstrap: (row?.c ?? 0) === 0 });
}));
publicAndAuthRouter.post("/auth/global-admin/bootstrap", rateLimit("global_bootstrap", 5, 6e4), asyncHandler(async (req, res) => {
  const existing = await db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'global_admin'`).get();
  if ((existing?.c ?? 0) > 0) {
    res.status(403).json({ error: "Platform administrator is already configured. Please sign in normally." });
    return;
  }
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    password: z.string().min(10).max(128)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all fields with a strong password." });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.password);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dup = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(parsed.data.email);
  if (dup) {
    res.status(409).json({ error: "An account with this email already exists." });
    return;
  }
  const id = newId("usr");
  const mfaSecret = generateBase32Secret();
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, admin_role_id, identifier_code, department_name, designation, account_status, two_factor_enabled, two_factor_secret, mfa_type)
    VALUES (?, NULL, ?, ?, ?, '', 'global_admin', 'ar_super', 'ENX-GA-001', 'Platform Operations', 'Super Administrator', 'active', 1, ?, 'totp')
  `).run(id, parsed.data.fullName, parsed.data.email.toLowerCase(), hashPassword(parsed.data.password), mfaSecret);
  const otpauthUri = buildOtpAuthUri(parsed.data.email.toLowerCase(), mfaSecret);
  await recordAudit(null, "auth.global_admin_bootstrapped", "user", id, "", parsed.data.email.toLowerCase(), "First-run administrator setup", null);
  res.status(201).json({
    ok: true,
    mfaSecret,
    otpauthUri,
    message: "Platform administrator account created. Save the authenticator secret in your TOTP app before signing in."
  });
}));
publicAndAuthRouter.post("/auth/verify-2fa", rateLimit("login_2fa", 10, 6e4), asyncHandler(async (req, res) => {
  const schema = z.object({
    pendingToken: z.string().min(10),
    code: z.string().trim().regex(/^\d{6}$/)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid 6-digit verification code." });
    return;
  }
  const found = await getUserByToken(parsed.data.pendingToken);
  if (!found) {
    res.status(401).json({ error: "Verification session expired. Please sign in again." });
    return;
  }
  const row = await db.prepare("SELECT two_factor_secret FROM users WHERE id = ?").get(found.user.id);
  const expected = row?.two_factor_secret || "";
  if (!verifyMfaCode(expected, parsed.data.code)) {
    await recordAudit(found.user, "auth.mfa_failed", "user", found.user.id, "", "Invalid code", "MFA verification failed", found.user.school_id);
    res.status(401).json({ error: "Invalid two-factor authentication code. Check your authenticator app and try again." });
    return;
  }
  await db.prepare("UPDATE sessions SET two_factor_verified = 1 WHERE id = ?").run(found.sessionId);
  await recordAudit(found.user, "auth.mfa_verified", "user", found.user.id, "", "Verified", "MFA code verified", found.user.school_id);
  res.json({
    token: parsed.data.pendingToken,
    user: found.user
  });
}));
publicAndAuthRouter.get("/auth/mfa/status", requireAuth, asyncHandler(async (req, res) => {
  const row = await db.prepare("SELECT two_factor_enabled, two_factor_secret, mfa_type FROM users WHERE id = ?").get(req.user.id);
  const isLegacyStatic = Boolean(row?.two_factor_secret && /^\d{6}$/.test(row.two_factor_secret));
  res.json({
    enabled: Number(row?.two_factor_enabled || 0) === 1,
    mfaType: isLegacyStatic ? "legacy_code" : "totp",
    needsUpgrade: isLegacyStatic
  });
}));
publicAndAuthRouter.post("/auth/mfa/setup", requireAuth, rateLimit("mfa_setup", 10, 6e4), asyncHandler(async (req, res) => {
  const secret = generateBase32Secret();
  const otpauthUri = buildOtpAuthUri(req.user.email, secret);
  res.json({ secret, otpauthUri, message: "Add this secret to your authenticator app and submit a 6-digit code to activate." });
}));
publicAndAuthRouter.post("/auth/mfa/confirm", requireAuth, rateLimit("mfa_confirm", 10, 6e4), asyncHandler(async (req, res) => {
  const schema = z.object({
    secret: z.string().trim().min(16).max(64),
    code: z.string().trim().regex(/^\d{6}$/)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide the setup secret and a 6-digit verification code from your authenticator app." });
    return;
  }
  if (!verifyMfaCode(parsed.data.secret, parsed.data.code)) {
    res.status(400).json({ error: "That 6-digit code does not match the new authenticator secret. Please try again." });
    return;
  }
  await db.prepare(`UPDATE users SET two_factor_enabled = 1, two_factor_secret = ?, mfa_type = 'totp' WHERE id = ?`).run(
    parsed.data.secret.toUpperCase(),
    req.user.id
  );
  await recordAudit(req.user, "auth.mfa_updated", "user", req.user.id, "", "TOTP active", "Authenticator MFA enrolled/rotated", req.user.school_id);
  res.json({ ok: true, message: "Authenticator-based two-factor verification is now active." });
}));
publicAndAuthRouter.post("/auth/register", rateLimit("register", 10, 6e4), asyncHandler(async (req, res) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    password: z.string().min(10).max(128),
    phone: z.string().trim().max(40).optional().default(""),
    role: z.enum(["student", "teacher", "parent"]),
    schoolId: z.string().trim().optional().default("sch_apex")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all fields. Password must be at least 10 characters with uppercase, lowercase, number, and symbol." });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.password);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const dup = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(parsed.data.email);
  if (dup) {
    res.status(409).json({ error: "An account with this email already exists." });
    return;
  }
  const school = await db.prepare("SELECT id, school_name FROM schools WHERE id = ?").get(parsed.data.schoolId);
  if (!school) {
    res.status(400).json({ error: "Selected institution was not found." });
    return;
  }
  const id = newId("usr");
  const codePrefix = parsed.data.role === "student" ? "STD" : parsed.data.role === "teacher" ? "STF" : "PAR";
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, account_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, school.id, parsed.data.fullName, parsed.data.email.toLowerCase(), hashPassword(parsed.data.password), parsed.data.phone, parsed.data.role, `${codePrefix}-2026-${crypto3.randomInt(100, 999)}`);
  if (parsed.data.role === "student") {
    const courses = await db.prepare(`SELECT id FROM courses WHERE school_id = ? AND status = 'active' LIMIT 3`).all(school.id);
    for (const c of courses) {
      await db.prepare(`INSERT OR IGNORE INTO course_enrollments (id, school_id, course_id, student_id, progress_percent) VALUES (?, ?, ?, ?, 0)`).run(newId("enr"), school.id, c.id, id);
    }
  }
  const session = await createSession(id, true, String(req.ip || ""), String(req.headers["user-agent"] || ""));
  const userObj = await db.prepare(`SELECT id, school_id, full_name, email, phone, role, identifier_code, account_status FROM users WHERE id = ?`).get(id);
  await recordAudit(
    { ...userObj, school_id: school.id, full_name: String(userObj.full_name) },
    "auth.registered",
    "user",
    id,
    "",
    parsed.data.role,
    "Self-service registration",
    school.id
  );
  res.status(201).json({
    token: session.token,
    user: { ...userObj, school_name: school.school_name, timezone: "Africa/Lagos" }
  });
}));
publicAndAuthRouter.post("/auth/forgot-password", rateLimit("forgot", 10, 6e4), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid email address." });
    return;
  }
  const user = await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(parsed.data.email);
  if (user) {
    const token = crypto3.randomBytes(20).toString("hex");
    const tokenHash = crypto3.createHash("sha256").update(token).digest("hex");
    const expires = new Date(Date.now() + 36e5).toISOString();
    await db.prepare("INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").run(newId("pwr"), user.id, tokenHash, expires);
  }
  res.json({ ok: true, message: "If an account matches that email, password reset instructions have been sent." });
}));
publicAndAuthRouter.post("/auth/logout", asyncHandler(async (req, res) => {
  const raw = extractBearer(req);
  if (raw) {
    const tokenHash = crypto3.createHash("sha256").update(raw).digest("hex");
    await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE token_hash = ?`).run(tokenHash);
  }
  res.json({ ok: true });
}));
publicAndAuthRouter.get("/auth/me", requireAuth, asyncHandler(async (req, res) => {
  const school = req.user.school_id ? await db.prepare(`
        SELECT s.*, sub.expiry_date, sub.subscription_status, p.name as plan_name, p.student_limit, p.teacher_limit, p.storage_limit, p.ai_quota_limit
        FROM schools s
        LEFT JOIN subscriptions sub ON sub.school_id = s.id
        LEFT JOIN subscription_plans p ON p.id = sub.plan_id
        WHERE s.id = ?
        ORDER BY sub.created_at DESC LIMIT 1
      `).get(req.user.school_id) : null;
  const activeSession = req.user.school_id ? await db.prepare(`SELECT name FROM academic_sessions WHERE school_id = ? AND is_active = 1 LIMIT 1`).get(req.user.school_id) : null;
  res.json({ user: req.user, school, activeSession });
}));
publicAndAuthRouter.put("/auth/profile", requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(40).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please provide valid profile details." });
    return;
  }
  await db.prepare("UPDATE users SET full_name = ?, phone = ? WHERE id = ?").run(parsed.data.fullName, parsed.data.phone, req.user.id);
  res.json({ ok: true, message: "Profile updated successfully." });
}));
publicAndAuthRouter.put("/auth/change-password", requireAuth, asyncHandler(async (req, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(10).max(128)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "New password must be at least 10 characters and include uppercase, lowercase, number, and symbol." });
    return;
  }
  const pwCheck = validatePasswordPolicy(parsed.data.newPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  const row = await db.prepare("SELECT password_hash FROM users WHERE id = ?").get(req.user.id);
  if (!verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(parsed.data.newPassword), req.user.id);
  await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND id != ? AND revoked_at IS NULL`).run(req.user.id, req.sessionId || "");
  await recordAudit(req.user, "auth.password_changed", "user", req.user.id, "", "Password updated", "Other sessions revoked", req.user.school_id);
  res.json({ ok: true, message: "Password updated successfully. Other active sessions have been signed out." });
}));
publicAndAuthRouter.get("/public/schools-list", asyncHandler(async (_req, res) => {
  const schools = await db.prepare(`SELECT id, school_name, institution_type FROM schools WHERE status IN ('active','trial') ORDER BY school_name ASC`).all();
  res.json({ schools });
}));

// server/routes/academics.ts
import crypto4 from "node:crypto";
import { Router as Router2 } from "express";
import { z as z2 } from "zod";

// server/ws.ts
function pushUserNotification(_userId, _notification) {
}
async function getLiveRoster(liveClassId) {
  return db.prepare(`
      SELECT p.id, p.user_id, p.joined_at, p.left_at, p.last_seen_at, p.connection_status,
             p.attendance_duration, p.hand_raised, p.is_muted, u.full_name, u.role
      FROM live_class_participants p
      JOIN users u ON u.id = p.user_id
      WHERE p.live_class_id = ?
      ORDER BY p.joined_at ASC
    `).all(liveClassId);
}
async function canAccessChatRoom(user, roomId) {
  const room = await db.prepare("SELECT school_id, room_type FROM chat_rooms WHERE id = ?").get(roomId);
  if (!room) return false;
  if (user.role === "global_admin") return true;
  if (room.school_id !== user.school_id) return false;
  if (user.role === "school_admin") return true;
  const member = await db.prepare("SELECT id FROM chat_room_members WHERE room_id = ? AND user_id = ?").get(roomId, user.id);
  if (member) return true;
  if (room.room_type === "course_discussion" || room.room_type === "live_class" || room.room_type === "class_group") {
    if (user.role === "teacher" || user.role === "student") return true;
  }
  return false;
}

// server/routes/academics.ts
var academicsRouter = Router2();
academicsRouter.get("/courses", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student") {
    const courses2 = await db.prepare(`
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
    res.json({ courses: courses2 });
    return;
  }
  if (u.role === "teacher") {
    const courses2 = await db.prepare(`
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
    res.json({ courses: courses2 });
    return;
  }
  if (u.role === "school_admin") {
    const courses2 = await db.prepare(`
      SELECT c.*, u.full_name as teacher_name, cl.name as class_name,
             (SELECT COUNT(*) FROM course_enrollments e WHERE e.course_id = c.id) as student_count,
             (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) as lesson_count
      FROM courses c
      LEFT JOIN users u ON u.id = c.teacher_id
      LEFT JOIN classes cl ON cl.id = c.class_id
      WHERE c.school_id = ?
      ORDER BY c.created_at DESC
    `).all(u.school_id);
    res.json({ courses: courses2 });
    return;
  }
  const courses = await db.prepare(`SELECT c.*, s.school_name, u.full_name as teacher_name FROM courses c LEFT JOIN schools s ON s.id = c.school_id LEFT JOIN users u ON u.id = c.teacher_id`).all();
  res.json({ courses });
}));
academicsRouter.get("/courses/:id", requireAuth, asyncHandler(async (req, res) => {
  const course = await db.prepare(`
    SELECT c.*, u.full_name as teacher_name, u.email as teacher_email, u.phone as teacher_phone, cl.name as class_name
    FROM courses c
    LEFT JOIN users u ON u.id = c.teacher_id
    LEFT JOIN classes cl ON cl.id = c.class_id
    WHERE c.id = ?
  `).get(req.params.id);
  if (!course || req.user.role !== "global_admin" && course.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Course not found." });
    return;
  }
  const lessons = await db.prepare(`
    SELECT l.*, lp.last_position_seconds, lp.completed
    FROM lessons l
    LEFT JOIN lecture_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
    WHERE l.course_id = ?
    ORDER BY l.sort_order ASC
  `).all(req.user.id, req.params.id);
  const materials = await db.prepare(`SELECT * FROM learning_materials WHERE course_id = ? ORDER BY created_at DESC`).all(req.params.id);
  const assignments = await db.prepare(`SELECT id, title, deadline, total_marks, status FROM assignments WHERE course_id = ? ORDER BY deadline ASC`).all(req.params.id);
  const assessments = await db.prepare(`SELECT id, title, assessment_type, start_time, end_time, duration_minutes, total_marks, status FROM assessments WHERE course_id = ? ORDER BY start_time ASC`).all(req.params.id);
  const announcements = await db.prepare(`SELECT a.*, u.full_name as author_name FROM announcements a JOIN users u ON u.id = a.author_id WHERE a.course_id = ? ORDER BY a.created_at DESC`).all(req.params.id);
  res.json({ course, lessons, materials, assignments, assessments, announcements });
}));
academicsRouter.post("/courses", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    title: z2.string().trim().min(2).max(120),
    code: z2.string().trim().min(2).max(30),
    description: z2.string().trim().max(1e3).optional().default(""),
    syllabus: z2.string().trim().max(2e3).optional().default(""),
    classId: z2.string().trim().optional().nullable(),
    teacherId: z2.string().trim().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Course title and code are required." });
    return;
  }
  const id = newId("crs");
  const teacherId = req.user.role === "teacher" ? req.user.id : parsed.data.teacherId || req.user.id;
  await db.prepare(`
    INSERT INTO courses (id, school_id, class_id, teacher_id, title, code, description, syllabus, thumbnail_url, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '/src/assets/images/course_mathematics_stem_1797934101365.jpg', 'active')
  `).run(id, req.user.school_id, parsed.data.classId || null, teacherId, parsed.data.title, parsed.data.code, parsed.data.description, parsed.data.syllabus);
  if (parsed.data.classId) {
    const students = await db.prepare("SELECT id FROM users WHERE school_id = ? AND class_id = ? AND role = ?").all(req.user.school_id, parsed.data.classId, "student");
    for (const s of students) {
      await db.prepare("INSERT OR IGNORE INTO course_enrollments (id, school_id, course_id, student_id) VALUES (?, ?, ?, ?)").run(newId("enr"), req.user.school_id, id, s.id);
    }
  }
  await recordAudit(req.user, "course.created", "course", id, "", parsed.data.title, "Course added");
  res.status(201).json({ ok: true, id });
}));
academicsRouter.post("/courses/:id/lessons", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const course = await db.prepare("SELECT school_id FROM courses WHERE id = ?").get(req.params.id);
  if (!course || course.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Course not found." });
    return;
  }
  const schema = z2.object({
    topicName: z2.string().trim().min(1).max(100),
    title: z2.string().trim().min(2).max(160),
    content: z2.string().trim().max(5e3).optional().default(""),
    durationSeconds: z2.number().int().min(0).max(36e3).optional().default(1800)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Lesson title and topic are required." });
    return;
  }
  const id = newId("les");
  const maxRow = await db.prepare("SELECT COALESCE(MAX(sort_order), 0) as m FROM lessons WHERE course_id = ?").get(req.params.id);
  const maxOrder = Number(maxRow?.m || 0);
  await db.prepare(`INSERT INTO lessons (id, school_id, course_id, topic_name, title, content, duration_seconds, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    req.user.school_id,
    req.params.id,
    parsed.data.topicName,
    parsed.data.title,
    parsed.data.content,
    parsed.data.durationSeconds,
    maxOrder + 1
  );
  res.status(201).json({ ok: true, id });
}));
academicsRouter.post("/progress/save", requireAuth, asyncHandler(async (req, res) => {
  const schema = z2.object({
    lessonId: z2.string().optional().nullable(),
    recordingId: z2.string().optional().nullable(),
    lastPositionSeconds: z2.number().min(0),
    durationSeconds: z2.number().min(1)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid progress payload." });
    return;
  }
  const { lessonId, recordingId, lastPositionSeconds, durationSeconds } = parsed.data;
  const completed = lastPositionSeconds / durationSeconds >= 0.9 ? 1 : 0;
  if (lessonId) {
    const existing = await db.prepare("SELECT id FROM lecture_progress WHERE user_id = ? AND lesson_id = ?").get(req.user.id, lessonId);
    if (existing) {
      await db.prepare(`UPDATE lecture_progress SET last_position_seconds = ?, duration_seconds = ?, completed = ?, updated_at = datetime('now') WHERE id = ?`).run(Math.round(lastPositionSeconds), Math.round(durationSeconds), completed, existing.id);
    } else {
      await db.prepare(`INSERT INTO lecture_progress (id, school_id, user_id, lesson_id, last_position_seconds, duration_seconds, completed) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(newId("lp"), req.user.school_id, req.user.id, lessonId, Math.round(lastPositionSeconds), Math.round(durationSeconds), completed);
    }
  } else if (recordingId) {
    const existing = await db.prepare("SELECT id FROM lecture_progress WHERE user_id = ? AND recording_id = ?").get(req.user.id, recordingId);
    if (existing) {
      await db.prepare(`UPDATE lecture_progress SET last_position_seconds = ?, duration_seconds = ?, completed = ?, updated_at = datetime('now') WHERE id = ?`).run(Math.round(lastPositionSeconds), Math.round(durationSeconds), completed, existing.id);
    } else {
      await db.prepare(`INSERT INTO lecture_progress (id, school_id, user_id, recording_id, last_position_seconds, duration_seconds, completed) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(newId("lp"), req.user.school_id, req.user.id, recordingId, Math.round(lastPositionSeconds), Math.round(durationSeconds), completed);
    }
  }
  res.json({ ok: true, completed: Boolean(completed) });
}));
academicsRouter.get("/materials", requireAuth, asyncHandler(async (req, res) => {
  const courseId = req.query.courseId ? String(req.query.courseId) : null;
  const search = req.query.search ? `%${String(req.query.search).toLowerCase()}%` : null;
  let sql = `
    SELECT m.*, c.title as course_title, c.code as course_code, u.full_name as uploaded_by_name
    FROM learning_materials m
    JOIN courses c ON c.id = m.course_id
    LEFT JOIN users u ON u.id = m.uploaded_by
    WHERE m.school_id = ?
  `;
  const params = [req.user.school_id];
  if (courseId) {
    sql += " AND m.course_id = ?";
    params.push(courseId);
  }
  if (search) {
    sql += " AND (LOWER(m.title) LIKE ? OR LOWER(m.description) LIKE ?)";
    params.push(search, search);
  }
  if (req.user.role === "student") {
    sql += ` AND m.moderation_status = 'approved'`;
  }
  sql += " ORDER BY m.created_at DESC";
  const materials = await db.prepare(sql).all(...params);
  res.json({ materials });
}));
academicsRouter.post("/materials", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    courseId: z2.string().min(1),
    title: z2.string().trim().min(2).max(150),
    description: z2.string().trim().max(1e3).optional().default(""),
    fileType: z2.enum(["PDF", "DOC", "DOCX", "PPT", "PPTX", "IMAGE", "AUDIO", "VIDEO"]),
    fileUrl: z2.string().trim().min(1).max(500),
    fileSizeKb: z2.number().int().min(1).max(5e5).optional().default(1024),
    allowDownload: z2.boolean().optional().default(true)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required material fields." });
    return;
  }
  const id = newId("mat");
  await db.prepare(`
    INSERT INTO learning_materials (id, school_id, course_id, uploaded_by, title, description, file_type, file_size_kb, file_url, allow_download, moderation_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved')
  `).run(id, req.user.school_id, parsed.data.courseId, req.user.id, parsed.data.title, parsed.data.description, parsed.data.fileType, parsed.data.fileSizeKb, parsed.data.fileUrl, parsed.data.allowDownload ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));
academicsRouter.get("/materials/:id/download", requireAuth, asyncHandler(async (req, res) => {
  const mat = await db.prepare("SELECT * FROM learning_materials WHERE id = ?").get(req.params.id);
  if (!mat || req.user.role !== "global_admin" && mat.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Material not found." });
    return;
  }
  if (req.user.role === "student" && Number(mat.allow_download) !== 1) {
    res.status(403).json({ error: "Downloads are disabled for this material by your institution." });
    return;
  }
  res.json({ ok: true, title: mat.title, fileType: mat.file_type, content: `EduNexa Verified Learning Material
Title: ${mat.title}
Type: ${mat.file_type}
Description: ${mat.description}
` });
}));
academicsRouter.patch("/materials/:id/moderate", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || "approved");
  if (!["approved", "rejected", "archived"].includes(status)) {
    res.status(400).json({ error: "Invalid moderation status." });
    return;
  }
  await db.prepare("UPDATE learning_materials SET moderation_status = ? WHERE id = ? AND school_id = ?").run(status, req.params.id, req.user.school_id);
  res.json({ ok: true });
}));
academicsRouter.get("/recordings", requireAuth, asyncHandler(async (req, res) => {
  if (!await isFeatureEnabledForSchool("recording_library", req.user.school_id) && req.user.role !== "global_admin") {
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
    WHERE r.school_id = ? ${req.user.role === "student" ? "AND r.is_published = 1" : ""}
    ORDER BY r.created_at DESC
  `).all(req.user.id, req.user.school_id);
  res.json({ recordings: recs });
}));
academicsRouter.post("/recordings", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    courseId: z2.string().min(1),
    title: z2.string().trim().min(2).max(160),
    duration: z2.number().int().min(60).max(36e3).optional().default(1800),
    allowDownload: z2.boolean().optional().default(false),
    isPublished: z2.boolean().optional().default(true)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Course and lecture title are required." });
    return;
  }
  const id = newId("rec");
  await db.prepare(`
    INSERT INTO live_class_recordings (id, school_id, course_id, teacher_id, title, storage_url, duration, allow_download, is_published, size_mb)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 180.0)
  `).run(id, req.user.school_id, parsed.data.courseId, req.user.id, parsed.data.title, `#recording-${id}`, parsed.data.duration, parsed.data.allowDownload ? 1 : 0, parsed.data.isPublished ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));
academicsRouter.patch("/recordings/:id", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const isPublished = req.body?.isPublished ? 1 : 0;
  await db.prepare("UPDATE live_class_recordings SET is_published = ? WHERE id = ? AND school_id = ?").run(isPublished, req.params.id, req.user.school_id);
  res.json({ ok: true });
}));
academicsRouter.get("/live-classes", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "global_admin") {
    const rows2 = await db.prepare(`
      SELECT lc.*, s.school_name, c.title as course_title, u.full_name as teacher_name,
             (SELECT COUNT(*) FROM live_class_participants p WHERE p.live_class_id = lc.id AND p.connection_status = 'connected') as active_participants
      FROM live_classes lc
      JOIN schools s ON s.id = lc.school_id
      JOIN courses c ON c.id = lc.course_id
      JOIN users u ON u.id = lc.teacher_id
      ORDER BY lc.scheduled_start DESC
    `).all();
    res.json({ liveClasses: rows2 });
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
academicsRouter.post("/live-classes", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    courseId: z2.string().min(1),
    title: z2.string().trim().min(3).max(160),
    description: z2.string().trim().max(1e3).optional().default(""),
    scheduledStart: z2.string().min(10),
    durationMinutes: z2.number().int().min(15).max(300).optional().default(60),
    recordingEnabled: z2.boolean().optional().default(true)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required live class fields." });
    return;
  }
  const school = await db.prepare("SELECT timezone FROM schools WHERE id = ?").get(req.user.school_id);
  const startMs = new Date(parsed.data.scheduledStart).getTime();
  if (Number.isNaN(startMs)) {
    res.status(400).json({ error: "Invalid start date/time." });
    return;
  }
  const endIso = new Date(startMs + parsed.data.durationMinutes * 6e4).toISOString();
  const id = newId("lc");
  await db.prepare(`
    INSERT INTO live_classes (id, school_id, course_id, teacher_id, title, description, scheduled_start, scheduled_end, status, recording_enabled, timezone)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)
  `).run(id, req.user.school_id, parsed.data.courseId, req.user.id, parsed.data.title, parsed.data.description, new Date(startMs).toISOString(), endIso, parsed.data.recordingEnabled ? 1 : 0, school?.timezone || "Africa/Lagos");
  const roomId = newId("rm");
  await db.prepare(`
    INSERT INTO chat_rooms (id, school_id, room_name, room_type, course_id, live_class_id, created_by)
    VALUES (?, ?, ?, 'live_class', ?, ?, ?)
  `).run(roomId, req.user.school_id, `${parsed.data.title} Chat`, parsed.data.courseId, id, req.user.id);
  await db.prepare(`INSERT INTO chat_room_members (id, room_id, user_id, role) VALUES (?, ?, ?, 'moderator')`).run(newId("crm"), roomId, req.user.id);
  const enrolled = await db.prepare("SELECT student_id FROM course_enrollments WHERE course_id = ?").all(parsed.data.courseId);
  for (const e of enrolled) {
    const nId = newId("ntf");
    const title = "New Live Class Scheduled";
    const msg = `${req.user.full_name} scheduled "${parsed.data.title}".`;
    await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'live_class', ?, ?, 'live_classes')`).run(nId, req.user.school_id, e.student_id, title, msg);
    pushUserNotification(e.student_id, { id: nId, title, message: msg, category: "live_class", link_section: "live_classes", is_read: 0 });
  }
  res.status(201).json({ ok: true, id, chatRoomId: roomId });
}));
academicsRouter.post("/live-classes/:id/join-token", requireAuth, asyncHandler(async (req, res) => {
  const lc = await db.prepare(`
    SELECT lc.*, c.title as course_title, u.full_name as teacher_name,
           (SELECT id FROM chat_rooms cr WHERE cr.live_class_id = lc.id LIMIT 1) as chat_room_id
    FROM live_classes lc
    JOIN courses c ON c.id = lc.course_id
    JOIN users u ON u.id = lc.teacher_id
    WHERE lc.id = ?
  `).get(req.params.id);
  if (!lc) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  if (req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(403).json({ error: "You do not have permission to join this classroom." });
    return;
  }
  if (lc.status === "ended") {
    res.status(409).json({ error: "This live class has ended." });
    return;
  }
  if (req.user.role === "student" && lc.status === "scheduled") {
    res.status(403).json({ error: "This class has not started yet. Please wait for your teacher." });
    return;
  }
  if (req.user.role === "student" && Number(lc.is_locked) === 1) {
    res.status(403).json({ error: "This classroom is currently locked by the teacher." });
    return;
  }
  const joinToken = crypto4.randomBytes(24).toString("base64url");
  res.json({
    ok: true,
    joinToken,
    expiresInSeconds: 3600,
    liveClass: lc
  });
}));
academicsRouter.post("/live-classes/:id/join", requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare(`
    SELECT lc.*, c.title as course_title, u.full_name as teacher_name,
           (SELECT id FROM chat_rooms cr WHERE cr.live_class_id = lc.id LIMIT 1) as chat_room_id
    FROM live_classes lc
    JOIN courses c ON c.id = lc.course_id
    JOIN users u ON u.id = lc.teacher_id
    WHERE lc.id = ?
  `).get(liveClassId);
  if (!lc) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  if (req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(403).json({ error: "You do not have permission to join this classroom." });
    return;
  }
  if (lc.status === "ended") {
    res.status(409).json({ error: "This live class has ended." });
    return;
  }
  if (req.user.role === "student" && lc.status === "scheduled") {
    res.status(403).json({ error: "This class has not started yet. Please wait for your teacher." });
    return;
  }
  if (req.user.role === "student" && Number(lc.is_locked) === 1) {
    res.status(403).json({ error: "This classroom is currently locked by the teacher." });
    return;
  }
  const existingRow = await db.prepare("SELECT id, rejoin_count, connection_status FROM live_class_participants WHERE live_class_id = ? AND user_id = ?").get(liveClassId, req.user.id);
  if (existingRow && existingRow.connection_status === "removed" && req.user.role === "student") {
    res.status(403).json({ error: "You have been removed from this classroom by the moderator." });
    return;
  }
  let participantId;
  if (existingRow) {
    participantId = existingRow.id;
    await db.prepare(`
      UPDATE live_class_participants
      SET connection_status = 'connected', rejoin_count = ?, last_seen_at = datetime('now')
      WHERE id = ?
    `).run(Number(existingRow.rejoin_count || 0) + 1, participantId);
  } else {
    participantId = newId("lcp");
    await db.prepare(`
      INSERT INTO live_class_participants (id, live_class_id, user_id, joined_at, last_seen_at, connection_status, attendance_duration)
      VALUES (?, ?, ?, datetime('now'), datetime('now'), 'connected', 0)
    `).run(participantId, liveClassId, req.user.id);
  }
  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, participantId, liveClass: lc, participants });
}));
function computeServerElapsedSeconds(lastSeenAt) {
  if (!lastSeenAt) return 0;
  const raw = String(lastSeenAt);
  const iso = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const lastMs = new Date(iso).getTime();
  if (Number.isNaN(lastMs)) return 0;
  return Math.max(0, Math.min(60, Math.round((Date.now() - lastMs) / 1e3)));
}
academicsRouter.post("/live-classes/:id/heartbeat", requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare("SELECT * FROM live_classes WHERE id = ?").get(liveClassId);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  const row = await db.prepare("SELECT id, attendance_duration, last_seen_at, connection_status, is_muted FROM live_class_participants WHERE live_class_id = ? AND user_id = ?").get(liveClassId, req.user.id);
  if (row && row.connection_status !== "removed") {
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
    removed: row?.connection_status === "removed"
  });
}));
academicsRouter.post("/live-classes/:id/leave", requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare("SELECT school_id FROM live_classes WHERE id = ?").get(liveClassId);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.json({ ok: true });
    return;
  }
  const row = await db.prepare("SELECT id, attendance_duration, last_seen_at, connection_status FROM live_class_participants WHERE live_class_id = ? AND user_id = ?").get(liveClassId, req.user.id);
  if (row && row.connection_status !== "removed") {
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
academicsRouter.get("/live-classes/:id/state", requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare("SELECT * FROM live_classes WHERE id = ?").get(liveClassId);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  const participants = await getLiveRoster(liveClassId);
  const mine = participants.find((p) => String(p.user_id) === req.user.id);
  res.json({
    ok: true,
    liveClass: lc,
    participants,
    removed: mine?.connection_status === "removed"
  });
}));
academicsRouter.post("/live-classes/:id/hand", requireAuth, asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare("SELECT school_id FROM live_classes WHERE id = ?").get(liveClassId);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  const raised = req.body?.raised ? 1 : 0;
  await db.prepare("UPDATE live_class_participants SET hand_raised = ? WHERE live_class_id = ? AND user_id = ?").run(raised, liveClassId, req.user.id);
  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, participants });
}));
academicsRouter.post("/live-classes/:id/moderate", requireAuth, requireRole("teacher", "school_admin", "global_admin"), asyncHandler(async (req, res) => {
  const liveClassId = String(req.params.id);
  const lc = await db.prepare("SELECT * FROM live_classes WHERE id = ?").get(liveClassId);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  const action = String(req.body?.action || "");
  if (action === "mute_all") {
    await db.prepare("UPDATE live_class_participants SET is_muted = 1 WHERE live_class_id = ? AND user_id != ?").run(liveClassId, req.user.id);
    await db.prepare("UPDATE live_classes SET allow_student_mic = 0 WHERE id = ?").run(liveClassId);
  } else if (action === "mute_student") {
    const targetId = String(req.body?.userId || "");
    const muted = req.body?.muted ? 1 : 0;
    await db.prepare("UPDATE live_class_participants SET is_muted = ? WHERE live_class_id = ? AND user_id = ?").run(muted, liveClassId, targetId);
  } else if (action === "lock") {
    const locked = req.body?.locked ? 1 : 0;
    await db.prepare("UPDATE live_classes SET is_locked = ? WHERE id = ?").run(locked, liveClassId);
  } else if (action === "chat_toggle") {
    const enabled = req.body?.enabled ? 1 : 0;
    await db.prepare("UPDATE live_classes SET chat_enabled = ? WHERE id = ?").run(enabled, liveClassId);
  } else if (action === "recording_toggle") {
    const recording = req.body?.recording ? 1 : 0;
    await db.prepare("UPDATE live_classes SET is_recording = ? WHERE id = ?").run(recording, liveClassId);
  } else if (action === "remove_participant") {
    const targetId = String(req.body?.userId || "");
    await db.prepare(`UPDATE live_class_participants SET connection_status = 'removed', left_at = datetime('now') WHERE live_class_id = ? AND user_id = ?`).run(liveClassId, targetId);
  } else if (action === "end") {
    await db.prepare(`UPDATE live_classes SET status = 'ended', actual_end = datetime('now'), is_recording = 0 WHERE id = ?`).run(liveClassId);
  } else {
    res.status(400).json({ error: "Unsupported moderation action." });
    return;
  }
  const updated = await db.prepare("SELECT * FROM live_classes WHERE id = ?").get(liveClassId);
  const participants = await getLiveRoster(liveClassId);
  res.json({ ok: true, liveClass: updated, participants });
}));
academicsRouter.post("/live-classes/:id/status", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const action = String(req.body?.action || "");
  const lc = await db.prepare("SELECT * FROM live_classes WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!lc) {
    res.status(404).json({ error: "Live class not found." });
    return;
  }
  if (action === "start") {
    await db.prepare(`UPDATE live_classes SET status = 'live', actual_start = COALESCE(actual_start, datetime('now')) WHERE id = ?`).run(req.params.id);
  } else if (action === "pause") {
    await db.prepare(`UPDATE live_classes SET status = 'paused' WHERE id = ?`).run(req.params.id);
  } else if (action === "end") {
    await db.prepare(`UPDATE live_classes SET status = 'ended', actual_end = datetime('now'), is_recording = 0 WHERE id = ?`).run(req.params.id);
  } else if (action === "cancel") {
    await db.prepare(`UPDATE live_classes SET status = 'cancelled' WHERE id = ?`).run(req.params.id);
  } else {
    res.status(400).json({ error: "Unsupported action." });
    return;
  }
  await recordAudit(req.user, `live_class.${action}`, "live_class", req.params.id, String(lc.status), action, "Classroom control");
  res.json({ ok: true });
}));
academicsRouter.get("/live-classes/:id/attendance", requireAuth, requireRole("teacher", "school_admin", "global_admin"), asyncHandler(async (req, res) => {
  const lc = await db.prepare("SELECT school_id FROM live_classes WHERE id = ?").get(req.params.id);
  if (!lc || req.user.role !== "global_admin" && lc.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Live class not found." });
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
academicsRouter.get("/chat/rooms", requireAuth, asyncHandler(async (req, res) => {
  const rooms = await db.prepare(`
    SELECT r.*, c.title as course_title,
           (SELECT COUNT(*) FROM chat_room_members m WHERE m.room_id = r.id) as member_count,
           (SELECT COUNT(*) FROM chat_messages msg WHERE msg.room_id = r.id AND msg.deleted_at IS NULL) as message_count
    FROM chat_rooms r
    LEFT JOIN courses c ON c.id = r.course_id
    WHERE r.school_id = ?
    ORDER BY r.created_at DESC
  `).all(req.user.school_id);
  const allowed = [];
  for (const r of rooms) {
    if (await canAccessChatRoom(req.user, r.id)) {
      allowed.push(r);
    }
  }
  res.json({ rooms: allowed });
}));
academicsRouter.get("/chat/rooms/:roomId/messages", requireAuth, asyncHandler(async (req, res) => {
  if (!await canAccessChatRoom(req.user, req.params.roomId)) {
    res.status(403).json({ error: "You do not have permission to access this room." });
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
academicsRouter.post("/chat/rooms/:roomId/messages", requireAuth, asyncHandler(async (req, res) => {
  const roomId = String(req.params.roomId);
  if (!await canAccessChatRoom(req.user, roomId)) {
    res.status(403).json({ error: "You do not have permission to post in this room." });
    return;
  }
  const schema = z2.object({
    message: z2.string().trim().min(1).max(2e3),
    replyToId: z2.string().optional().nullable(),
    isAnnouncement: z2.boolean().optional().default(false)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Message cannot be empty." });
    return;
  }
  if (req.user.role === "student") {
    const room = await db.prepare("SELECT live_class_id FROM chat_rooms WHERE id = ?").get(roomId);
    if (room?.live_class_id) {
      const lc = await db.prepare("SELECT chat_enabled FROM live_classes WHERE id = ?").get(room.live_class_id);
      if (lc && Number(lc.chat_enabled) === 0) {
        res.status(403).json({ error: "Chat is currently disabled by the teacher." });
        return;
      }
    }
  }
  const id = newId("msg");
  const isAnn = req.user.role === "teacher" || req.user.role === "school_admin" ? parsed.data.isAnnouncement ? 1 : 0 : 0;
  await db.prepare(`
    INSERT INTO chat_messages (id, room_id, sender_id, reply_to_id, message, is_announcement)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, roomId, req.user.id, parsed.data.replyToId || null, parsed.data.message, isAnn);
  const created = await db.prepare(`
    SELECT m.*, u.full_name as sender_name, u.role as sender_role
    FROM chat_messages m JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(id);
  res.status(201).json({ ok: true, message: created });
}));
academicsRouter.patch("/chat/messages/:id", requireAuth, asyncHandler(async (req, res) => {
  const schema = z2.object({ message: z2.string().trim().min(1).max(2e3) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Message cannot be empty." });
    return;
  }
  const existing = await db.prepare("SELECT room_id, sender_id FROM chat_messages WHERE id = ?").get(req.params.id);
  if (!existing || !await canAccessChatRoom(req.user, existing.room_id)) {
    res.status(404).json({ error: "Message not found." });
    return;
  }
  if (existing.sender_id !== req.user.id) {
    res.status(403).json({ error: "You can only edit your own messages." });
    return;
  }
  await db.prepare(`UPDATE chat_messages SET message = ?, updated_at = datetime('now') WHERE id = ?`).run(parsed.data.message, req.params.id);
  res.json({ ok: true, messageId: req.params.id, message: parsed.data.message });
}));
academicsRouter.delete("/chat/messages/:id", requireAuth, asyncHandler(async (req, res) => {
  const existing = await db.prepare("SELECT room_id, sender_id FROM chat_messages WHERE id = ?").get(req.params.id);
  if (!existing || !await canAccessChatRoom(req.user, existing.room_id)) {
    res.status(404).json({ error: "Message not found." });
    return;
  }
  if (existing.sender_id !== req.user.id && !["teacher", "school_admin", "global_admin"].includes(req.user.role)) {
    res.status(403).json({ error: "You do not have permission to delete this message." });
    return;
  }
  await db.prepare(`UPDATE chat_messages SET deleted_at = datetime('now'), message = '[Message removed]' WHERE id = ?`).run(req.params.id);
  res.json({ ok: true, messageId: req.params.id });
}));
academicsRouter.post("/chat/messages/:id/report", requireAuth, asyncHandler(async (req, res) => {
  const existing = await db.prepare("SELECT room_id FROM chat_messages WHERE id = ?").get(req.params.id);
  if (!existing || !await canAccessChatRoom(req.user, existing.room_id)) {
    res.status(404).json({ error: "Message not found." });
    return;
  }
  const reason = String(req.body?.reason || "Inappropriate content").slice(0, 300);
  await db.prepare("UPDATE chat_messages SET is_reported = 1, report_reason = ? WHERE id = ?").run(reason, req.params.id);
  res.json({ ok: true, message: "Message flagged for moderator review." });
}));
academicsRouter.get("/timetable", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student" && u.class_id) {
    const entries2 = await db.prepare(`
      SELECT t.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name, cl.name as class_name
      FROM timetable_entries t
      JOIN courses c ON c.id = t.course_id
      JOIN users u ON u.id = t.teacher_id
      JOIN classes cl ON cl.id = t.class_id
      WHERE t.school_id = ? AND t.class_id = ?
      ORDER BY t.day_of_week, t.start_time
    `).all(u.school_id, u.class_id);
    res.json({ entries: entries2 });
    return;
  }
  if (u.role === "teacher") {
    const entries2 = await db.prepare(`
      SELECT t.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name, cl.name as class_name
      FROM timetable_entries t
      JOIN courses c ON c.id = t.course_id
      JOIN users u ON u.id = t.teacher_id
      JOIN classes cl ON cl.id = t.class_id
      WHERE t.school_id = ? AND t.teacher_id = ?
      ORDER BY t.day_of_week, t.start_time
    `).all(u.school_id, u.id);
    res.json({ entries: entries2 });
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
academicsRouter.post("/timetable", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    classId: z2.string().min(1),
    courseId: z2.string().min(1),
    teacherId: z2.string().min(1),
    dayOfWeek: z2.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]),
    startTime: z2.string().min(4),
    endTime: z2.string().min(4),
    location: z2.string().trim().min(1).max(120)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all timetable fields." });
    return;
  }
  const d = parsed.data;
  const conflict = await db.prepare(`
    SELECT id, location FROM timetable_entries
    WHERE school_id = ? AND day_of_week = ?
    AND (teacher_id = ? OR class_id = ?)
    AND start_time < ? AND end_time > ?
  `).get(req.user.school_id, d.dayOfWeek, d.teacherId, d.classId, d.endTime, d.startTime);
  if (conflict) {
    res.status(409).json({ error: "Scheduling conflict detected: teacher or class is already assigned during this slot." });
    return;
  }
  const id = newId("tt");
  await db.prepare(`
    INSERT INTO timetable_entries (id, school_id, class_id, course_id, teacher_id, day_of_week, start_time, end_time, location)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user.school_id, d.classId, d.courseId, d.teacherId, d.dayOfWeek, d.startTime, d.endTime, d.location);
  res.status(201).json({ ok: true, id });
}));
function escapeIcsText(val) {
  return String(val || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function formatIcsUtc(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}
function nextWeekdayDate(dayName, hhmm) {
  const dayMap = {
    Sunday: { idx: 0, code: "SU" },
    Monday: { idx: 1, code: "MO" },
    Tuesday: { idx: 2, code: "TU" },
    Wednesday: { idx: 3, code: "WE" },
    Thursday: { idx: 4, code: "TH" },
    Friday: { idx: 5, code: "FR" },
    Saturday: { idx: 6, code: "SA" }
  };
  const info = dayMap[dayName] || { idx: 1, code: "MO" };
  const [hStr, mStr] = (hhmm || "09:00").split(":");
  const now = /* @__PURE__ */ new Date();
  const diff = (info.idx - now.getUTCDay() + 7) % 7;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff, Math.max(0, Number(hStr || 9) - 1), Number(mStr || 0), 0));
  return { start, byDay: info.code };
}
function buildCalendarHash(raw) {
  return crypto4.createHash("sha256").update(raw).digest("hex");
}
academicsRouter.get("/calendar/token", requireAuth, asyncHandler(async (req, res) => {
  const active = await db.prepare(`
    SELECT id, label, created_at, last_used_at FROM calendar_feed_tokens
    WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1
  `).get(req.user.id);
  res.json({ active: Boolean(active), feed: active || null });
}));
academicsRouter.post("/calendar/token/rotate", requireAuth, asyncHandler(async (req, res) => {
  const label = String(req.body?.label || "EduNexa Schedule").trim().slice(0, 80);
  await db.prepare(`UPDATE calendar_feed_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(req.user.id);
  const rawToken = crypto4.randomBytes(24).toString("base64url");
  const tokenHash = buildCalendarHash(rawToken);
  const id = newId("cft");
  await db.prepare(`
    INSERT INTO calendar_feed_tokens (id, user_id, school_id, token_hash, label)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, req.user.id, req.user.school_id, tokenHash, label);
  res.status(201).json({
    ok: true,
    id,
    token: rawToken,
    feedPath: `/api/calendar/feed/${rawToken}.ics`,
    message: "New private calendar feed link generated. Previous links have been revoked."
  });
}));
academicsRouter.delete("/calendar/token", requireAuth, asyncHandler(async (req, res) => {
  await db.prepare(`UPDATE calendar_feed_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(req.user.id);
  res.json({ ok: true, message: "Calendar feed access revoked. Existing subscriptions will stop updating." });
}));
academicsRouter.get("/calendar/feed/:token.ics", asyncHandler(async (req, res) => {
  const rawToken = String(req.params.token || "").replace(/\.ics$/i, "").trim();
  if (!rawToken || rawToken.length < 16) {
    res.status(404).type("text/plain").send("Calendar feed not found.");
    return;
  }
  const tokenHash = buildCalendarHash(rawToken);
  const tokenRow = await db.prepare(`
    SELECT c.id as token_id, c.user_id, c.school_id, u.role, u.class_id, u.full_name, u.account_status,
           COALESCE(sc.school_name, 'EduNexa') as school_name
    FROM calendar_feed_tokens c
    JOIN users u ON u.id = c.user_id
    LEFT JOIN schools sc ON sc.id = c.school_id
    WHERE c.token_hash = ? AND c.revoked_at IS NULL
  `).get(tokenHash);
  if (!tokenRow || tokenRow.account_status !== "active") {
    res.status(404).type("text/plain").send("Calendar feed revoked or unavailable.");
    return;
  }
  await db.prepare(`UPDATE calendar_feed_tokens SET last_used_at = datetime('now') WHERE id = ?`).run(tokenRow.token_id);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//EduNexa//School Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(`${tokenRow.school_name} \u2014 ${tokenRow.full_name}`)}`,
    "X-WR-TIMEZONE:Africa/Lagos",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H"
  ];
  const dtStamp = formatIcsUtc(/* @__PURE__ */ new Date());
  const pushEvent = (uid, start, end, summary, description, location, rrule) => {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uid}@edunexa.dev`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${formatIcsUtc(start)}`);
    lines.push(`DTEND:${formatIcsUtc(end)}`);
    if (rrule) lines.push(`RRULE:${rrule}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
    lines.push("END:VEVENT");
  };
  if (tokenRow.school_id) {
    let classIds = [];
    if (tokenRow.role === "student" && tokenRow.class_id) {
      classIds = [tokenRow.class_id];
    } else if (tokenRow.role === "parent") {
      const linked = await db.prepare(`
        SELECT u.class_id FROM parent_student_links l
        JOIN users u ON u.id = l.student_id
        WHERE l.parent_id = ? AND l.school_id = ? AND u.class_id IS NOT NULL
      `).all(tokenRow.user_id, tokenRow.school_id);
      classIds = Array.from(new Set(linked.map((l) => l.class_id)));
    }
    let ttRows = [];
    if (tokenRow.role === "teacher") {
      ttRows = await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        WHERE t.school_id = ? AND t.teacher_id = ?
      `).all(tokenRow.school_id, tokenRow.user_id);
    } else if (classIds.length > 0) {
      const ph = classIds.map(() => "?").join(",");
      ttRows = await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name, u.full_name as teacher_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        JOIN users u ON u.id = t.teacher_id
        WHERE t.school_id = ? AND t.class_id IN (${ph})
      `).all(tokenRow.school_id, ...classIds);
    } else if (tokenRow.role === "school_admin") {
      ttRows = await db.prepare(`
        SELECT t.*, c.title as course_title, c.code as course_code, cl.name as class_name, u.full_name as teacher_name
        FROM timetable_entries t
        JOIN courses c ON c.id = t.course_id
        JOIN classes cl ON cl.id = t.class_id
        JOIN users u ON u.id = t.teacher_id
        WHERE t.school_id = ?
      `).all(tokenRow.school_id);
    }
    for (const row of ttRows) {
      const { start, byDay } = nextWeekdayDate(String(row.day_of_week), String(row.start_time));
      const [sh, sm] = String(row.start_time || "09:00").split(":").map(Number);
      const [eh, em] = String(row.end_time || "10:00").split(":").map(Number);
      const durMin = Math.max(30, eh * 60 + em - (sh * 60 + sm));
      const end = new Date(start.getTime() + durMin * 6e4);
      pushEvent(
        `tt-${String(row.id)}`,
        start,
        end,
        `${String(row.course_code || "")}: ${String(row.course_title || "Class")}`,
        `Class: ${String(row.class_name || "")}${row.teacher_name ? ` | Instructor: ${String(row.teacher_name)}` : ""}`,
        String(row.location || tokenRow.school_name),
        `FREQ=WEEKLY;BYDAY=${byDay};COUNT=14`
      );
    }
    const liveRows = await db.prepare(`
      SELECT id, title, description, scheduled_start, scheduled_end FROM live_classes
      WHERE school_id = ? AND status IN ('scheduled', 'live')
      ORDER BY scheduled_start ASC LIMIT 20
    `).all(tokenRow.school_id);
    for (const lc of liveRows) {
      const start = new Date(String(lc.scheduled_start));
      const end = new Date(String(lc.scheduled_end));
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
      pushEvent(
        `lc-${String(lc.id)}`,
        start,
        end,
        `Live Class: ${String(lc.title)}`,
        String(lc.description || "Join inside EduNexa"),
        `${tokenRow.school_name} Online Classroom`
      );
    }
    const asgRows = await db.prepare(`
      SELECT a.id, a.title, a.deadline, c.title as course_title
      FROM assignments a
      JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.status = 'published'
      ORDER BY a.deadline ASC LIMIT 20
    `).all(tokenRow.school_id);
    for (const a of asgRows) {
      const due = new Date(String(a.deadline));
      if (Number.isNaN(due.getTime())) continue;
      const start = new Date(due.getTime() - 30 * 6e4);
      pushEvent(
        `asg-${String(a.id)}`,
        start,
        due,
        `Due: ${String(a.title)}`,
        `Course: ${String(a.course_title || "")}. Submit inside EduNexa.`,
        "EduNexa Assignments"
      );
    }
  }
  lines.push("END:VCALENDAR");
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'inline; filename="edunexa-schedule.ics"');
  res.setHeader("Cache-Control", "no-store");
  res.send(lines.join("\r\n") + "\r\n");
}));
academicsRouter.get("/attendance", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student") {
    const records2 = await db.prepare(`
      SELECT a.*, c.title as course_title FROM attendance_records a
      LEFT JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.student_id = ?
      ORDER BY a.attendance_date DESC
    `).all(u.school_id, u.id);
    res.json({ records: records2 });
    return;
  }
  if (u.role === "parent") {
    const studentId = req.query.studentId ? String(req.query.studentId) : null;
    const linked = await db.prepare("SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?").all(u.id, u.school_id);
    const allowedIds = linked.map((l) => l.student_id);
    const targetId = studentId && allowedIds.includes(studentId) ? studentId : allowedIds[0];
    if (!targetId) {
      res.json({ records: [] });
      return;
    }
    const records2 = await db.prepare(`
      SELECT a.*, c.title as course_title FROM attendance_records a
      LEFT JOIN courses c ON c.id = a.course_id
      WHERE a.school_id = ? AND a.student_id = ?
      ORDER BY a.attendance_date DESC
    `).all(u.school_id, targetId);
    res.json({ records: records2 });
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
academicsRouter.post("/attendance/mark", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    classId: z2.string().optional().nullable(),
    courseId: z2.string().optional().nullable(),
    attendanceDate: z2.string().min(8),
    entries: z2.array(z2.object({
      studentId: z2.string(),
      status: z2.enum(["present", "absent", "late", "excused"]),
      reason: z2.string().optional().default("")
    })).min(1)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid attendance payload." });
    return;
  }
  const { classId, courseId, attendanceDate, entries } = parsed.data;
  for (const e of entries) {
    const existing = await db.prepare(`SELECT id, status FROM attendance_records WHERE school_id = ? AND student_id = ? AND attendance_date = ? AND COALESCE(course_id,'') = COALESCE(?, '')`).get(req.user.school_id, e.studentId, attendanceDate, courseId || null);
    if (existing) {
      await db.prepare(`UPDATE attendance_records SET status = ?, reason = ?, recorded_by = ?, updated_at = datetime('now') WHERE id = ?`).run(e.status, e.reason, req.user.id, existing.id);
      if (existing.status !== e.status) {
        await recordAudit(req.user, "attendance.corrected", "attendance", existing.id, existing.status, e.status, e.reason || "Register correction");
      }
    } else {
      await db.prepare(`
        INSERT INTO attendance_records (id, school_id, class_id, course_id, student_id, recorded_by, attendance_date, status, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(newId("att"), req.user.school_id, classId || null, courseId || null, e.studentId, req.user.id, attendanceDate, e.status, e.reason);
    }
  }
  res.json({ ok: true, saved: entries.length });
}));
academicsRouter.get("/announcements", requireAuth, asyncHandler(async (req, res) => {
  const rows = await db.prepare(`
    SELECT a.*, u.full_name as author_name, c.title as course_title
    FROM announcements a
    JOIN users u ON u.id = a.author_id
    LEFT JOIN courses c ON c.id = a.course_id
    WHERE a.school_id = ?
    ORDER BY a.created_at DESC
  `).all(req.user.school_id);
  res.json({ announcements: rows });
}));
academicsRouter.post("/announcements", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z2.object({
    title: z2.string().trim().min(2).max(160),
    body: z2.string().trim().min(4).max(3e3),
    audience: z2.string().default("all"),
    courseId: z2.string().optional().nullable()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Announcement title and body are required." });
    return;
  }
  const id = newId("ann");
  await db.prepare(`INSERT INTO announcements (id, school_id, author_id, course_id, title, body, audience) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    req.user.school_id,
    req.user.id,
    parsed.data.courseId || null,
    parsed.data.title,
    parsed.data.body,
    parsed.data.audience
  );
  res.status(201).json({ ok: true, id });
}));
academicsRouter.get("/notifications", requireAuth, asyncHandler(async (req, res) => {
  const notifications = await db.prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`).all(req.user.id);
  res.json({ notifications });
}));
academicsRouter.post("/notifications/:id/read", requireAuth, asyncHandler(async (req, res) => {
  await db.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.json({ ok: true });
}));
academicsRouter.post("/notifications/read-all", requireAuth, asyncHandler(async (req, res) => {
  await db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ?").run(req.user.id);
  res.json({ ok: true });
}));
academicsRouter.delete("/notifications/:id", requireAuth, asyncHandler(async (req, res) => {
  await db.prepare("DELETE FROM notifications WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.json({ ok: true });
}));
academicsRouter.get("/students/my", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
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
  `).all(req.user.school_id);
  res.json({ students });
}));

// server/routes/assessments.ts
import { Router as Router3 } from "express";
import { z as z3 } from "zod";
var assessmentsRouter = Router3();
async function computeGrade(schoolId, totalScore) {
  const policy = await db.prepare("SELECT grading_scale FROM grading_policies WHERE school_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1").get(schoolId);
  const scale = policy ? JSON.parse(policy.grading_scale) : [
    { grade: "A", min: 75, max: 100, remark: "Excellent" },
    { grade: "B", min: 65, max: 74, remark: "Very Good" },
    { grade: "C", min: 55, max: 64, remark: "Credit" },
    { grade: "D", min: 50, max: 54, remark: "Pass" },
    { grade: "F", min: 0, max: 49, remark: "Needs Support" }
  ];
  for (const b of scale) {
    if (totalScore >= b.min && totalScore <= b.max) return { grade: b.grade, remark: b.remark };
  }
  return { grade: totalScore >= 50 ? "D" : "F", remark: totalScore >= 50 ? "Pass" : "Needs Support" };
}
function autoGradeAnswer(question, rawAnswer) {
  const qType = String(question.question_type);
  const maxMarks = Number(question.marks || 0);
  const correct = String(question.correct_answer || "").trim();
  const ans = String(rawAnswer || "").trim();
  if (qType === "mcq" || qType === "true_false") {
    if (!correct) return null;
    return ans.toLowerCase() === correct.toLowerCase() ? maxMarks : 0;
  }
  if (qType === "fill_blank") {
    if (!correct) return null;
    return ans.toLowerCase() === correct.toLowerCase() ? maxMarks : 0;
  }
  if (qType === "multiple_select") {
    if (!correct) return null;
    try {
      const expectedArr = JSON.parse(correct).map((s) => s.trim().toLowerCase()).sort();
      const gotArr = JSON.parse(ans || "[]").map((s) => s.trim().toLowerCase()).sort();
      if (expectedArr.length === 0) return 0;
      const matches = gotArr.filter((g) => expectedArr.includes(g)).length;
      const wrong = gotArr.filter((g) => !expectedArr.includes(g)).length;
      if (wrong === 0 && matches === expectedArr.length) return maxMarks;
      return Math.max(0, Math.round((matches - wrong * 0.5) / expectedArr.length * maxMarks * 10) / 10);
    } catch {
      return 0;
    }
  }
  if (qType === "matching") {
    if (!correct) return null;
    try {
      const expectedMap = JSON.parse(correct);
      const gotMap = JSON.parse(ans || "{}");
      const keys = Object.keys(expectedMap);
      if (keys.length === 0) return 0;
      let hit = 0;
      for (const k of keys) {
        if ((gotMap[k] || "").trim().toLowerCase() === (expectedMap[k] || "").trim().toLowerCase()) hit++;
      }
      return Math.round(hit / keys.length * maxMarks * 10) / 10;
    } catch {
      return 0;
    }
  }
  return null;
}
async function finalizeAttempt(attemptId, status) {
  const attempt = await db.prepare("SELECT * FROM assessment_attempts WHERE id = ?").get(attemptId);
  const questions = await db.prepare("SELECT * FROM questions WHERE assessment_id = ?").all(String(attempt.assessment_id));
  const answers = await db.prepare("SELECT * FROM student_answers WHERE attempt_id = ?").all(attemptId);
  const ansMap = new Map(answers.map((a) => [String(a.question_id), a]));
  let totalScore = 0;
  let allAuto = true;
  for (const q of questions) {
    const a = ansMap.get(String(q.id));
    const got = a ? String(a.answer || "") : "";
    const auto = autoGradeAnswer(q, got);
    if (auto !== null) {
      totalScore += auto;
      if (a) {
        await db.prepare(`UPDATE student_answers SET awarded_marks = ?, graded_at = datetime('now') WHERE id = ?`).run(auto, String(a.id));
      } else {
        await db.prepare(`INSERT INTO student_answers (id, attempt_id, question_id, answer, awarded_marks, graded_at) VALUES (?, ?, ?, '', ?, datetime('now'))`).run(newId("sa"), attemptId, String(q.id), auto);
      }
    } else {
      allAuto = false;
      if (a && a.awarded_marks !== null) totalScore += Number(a.awarded_marks);
    }
  }
  const finalStatus = allAuto ? "graded" : status;
  await db.prepare(`UPDATE assessment_attempts SET status = ?, submitted_at = datetime('now'), score = ? WHERE id = ?`).run(finalStatus, totalScore, attemptId);
  return totalScore;
}
assessmentsRouter.get("/assessments", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "global_admin") {
    const rows2 = await db.prepare(`
      SELECT a.*, s.school_name, c.title as course_title, u.full_name as teacher_name,
             (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = a.id) as question_count,
             (SELECT COUNT(*) FROM assessment_attempts att WHERE att.assessment_id = a.id) as attempt_count
      FROM assessments a
      JOIN schools s ON s.id = a.school_id
      JOIN courses c ON c.id = a.course_id
      JOIN users u ON u.id = a.teacher_id
      ORDER BY a.created_at DESC
    `).all();
    res.json({ assessments: rows2 });
    return;
  }
  const rows = await db.prepare(`
    SELECT a.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name,
           (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = a.id) as question_count,
           (SELECT COUNT(*) FROM assessment_attempts att WHERE att.assessment_id = a.id) as attempt_count,
           (SELECT status FROM assessment_attempts att WHERE att.assessment_id = a.id AND att.student_id = ? ORDER BY att.attempt_number DESC LIMIT 1) as my_attempt_status,
           (SELECT score FROM assessment_attempts att WHERE att.assessment_id = a.id AND att.student_id = ? ORDER BY att.attempt_number DESC LIMIT 1) as my_score,
           (SELECT id FROM assessment_attempts att WHERE att.assessment_id = a.id AND att.student_id = ? AND att.status = 'in_progress' ORDER BY att.attempt_number DESC LIMIT 1) as active_attempt_id
    FROM assessments a
    JOIN courses c ON c.id = a.course_id
    JOIN users u ON u.id = a.teacher_id
    WHERE a.school_id = ? ${u.role === "student" ? `AND a.status IN ('published','active','closed')` : ""}
    ORDER BY a.start_time DESC
  `).all(u.id, u.id, u.id, u.school_id);
  res.json({ assessments: rows });
}));
assessmentsRouter.post("/assessments", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    courseId: z3.string().min(1),
    title: z3.string().trim().min(3).max(160),
    assessmentType: z3.enum(["assignment", "class_test", "ca", "midterm", "final_exam", "practical"]),
    description: z3.string().trim().max(1e3).optional().default(""),
    instructions: z3.string().trim().max(2e3).optional().default(""),
    totalMarks: z3.number().min(1).max(1e3),
    passMark: z3.number().min(0).max(1e3),
    startTime: z3.string().min(10),
    endTime: z3.string().min(10),
    durationMinutes: z3.number().int().min(5).max(360),
    randomizeQuestions: z3.boolean().optional().default(false),
    allowMultipleAttempts: z3.boolean().optional().default(false),
    showResultsImmediately: z3.boolean().optional().default(false),
    allowReviewAfterSubmit: z3.boolean().optional().default(false),
    status: z3.enum(["draft", "scheduled", "published", "active"]).optional().default("draft")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required assessment fields." });
    return;
  }
  const d = parsed.data;
  const id = newId("asm");
  await db.prepare(`
    INSERT INTO assessments (id, school_id, course_id, teacher_id, title, assessment_type, description, instructions, total_marks, pass_mark, start_time, end_time, duration_minutes, randomize_questions, allow_multiple_attempts, show_results_immediately, allow_review_after_submit, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user.school_id, d.courseId, req.user.id, d.title, d.assessmentType, d.description, d.instructions, d.totalMarks, d.passMark, d.startTime, d.endTime, d.durationMinutes, d.randomizeQuestions ? 1 : 0, d.allowMultipleAttempts ? 1 : 0, d.showResultsImmediately ? 1 : 0, d.allowReviewAfterSubmit ? 1 : 0, d.status);
  await recordAudit(req.user, "assessment.created", "assessment", id, "", d.title, "Assessment created");
  res.status(201).json({ ok: true, id });
}));
assessmentsRouter.patch("/assessments/:id/status", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || "");
  if (!["draft", "scheduled", "published", "active", "closed", "archived"].includes(status)) {
    res.status(400).json({ error: "Invalid status." });
    return;
  }
  await db.prepare("UPDATE assessments SET status = ? WHERE id = ? AND school_id = ?").run(status, req.params.id, req.user.school_id);
  res.json({ ok: true });
}));
assessmentsRouter.get("/questions/bank", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const questions = await db.prepare(`SELECT * FROM questions WHERE school_id = ? ORDER BY created_at DESC`).all(req.user.school_id);
  res.json({
    questions: questions.map((q) => ({
      ...q,
      options: q.options ? JSON.parse(String(q.options)) : []
    }))
  });
}));
assessmentsRouter.post("/questions", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    assessmentId: z3.string().optional().nullable(),
    subject: z3.string().trim().max(100).optional().default("General"),
    topic: z3.string().trim().max(100).optional().default("Core"),
    classLevel: z3.string().trim().max(50).optional().default("SS2"),
    questionText: z3.string().trim().min(3).max(2e3),
    questionType: z3.enum(["mcq", "true_false", "fill_blank", "short_answer", "essay", "matching", "multiple_select", "file_upload"]),
    marks: z3.number().min(0.5).max(200),
    options: z3.unknown().optional().default([]),
    correctAnswer: z3.unknown().optional().default(""),
    explanation: z3.string().trim().max(1e3).optional().default(""),
    difficulty: z3.enum(["easy", "medium", "hard"]).optional().default("medium"),
    isBankItem: z3.boolean().optional().default(true)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete the required question fields." });
    return;
  }
  const d = parsed.data;
  const id = newId("q");
  const correctStr = typeof d.correctAnswer === "string" ? d.correctAnswer : JSON.stringify(d.correctAnswer);
  await db.prepare(`
    INSERT INTO questions (id, school_id, assessment_id, subject, topic, class_level, question_text, question_type, marks, options, correct_answer, explanation, difficulty, is_bank_item)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user.school_id, d.assessmentId || null, d.subject, d.topic, d.classLevel, d.questionText, d.questionType, d.marks, JSON.stringify(d.options), correctStr, d.explanation, d.difficulty, d.isBankItem ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));
assessmentsRouter.post("/questions/bulk-import", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    assessmentId: z3.string().optional().nullable(),
    rows: z3.array(z3.object({
      subject: z3.string().min(1),
      topic: z3.string().optional().default("General"),
      question_type: z3.enum(["mcq", "true_false", "fill_blank", "short_answer", "essay"]),
      question_text: z3.string().min(3),
      options: z3.array(z3.string()).optional().default([]),
      correct_answer: z3.string().optional().default(""),
      marks: z3.number().min(0.5).max(100).default(2),
      difficulty: z3.enum(["easy", "medium", "hard"]).optional().default("medium")
    })).min(1).max(200)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Bulk import validation failed. Check required columns (subject, question_type, question_text, marks)." });
    return;
  }
  const insert = db.prepare(`
    INSERT INTO questions (id, school_id, assessment_id, subject, topic, class_level, question_text, question_type, marks, options, correct_answer, difficulty, is_bank_item)
    VALUES (?, ?, ?, ?, ?, 'All', ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const r of parsed.data.rows) {
    await insert.run(newId("q"), req.user.school_id, parsed.data.assessmentId || null, r.subject, r.topic, r.question_text, r.question_type, r.marks, JSON.stringify(r.options), r.correct_answer, r.difficulty);
  }
  res.status(201).json({ ok: true, imported: parsed.data.rows.length });
}));
assessmentsRouter.delete("/questions/:id", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  await db.prepare("DELETE FROM questions WHERE id = ? AND school_id = ?").run(req.params.id, req.user.school_id);
  res.json({ ok: true });
}));
assessmentsRouter.post("/assessments/:id/start", requireAuth, requireRole("student"), asyncHandler(async (req, res) => {
  const assessment = await db.prepare("SELECT * FROM assessments WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!assessment) {
    res.status(404).json({ error: "Assessment not found." });
    return;
  }
  if (!["published", "active"].includes(String(assessment.status))) {
    res.status(403).json({ error: "This assessment is not currently open." });
    return;
  }
  const nowMs = Date.now();
  if (nowMs < new Date(String(assessment.start_time)).getTime()) {
    res.status(403).json({ error: "This examination window has not opened yet." });
    return;
  }
  if (nowMs > new Date(String(assessment.end_time)).getTime()) {
    res.status(403).json({ error: "This examination window has closed." });
    return;
  }
  let attempt = await db.prepare(`SELECT * FROM assessment_attempts WHERE assessment_id = ? AND student_id = ? AND status = 'in_progress' ORDER BY attempt_number DESC LIMIT 1`).get(req.params.id, req.user.id);
  if (attempt && new Date(String(attempt.expires_at)).getTime() <= nowMs) {
    await finalizeAttempt(String(attempt.id), "auto_submitted");
    attempt = void 0;
  }
  if (!attempt) {
    const prevRow = await db.prepare("SELECT COUNT(*) as c FROM assessment_attempts WHERE assessment_id = ? AND student_id = ?").get(req.params.id, req.user.id);
    const prevCount = Number(prevRow?.c || 0);
    if (prevCount > 0 && Number(assessment.allow_multiple_attempts) !== 1) {
      res.status(409).json({ error: "You have already submitted this examination. Multiple attempts are not permitted." });
      return;
    }
    const id = newId("attm");
    const startedIso = new Date(nowMs).toISOString();
    const durationEnd = nowMs + Number(assessment.duration_minutes) * 6e4;
    const windowEnd = new Date(String(assessment.end_time)).getTime();
    const expiresIso = new Date(Math.min(durationEnd, windowEnd)).toISOString();
    await db.prepare(`
      INSERT INTO assessment_attempts (id, assessment_id, student_id, started_at, expires_at, attempt_number, status)
      VALUES (?, ?, ?, ?, ?, ?, 'in_progress')
    `).run(id, req.params.id, req.user.id, startedIso, expiresIso, prevCount + 1);
    attempt = await db.prepare("SELECT * FROM assessment_attempts WHERE id = ?").get(id);
  }
  const questions = await db.prepare(`
    SELECT id, question_text, question_type, marks, options, difficulty
    FROM questions WHERE assessment_id = ?
    ORDER BY created_at ASC
  `).all(req.params.id);
  const savedAnswers = await db.prepare("SELECT question_id, answer FROM student_answers WHERE attempt_id = ?").all(String(attempt.id));
  res.json({
    attempt,
    serverNow: (/* @__PURE__ */ new Date()).toISOString(),
    assessment: {
      id: assessment.id,
      title: assessment.title,
      instructions: assessment.instructions,
      total_marks: assessment.total_marks,
      duration_minutes: assessment.duration_minutes,
      allow_back_navigation: Boolean(assessment.allow_back_navigation),
      show_results_immediately: Boolean(assessment.show_results_immediately),
      allow_review_after_submit: Boolean(assessment.allow_review_after_submit)
    },
    questions: questions.map((q) => ({ ...q, options: q.options ? JSON.parse(String(q.options)) : [] })),
    savedAnswers: Object.fromEntries(savedAnswers.map((a) => [a.question_id, a.answer]))
  });
}));
assessmentsRouter.post("/attempts/:attemptId/save", requireAuth, requireRole("student"), asyncHandler(async (req, res) => {
  const attempt = await db.prepare("SELECT * FROM assessment_attempts WHERE id = ? AND student_id = ?").get(req.params.attemptId, req.user.id);
  if (!attempt || attempt.status !== "in_progress") {
    res.status(409).json({ error: "This attempt is no longer active." });
    return;
  }
  if (Date.now() > new Date(String(attempt.expires_at)).getTime()) {
    const score = await finalizeAttempt(req.params.attemptId, "auto_submitted");
    res.status(409).json({ error: "Time expired. Your saved answers were automatically submitted.", autoSubmitted: true, score });
    return;
  }
  const questionId = String(req.body?.questionId || "");
  const answer = typeof req.body?.answer === "string" ? req.body.answer : JSON.stringify(req.body?.answer ?? "");
  const existing = await db.prepare("SELECT id FROM student_answers WHERE attempt_id = ? AND question_id = ?").get(req.params.attemptId, questionId);
  if (existing) {
    await db.prepare("UPDATE student_answers SET answer = ? WHERE id = ?").run(answer, existing.id);
  } else {
    await db.prepare("INSERT INTO student_answers (id, attempt_id, question_id, answer) VALUES (?, ?, ?, ?)").run(newId("sa"), req.params.attemptId, questionId, answer);
  }
  res.json({ ok: true, savedAt: (/* @__PURE__ */ new Date()).toISOString() });
}));
assessmentsRouter.post("/attempts/:attemptId/submit", requireAuth, requireRole("student"), asyncHandler(async (req, res) => {
  const attempt = await db.prepare("SELECT * FROM assessment_attempts WHERE id = ? AND student_id = ?").get(req.params.attemptId, req.user.id);
  if (!attempt) {
    res.status(404).json({ error: "Attempt not found." });
    return;
  }
  if (attempt.status !== "in_progress") {
    res.json({ ok: true, alreadySubmitted: true, status: attempt.status, score: attempt.score });
    return;
  }
  const expired = Date.now() > new Date(String(attempt.expires_at)).getTime();
  const score = await finalizeAttempt(req.params.attemptId, expired ? "auto_submitted" : "submitted");
  const assessment = await db.prepare("SELECT show_results_immediately, allow_review_after_submit, total_marks FROM assessments WHERE id = ?").get(String(attempt.assessment_id));
  res.json({
    ok: true,
    status: expired ? "auto_submitted" : "submitted",
    score: assessment.show_results_immediately ? score : null,
    totalMarks: assessment.total_marks,
    showResultsImmediately: Boolean(assessment.show_results_immediately)
  });
}));
assessmentsRouter.get("/assessments/:id/attempts", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const assessment = await db.prepare("SELECT school_id FROM assessments WHERE id = ?").get(req.params.id);
  if (!assessment || assessment.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Assessment not found." });
    return;
  }
  const attempts = await db.prepare(`
    SELECT att.*, u.full_name as student_name, u.identifier_code
    FROM assessment_attempts att
    JOIN users u ON u.id = att.student_id
    WHERE att.assessment_id = ?
    ORDER BY att.started_at DESC
  `).all(req.params.id);
  res.json({ attempts });
}));
assessmentsRouter.get("/attempts/:attemptId/details", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const attempt = await db.prepare(`
    SELECT att.*, u.full_name as student_name, u.identifier_code, a.title as assessment_title, a.school_id
    FROM assessment_attempts att
    JOIN users u ON u.id = att.student_id
    JOIN assessments a ON a.id = att.assessment_id
    WHERE att.id = ?
  `).get(req.params.attemptId);
  if (!attempt || attempt.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Attempt not found." });
    return;
  }
  const items = await db.prepare(`
    SELECT q.id as question_id, q.question_text, q.question_type, q.marks as max_marks, q.correct_answer, q.explanation,
           sa.id as answer_id, sa.answer, sa.awarded_marks, sa.feedback, sa.ai_suggested_marks, sa.ai_suggested_feedback
    FROM questions q
    LEFT JOIN student_answers sa ON sa.question_id = q.id AND sa.attempt_id = ?
    WHERE q.assessment_id = ?
  `).all(req.params.attemptId, String(attempt.assessment_id));
  res.json({ attempt, items });
}));
assessmentsRouter.post("/attempts/:attemptId/grade-item", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    questionId: z3.string(),
    awardedMarks: z3.number().min(0),
    feedback: z3.string().max(1500).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid mark payload." });
    return;
  }
  const attempt = await db.prepare(`
    SELECT att.id, a.school_id FROM assessment_attempts att
    JOIN assessments a ON a.id = att.assessment_id
    WHERE att.id = ?
  `).get(req.params.attemptId);
  if (!attempt || attempt.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Attempt not found." });
    return;
  }
  const q = await db.prepare("SELECT marks FROM questions WHERE id = ? AND school_id = ?").get(parsed.data.questionId, req.user.school_id);
  if (!q || parsed.data.awardedMarks > q.marks) {
    res.status(400).json({ error: `Marks must be between 0 and ${q?.marks ?? 0}.` });
    return;
  }
  const existing = await db.prepare("SELECT id FROM student_answers WHERE attempt_id = ? AND question_id = ?").get(req.params.attemptId, parsed.data.questionId);
  if (existing) {
    await db.prepare(`UPDATE student_answers SET awarded_marks = ?, feedback = ?, graded_by = ?, graded_at = datetime('now') WHERE id = ?`).run(parsed.data.awardedMarks, parsed.data.feedback, req.user.id, existing.id);
  } else {
    await db.prepare(`INSERT INTO student_answers (id, attempt_id, question_id, answer, awarded_marks, feedback, graded_by, graded_at) VALUES (?, ?, ?, '', ?, ?, ?, datetime('now'))`).run(newId("sa"), req.params.attemptId, parsed.data.questionId, parsed.data.awardedMarks, parsed.data.feedback, req.user.id);
  }
  const sumRow = await db.prepare("SELECT COALESCE(SUM(awarded_marks), 0) as total FROM student_answers WHERE attempt_id = ?").get(req.params.attemptId);
  await db.prepare(`UPDATE assessment_attempts SET score = ?, status = 'graded' WHERE id = ?`).run(sumRow.total, req.params.attemptId);
  res.json({ ok: true, totalScore: sumRow.total });
}));
assessmentsRouter.get("/assignments", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student") {
    const rows2 = await db.prepare(`
      SELECT a.*, c.title as course_title, c.code as course_code, u.full_name as teacher_name,
             s.id as submission_id, s.status as submission_status, s.marks_awarded, s.feedback, s.submitted_at, s.submission_text, s.attachment_name
      FROM assignments a
      JOIN courses c ON c.id = a.course_id
      JOIN users u ON u.id = a.teacher_id
      LEFT JOIN assignment_submissions s ON s.assignment_id = a.id AND s.student_id = ?
      WHERE a.school_id = ? AND a.status IN ('published','closed')
      ORDER BY a.deadline ASC
    `).all(u.id, u.school_id);
    res.json({ assignments: rows2 });
    return;
  }
  const rows = await db.prepare(`
    SELECT a.*, c.title as course_title, u.full_name as teacher_name,
           (SELECT COUNT(*) FROM assignment_submissions s WHERE s.assignment_id = a.id) as submission_count,
           (SELECT COUNT(*) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted','submitted_late','under_review')) as pending_grading_count
    FROM assignments a
    JOIN courses c ON c.id = a.course_id
    JOIN users u ON u.id = a.teacher_id
    WHERE a.school_id = ?
    ORDER BY a.created_at DESC
  `).all(u.school_id);
  res.json({ assignments: rows });
}));
assessmentsRouter.post("/assignments", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    courseId: z3.string().min(1),
    title: z3.string().trim().min(3).max(160),
    instructions: z3.string().trim().min(4).max(3e3),
    deadline: z3.string().min(10),
    totalMarks: z3.number().min(1).max(500),
    acceptedFormats: z3.string().optional().default("PDF,DOCX,TXT"),
    allowLateSubmission: z3.boolean().optional().default(true),
    allowResubmission: z3.boolean().optional().default(true),
    status: z3.enum(["draft", "published"]).optional().default("published")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required assignment fields." });
    return;
  }
  const d = parsed.data;
  const id = newId("asg");
  await db.prepare(`
    INSERT INTO assignments (id, school_id, course_id, teacher_id, title, instructions, accepted_formats, opening_date, deadline, total_marks, allow_late_submission, allow_resubmission, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?)
  `).run(id, req.user.school_id, d.courseId, req.user.id, d.title, d.instructions, d.acceptedFormats, d.deadline, d.totalMarks, d.allowLateSubmission ? 1 : 0, d.allowResubmission ? 1 : 0, d.status);
  if (d.status === "published") {
    const enrolled = await db.prepare("SELECT student_id FROM course_enrollments WHERE course_id = ?").all(d.courseId);
    for (const e of enrolled) {
      const nid = newId("ntf");
      await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'assignment', 'New Assignment Published', ?, 'assignments')`).run(nid, req.user.school_id, e.student_id, `${d.title} is due ${d.deadline.slice(0, 10)}.`);
      pushUserNotification(e.student_id, { id: nid, title: "New Assignment Published", message: d.title, category: "assignment", link_section: "assignments" });
    }
  }
  res.status(201).json({ ok: true, id });
}));
assessmentsRouter.post("/assignments/:id/submit", requireAuth, requireRole("student"), asyncHandler(async (req, res) => {
  const assignment = await db.prepare("SELECT * FROM assignments WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!assignment) {
    res.status(404).json({ error: "Assignment not found." });
    return;
  }
  const isLate = Date.now() > new Date(String(assignment.deadline)).getTime();
  if (isLate && Number(assignment.allow_late_submission) !== 1) {
    res.status(403).json({ error: "The deadline has passed and late submissions are not permitted." });
    return;
  }
  const existing = await db.prepare("SELECT id FROM assignment_submissions WHERE assignment_id = ? AND student_id = ?").get(req.params.id, req.user.id);
  if (existing && Number(assignment.allow_resubmission) !== 1) {
    res.status(409).json({ error: "You have already submitted and resubmission is disabled." });
    return;
  }
  const schema = z3.object({
    submissionText: z3.string().trim().min(2).max(1e4),
    attachmentName: z3.string().trim().max(200).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter your response or attach your work before submitting." });
    return;
  }
  const status = isLate ? "submitted_late" : "submitted";
  if (existing) {
    await db.prepare(`UPDATE assignment_submissions SET submission_text = ?, attachment_name = ?, submitted_at = datetime('now'), is_late = ?, status = ? WHERE id = ?`).run(
      parsed.data.submissionText,
      parsed.data.attachmentName,
      isLate ? 1 : 0,
      status,
      existing.id
    );
  } else {
    await db.prepare(`
      INSERT INTO assignment_submissions (id, assignment_id, student_id, submission_text, attachment_name, is_late, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(newId("subm"), req.params.id, req.user.id, parsed.data.submissionText, parsed.data.attachmentName, isLate ? 1 : 0, status);
  }
  const nid = newId("ntf");
  await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'submission', 'Assignment Submitted', ?, 'assignments')`).run(
    nid,
    req.user.school_id,
    String(assignment.teacher_id),
    `${req.user.full_name} submitted ${assignment.title}.`
  );
  res.json({ ok: true, status, message: isLate ? "Assignment submitted (marked as late)." : "Assignment submitted successfully." });
}));
assessmentsRouter.get("/assignments/:id/submissions", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const rows = await db.prepare(`
    SELECT s.*, u.full_name as student_name, u.identifier_code, a.total_marks, a.title as assignment_title
    FROM assignment_submissions s
    JOIN assignments a ON a.id = s.assignment_id
    JOIN users u ON u.id = s.student_id
    WHERE s.assignment_id = ? AND a.school_id = ?
    ORDER BY s.submitted_at DESC
  `).all(req.params.id, req.user.school_id);
  res.json({ submissions: rows });
}));
assessmentsRouter.post("/submissions/:id/grade", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const sub = await db.prepare(`
    SELECT s.*, a.school_id, a.total_marks, a.title FROM assignment_submissions s
    JOIN assignments a ON a.id = s.assignment_id
    WHERE s.id = ?
  `).get(req.params.id);
  if (!sub || sub.school_id !== req.user.school_id) {
    res.status(404).json({ error: "Submission not found." });
    return;
  }
  const schema = z3.object({
    marksAwarded: z3.number().min(0),
    feedback: z3.string().trim().max(2e3).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || parsed.data.marksAwarded > Number(sub.total_marks)) {
    res.status(400).json({ error: `Marks must be between 0 and ${sub.total_marks}.` });
    return;
  }
  await db.prepare(`
    UPDATE assignment_submissions
    SET marks_awarded = ?, feedback = ?, status = 'graded', graded_by = ?, graded_at = datetime('now')
    WHERE id = ?
  `).run(parsed.data.marksAwarded, parsed.data.feedback, req.user.id, req.params.id);
  const nid = newId("ntf");
  await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'result', 'Assignment Graded', ?, 'assignments')`).run(
    nid,
    req.user.school_id,
    String(sub.student_id),
    `Your work on "${sub.title}" received ${parsed.data.marksAwarded}/${sub.total_marks}.`
  );
  res.json({ ok: true });
}));
assessmentsRouter.get("/grading-policies", requireAuth, asyncHandler(async (req, res) => {
  const policies = await db.prepare("SELECT * FROM grading_policies WHERE school_id = ? ORDER BY is_active DESC").all(req.user.school_id);
  res.json({
    policies: policies.map((p) => ({
      ...p,
      grading_scale: JSON.parse(String(p.grading_scale || "[]")),
      assessment_weightings: JSON.parse(String(p.assessment_weightings || "{}"))
    }))
  });
}));
assessmentsRouter.post("/grading-policies", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    name: z3.string().trim().min(2).max(120),
    assignment: z3.number().min(0).max(100),
    test: z3.number().min(0).max(100),
    midterm: z3.number().min(0).max(100),
    final_exam: z3.number().min(0).max(100),
    passMark: z3.number().min(0).max(100).default(50)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid grading policy values." });
    return;
  }
  const sum = parsed.data.assignment + parsed.data.test + parsed.data.midterm + parsed.data.final_exam;
  if (Math.abs(sum - 100) > 0.01) {
    res.status(400).json({ error: `Assessment weightings must sum to exactly 100% (currently ${sum}%).` });
    return;
  }
  await db.prepare("UPDATE grading_policies SET is_active = 0 WHERE school_id = ?").run(req.user.school_id);
  const id = newId("gp");
  await db.prepare(`
    INSERT INTO grading_policies (id, school_id, name, grading_scale, assessment_weightings, pass_mark, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(
    id,
    req.user.school_id,
    parsed.data.name,
    JSON.stringify([
      { grade: "A", min: 75, max: 100, remark: "Excellent" },
      { grade: "B", min: 65, max: 74, remark: "Very Good" },
      { grade: "C", min: 55, max: 64, remark: "Credit" },
      { grade: "D", min: 50, max: 54, remark: "Pass" },
      { grade: "F", min: 0, max: 49, remark: "Needs Support" }
    ]),
    JSON.stringify({ assignment: parsed.data.assignment, test: parsed.data.test, midterm: parsed.data.midterm, final_exam: parsed.data.final_exam }),
    parsed.data.passMark
  );
  await recordAudit(req.user, "grading_policy.updated", "grading_policy", id, "", parsed.data.name, "Weightings validated at 100%");
  res.status(201).json({ ok: true, id });
}));
assessmentsRouter.get("/results", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student") {
    const results2 = await db.prepare(`
      SELECT r.*, c.title as subject_name, c.code as subject_code, u.full_name as student_name, u.identifier_code,
             cl.name as class_name
      FROM student_results r
      JOIN courses c ON c.id = r.subject_id
      JOIN users u ON u.id = r.student_id
      LEFT JOIN classes cl ON cl.id = r.class_id
      WHERE r.school_id = ? AND r.student_id = ? AND r.status IN ('published','locked')
      ORDER BY c.title ASC
    `).all(u.school_id, u.id);
    res.json({ results: results2 });
    return;
  }
  if (u.role === "parent") {
    const linked = await db.prepare("SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?").all(u.id, u.school_id);
    const allowedIds = linked.map((l) => l.student_id);
    const reqStudent = req.query.studentId ? String(req.query.studentId) : null;
    const targetId = reqStudent && allowedIds.includes(reqStudent) ? reqStudent : allowedIds[0];
    if (!targetId) {
      res.json({ results: [] });
      return;
    }
    const results2 = await db.prepare(`
      SELECT r.*, c.title as subject_name, c.code as subject_code, u.full_name as student_name, u.identifier_code, cl.name as class_name
      FROM student_results r
      JOIN courses c ON c.id = r.subject_id
      JOIN users u ON u.id = r.student_id
      LEFT JOIN classes cl ON cl.id = r.class_id
      WHERE r.school_id = ? AND r.student_id = ? AND r.status IN ('published','locked')
      ORDER BY c.title ASC
    `).all(u.school_id, targetId);
    res.json({ results: results2 });
    return;
  }
  const results = await db.prepare(`
    SELECT r.*, c.title as subject_name, c.code as subject_code, u.full_name as student_name, u.identifier_code, cl.name as class_name
    FROM student_results r
    JOIN courses c ON c.id = r.subject_id
    JOIN users u ON u.id = r.student_id
    LEFT JOIN classes cl ON cl.id = r.class_id
    WHERE r.school_id = ?
    ORDER BY r.updated_at DESC
  `).all(u.school_id);
  res.json({ results });
}));
assessmentsRouter.post("/results/save", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z3.object({
    id: z3.string().optional(),
    studentId: z3.string().min(1),
    subjectId: z3.string().min(1),
    assignmentScore: z3.number().min(0).max(100),
    testScore: z3.number().min(0).max(100),
    midtermScore: z3.number().min(0).max(100),
    examScore: z3.number().min(0).max(100),
    teacherComment: z3.string().max(1e3).optional().default(""),
    reason: z3.string().max(500).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid result score payload." });
    return;
  }
  const d = parsed.data;
  const total = Math.round((d.assignmentScore + d.testScore + d.midtermScore + d.examScore) * 10) / 10;
  const { grade, remark } = await computeGrade(req.user.school_id, total);
  if (d.id) {
    const existing = await db.prepare("SELECT * FROM student_results WHERE id = ? AND school_id = ?").get(d.id, req.user.school_id);
    if (!existing) {
      res.status(404).json({ error: "Result record not found." });
      return;
    }
    if (existing.status === "locked") {
      res.status(403).json({ error: "Locked results cannot be modified." });
      return;
    }
    if (existing.status === "published") {
      if (req.user.role !== "school_admin") {
        res.status(403).json({ error: "Only an authorized School Administrator can edit published results." });
        return;
      }
      if (!d.reason || d.reason.trim().length < 5) {
        res.status(400).json({ error: "A clear reason (at least 5 characters) is mandatory when modifying published results." });
        return;
      }
      await db.prepare(`
        INSERT INTO result_audit_logs (id, school_id, result_id, changed_by, previous_value, new_value, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId("ral"),
        req.user.school_id,
        d.id,
        req.user.id,
        JSON.stringify({ total_score: existing.total_score, grade: existing.grade }),
        JSON.stringify({ total_score: total, grade }),
        d.reason
      );
    }
    await db.prepare(`
      UPDATE student_results
      SET assignment_score = ?, test_score = ?, midterm_score = ?, exam_score = ?, total_score = ?, grade = ?, remarks = ?, teacher_comment = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(d.assignmentScore, d.testScore, d.midtermScore, d.examScore, total, grade, remark, d.teacherComment, d.id);
    res.json({ ok: true, id: d.id, total, grade, remark });
    return;
  }
  const id = newId("res");
  const student = await db.prepare("SELECT class_id FROM users WHERE id = ? AND school_id = ?").get(d.studentId, req.user.school_id);
  await db.prepare(`
    INSERT INTO student_results (id, school_id, student_id, class_id, subject_id, assignment_score, test_score, midterm_score, exam_score, total_score, grade, remarks, teacher_comment, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'marking_in_progress')
  `).run(id, req.user.school_id, d.studentId, student?.class_id || null, d.subjectId, d.assignmentScore, d.testScore, d.midtermScore, d.examScore, total, grade, remark, d.teacherComment);
  res.status(201).json({ ok: true, id, total, grade, remark });
}));
assessmentsRouter.post("/results/:id/transition", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const result = await db.prepare("SELECT * FROM student_results WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!result) {
    res.status(404).json({ error: "Result record not found." });
    return;
  }
  const target = String(req.body?.status || "");
  const reason = String(req.body?.reason || "").trim();
  const allowedByRole = {
    teacher: ["marking_in_progress", "submitted_for_approval"],
    school_admin: ["returned_for_correction", "approved", "published", "locked"]
  };
  if (!allowedByRole[req.user.role]?.includes(target)) {
    res.status(403).json({ error: "You are not authorized to set that approval status." });
    return;
  }
  if (target === "published") {
    const policy = await db.prepare("SELECT assessment_weightings FROM grading_policies WHERE school_id = ? AND is_active = 1 LIMIT 1").get(req.user.school_id);
    if (policy) {
      const w = JSON.parse(policy.assessment_weightings);
      const sum = Object.values(w).reduce((a, b) => a + Number(b || 0), 0);
      if (Math.abs(sum - 100) > 0.01) {
        res.status(400).json({ error: `Cannot publish: active grading policy weightings sum to ${sum}% instead of 100%.` });
        return;
      }
    }
  }
  const prev = String(result.status);
  await db.prepare(`
    UPDATE student_results
    SET status = ?,
        approved_by = CASE WHEN ? IN ('approved','published') THEN ? ELSE approved_by END,
        published_at = CASE WHEN ? = 'published' THEN datetime('now') ELSE published_at END,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(target, target, req.user.id, target, req.params.id);
  await db.prepare(`
    INSERT INTO result_audit_logs (id, school_id, result_id, changed_by, previous_value, new_value, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId("ral"), req.user.school_id, req.params.id, req.user.id, prev, target, reason || `Transitioned to ${target}`);
  if (target === "published") {
    const nid = newId("ntf");
    await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message, link_section) VALUES (?, ?, ?, 'result', 'Result Published', 'An approved academic result has been published to your portal.', 'results')`).run(nid, req.user.school_id, String(result.student_id));
  }
  res.json({ ok: true, status: target });
}));
assessmentsRouter.get("/results/:id/audit-logs", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const logs = await db.prepare(`
    SELECT l.*, u.full_name as changed_by_name
    FROM result_audit_logs l
    JOIN users u ON u.id = l.changed_by
    WHERE l.result_id = ? AND l.school_id = ?
    ORDER BY l.changed_at DESC
  `).all(req.params.id, req.user.school_id);
  res.json({ logs });
}));
assessmentsRouter.get("/report-cards", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  let studentId = u.id;
  if (u.role === "parent") {
    const linked = await db.prepare("SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?").all(u.id, u.school_id);
    const reqId = req.query.studentId ? String(req.query.studentId) : "";
    studentId = reqId && linked.some((l) => l.student_id === reqId) ? reqId : linked[0]?.student_id || "";
  }
  if (u.role === "student" || u.role === "parent") {
    const cards2 = await db.prepare(`
      SELECT rc.*, u.full_name as student_name, u.identifier_code, cl.name as class_name,
             sc.school_name, sc.address as school_address, sc.report_primary_color
      FROM report_cards rc
      JOIN users u ON u.id = rc.student_id
      LEFT JOIN classes cl ON cl.id = u.class_id
      JOIN schools sc ON sc.id = rc.school_id
      WHERE rc.school_id = ? AND rc.student_id = ? AND rc.status = 'published'
      ORDER BY rc.generated_at DESC
    `).all(u.school_id, studentId);
    res.json({ reportCards: cards2 });
    return;
  }
  const cards = await db.prepare(`
    SELECT rc.*, u.full_name as student_name, u.identifier_code, cl.name as class_name,
           sc.school_name, sc.address as school_address, sc.report_primary_color
    FROM report_cards rc
    JOIN users u ON u.id = rc.student_id
    LEFT JOIN classes cl ON cl.id = u.class_id
    JOIN schools sc ON sc.id = rc.school_id
    WHERE rc.school_id = ?
    ORDER BY rc.generated_at DESC
  `).all(u.school_id);
  res.json({ reportCards: cards });
}));
assessmentsRouter.post("/report-cards/generate", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const studentId = String(req.body?.studentId || "");
  const teacherComment = String(req.body?.teacherComment || "Good academic effort this term.");
  const principalComment = String(req.body?.principalComment || "Satisfactory conduct and steady progress.");
  const results = await db.prepare(`
    SELECT total_score FROM student_results
    WHERE school_id = ? AND student_id = ? AND status IN ('approved','published','locked')
  `).all(req.user.school_id, studentId);
  if (results.length === 0) {
    res.status(400).json({ error: "No approved or published results found for this student." });
    return;
  }
  const avg = Math.round(results.reduce((a, b) => a + Number(b.total_score), 0) / results.length * 10) / 10;
  const { grade } = await computeGrade(req.user.school_id, avg);
  const att = await db.prepare(`
    SELECT COUNT(*) as total, SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) as present,
           SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) as late, SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) as absent
    FROM attendance_records WHERE school_id = ? AND student_id = ?
  `).get(req.user.school_id, studentId);
  const attSummary = `${att.present || 0}/${att.total || 0} Present \xB7 ${att.late || 0} Late \xB7 ${att.absent || 0} Absent`;
  const id = newId("rc");
  await db.prepare(`
    INSERT INTO report_cards (id, school_id, student_id, average_score, overall_grade, attendance_summary, teacher_comment, principal_comment, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published')
  `).run(id, req.user.school_id, studentId, avg, grade, attSummary, teacherComment, principalComment);
  res.status(201).json({ ok: true, id, averageScore: avg, overallGrade: grade });
}));

// server/routes/adminAndAi.ts
import crypto5 from "node:crypto";
import { Router as Router4 } from "express";
import { z as z4 } from "zod";

// server/ai.ts
import { GoogleGenAI } from "@google/genai";
function getClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}
async function checkActiveExamLock(user) {
  if (user.role !== "student") return false;
  if (user.school_id) {
    const school = await db.prepare("SELECT allow_ai_during_exams FROM schools WHERE id = ?").get(user.school_id);
    if (school?.allow_ai_during_exams === 1) return false;
  }
  const active = await db.prepare(`
      SELECT id FROM assessment_attempts
      WHERE student_id = ? AND status = 'in_progress' AND datetime(expires_at) > datetime('now')
      LIMIT 1
    `).get(user.id);
  return Boolean(active);
}
async function getOrCheckQuota(schoolId) {
  if (!schoolId) return { allowed: true, remaining: 99999, limit: 99999, consumed: 0 };
  const row = await db.prepare("SELECT usage_limit, usage_consumed FROM ai_usage_limits WHERE school_id = ?").get(schoolId);
  if (!row) {
    return { allowed: true, remaining: 100, limit: 100, consumed: 0 };
  }
  return {
    allowed: row.usage_consumed < row.usage_limit,
    remaining: Math.max(0, row.usage_limit - row.usage_consumed),
    limit: row.usage_limit,
    consumed: row.usage_consumed
  };
}
async function runCentralAi(opts) {
  const { user, module, requestType, prompt, systemInstruction, jsonSchema } = opts;
  const started = Date.now();
  if (!await isFeatureEnabledForSchool("ai_assistance", user.school_id)) {
    return {
      ok: false,
      statusCode: 403,
      error: "AI assistance is currently disabled for your institution or subscription plan."
    };
  }
  if (await checkActiveExamLock(user)) {
    await db.prepare(`
        INSERT INTO ai_audit_logs (id, school_id, user_id, action, resource_type, resource_id)
        VALUES (?, ?, ?, 'ai.blocked_active_exam', ?, ?)
      `).run(newId("aia"), user.school_id, user.id, module, requestType);
    return {
      ok: false,
      statusCode: 403,
      error: "AI assistance is restricted while you have an active examination in progress. Submit your assessment to re-enable study help."
    };
  }
  const quota = await getOrCheckQuota(user.school_id);
  if (!quota.allowed) {
    return {
      ok: false,
      statusCode: 429,
      error: `Your institution has reached its AI usage allowance (${quota.consumed}/${quota.limit}). Ask your administrator to upgrade the plan.`
    };
  }
  const ai = getClient();
  if (!ai) {
    await db.prepare(`
        INSERT INTO ai_requests (id, school_id, user_id, module, request_type, provider, model, usage_amount, estimated_cost, latency_ms, status)
        VALUES (?, ?, ?, ?, ?, 'gemini', 'gemini-helium', 0, 0, ?, 'unavailable')
      `).run(newId("air"), user.school_id, user.id, module, requestType, Date.now() - started);
    return {
      ok: false,
      statusCode: 503,
      error: "The AI service is temporarily unavailable because GEMINI_API_KEY is not configured. All core EduNexa features remain fully operational."
    };
  }
  try {
    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: prompt,
      system_instruction: systemInstruction,
      store: false,
      ...jsonSchema ? {
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: jsonSchema
        }
      } : {}
    });
    const outputText = (interaction.output_text ?? "").trim();
    const latency = Date.now() - started;
    const reqId = newId("air");
    await db.prepare(`
        INSERT INTO ai_requests (id, school_id, user_id, module, request_type, provider, model, usage_amount, estimated_cost, latency_ms, status)
        VALUES (?, ?, ?, ?, ?, 'gemini', 'gemini-helium', 1, 0.002, ?, 'success')
      `).run(reqId, user.school_id, user.id, module, requestType, latency);
    if (user.school_id) {
      await db.prepare("UPDATE ai_usage_limits SET usage_consumed = usage_consumed + 1 WHERE school_id = ?").run(user.school_id);
    }
    await db.prepare(`
        INSERT INTO ai_audit_logs (id, school_id, user_id, action, resource_type, resource_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(newId("aia"), user.school_id, user.id, `ai.${requestType}`, module, reqId);
    let conversationId = opts.conversationId;
    if (requestType === "assistant_chat") {
      if (!conversationId) {
        conversationId = newId("aic");
        const title = prompt.slice(0, 60) || "Conversation";
        await db.prepare(`
            INSERT INTO ai_conversations (id, school_id, user_id, module, title)
            VALUES (?, ?, ?, ?, ?)
          `).run(conversationId, user.school_id, user.id, module, title);
      } else {
        const own = await db.prepare("SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?").get(conversationId, user.id);
        if (!own) {
          conversationId = newId("aic");
          await db.prepare(`
              INSERT INTO ai_conversations (id, school_id, user_id, module, title)
              VALUES (?, ?, ?, ?, ?)
            `).run(conversationId, user.school_id, user.id, module, prompt.slice(0, 60) || "Conversation");
        } else {
          await db.prepare(`UPDATE ai_conversations SET updated_at = datetime('now') WHERE id = ?`).run(conversationId);
        }
      }
      await db.prepare(`INSERT INTO ai_messages (id, conversation_id, sender_type, message) VALUES (?, ?, 'user', ?)`).run(newId("aim"), conversationId, prompt);
      await db.prepare(`INSERT INTO ai_messages (id, conversation_id, sender_type, message) VALUES (?, ?, 'assistant', ?)`).run(newId("aim"), conversationId, outputText);
    }
    if (jsonSchema) {
      let parsed = null;
      try {
        parsed = JSON.parse(outputText);
      } catch {
        parsed = null;
      }
      if (["generate_questions", "generate_assignment", "report_card_comments"].includes(requestType)) {
        await db.prepare(`
            INSERT INTO ai_generated_content (id, school_id, created_by, content_type, content, approval_status)
            VALUES (?, ?, ?, ?, ?, 'draft')
          `).run(newId("aig"), user.school_id, user.id, requestType, outputText);
      }
      return { ok: true, text: outputText, json: parsed, conversationId };
    }
    return { ok: true, text: outputText, conversationId };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Upstream AI error";
    await db.prepare(`
        INSERT INTO ai_requests (id, school_id, user_id, module, request_type, provider, model, usage_amount, estimated_cost, latency_ms, status)
        VALUES (?, ?, ?, ?, ?, 'gemini', 'gemini-helium', 0, 0, ?, 'failed')
      `).run(newId("air"), user.school_id, user.id, module, requestType, Date.now() - started);
    return {
      ok: false,
      statusCode: 502,
      error: `AI request could not be completed (${message}). Core platform features remain available.`
    };
  }
}
async function buildAuthorizedContext(user, module) {
  const parts = [
    `User Role: ${user.role}`,
    `User Name: ${user.full_name}`,
    `School: ${user.school_name || "EduNexa Platform"}`,
    `Active Module: ${module}`
  ];
  if (user.role === "student" && user.school_id) {
    const results = await db.prepare(`
        SELECT c.title, r.total_score, r.grade, r.status
        FROM student_results r
        JOIN courses c ON c.id = r.subject_id
        WHERE r.student_id = ? AND r.school_id = ? AND r.status IN ('published','locked')
      `).all(user.id, user.school_id);
    if (results.length > 0) {
      parts.push(`Published student scores: ${results.map((r) => `${r.title}: ${r.total_score}% (${r.grade})`).join("; ")}`);
    }
    const assignments = await db.prepare(`
        SELECT a.title, a.deadline FROM assignments a
        JOIN course_enrollments e ON e.course_id = a.course_id
        WHERE e.student_id = ? AND a.school_id = ? AND a.status = 'published'
      `).all(user.id, user.school_id);
    if (assignments.length > 0) {
      parts.push(`Active assignments: ${assignments.map((a) => `${a.title} (due ${a.deadline.slice(0, 10)})`).join("; ")}`);
    }
    parts.push("STRICT RULE: Never provide answers to active exams, restricted tests, or expose answer keys.");
  }
  if (user.role === "parent" && user.school_id) {
    const kids = await db.prepare(`
        SELECT u.id, u.full_name FROM parent_student_links l
        JOIN users u ON u.id = l.student_id
        WHERE l.parent_id = ? AND l.school_id = ?
      `).all(user.id, user.school_id);
    for (const k of kids) {
      const res = await db.prepare(`
          SELECT c.title, r.total_score, r.grade FROM student_results r
          JOIN courses c ON c.id = r.subject_id
          WHERE r.student_id = ? AND r.school_id = ? AND r.status IN ('published','locked')
        `).all(k.id, user.school_id);
      const fees = await db.prepare(`
          SELECT COALESCE(SUM(amount_due - amount_paid), 0) as balance FROM student_fees
          WHERE student_id = ? AND school_id = ?
        `).get(k.id, user.school_id);
      parts.push(
        `Linked child ${k.full_name}: results [${res.map((r) => `${r.title} ${r.total_score}% ${r.grade}`).join(", ")}], outstanding fee balance NGN ${fees?.balance ?? 0}.`
      );
    }
    parts.push("STRICT RULE: Only discuss the linked child records above.");
  }
  if (user.role === "teacher" && user.school_id) {
    const courses = await db.prepare("SELECT title, code FROM courses WHERE teacher_id = ? AND school_id = ?").all(user.id, user.school_id);
    parts.push(`Assigned courses: ${courses.map((c) => `${c.title} (${c.code})`).join(", ")}`);
    parts.push("All generated exams, assignments, and grades must remain drafts for teacher review and approval.");
  }
  if (user.role === "school_admin" && user.school_id) {
    const stats = await db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'student') as students,
          (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'teacher') as teachers,
          (SELECT COALESCE(AVG(total_score), 0) FROM student_results WHERE school_id = ? AND status IN ('published','locked')) as avg_score,
          (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM student_fees WHERE school_id = ?) as fee_balance
      `).get(user.school_id, user.school_id, user.school_id, user.school_id);
    parts.push(
      `Authorized school metrics: ${stats.students} students, ${stats.teachers} teachers, average published score ${Number(stats.avg_score || 0).toFixed(1)}%, outstanding fees NGN ${stats.fee_balance}.`
    );
    parts.push("Always present suggestions as drafts for administrator approval.");
  }
  if (user.role === "global_admin") {
    const stats = await db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM schools) as total_schools,
          (SELECT COUNT(*) FROM schools WHERE status = 'active') as active_schools,
          (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE payment_status = 'successful') as total_revenue,
          (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','in_progress')) as open_tickets
      `).get();
    parts.push(
      `Actual platform metrics (verified DB): ${stats.total_schools} total schools (${stats.active_schools} active), verified revenue NGN ${stats.total_revenue}, ${stats.open_tickets} open support tickets.`
    );
    parts.push("Clearly distinguish actual verified figures from forecasts or projections.");
  }
  return parts.join("\n");
}

// server/routes/adminAndAi.ts
var adminAndAiRouter = Router4();
adminAndAiRouter.get("/parent/children", requireAuth, requireRole("parent"), asyncHandler(async (req, res) => {
  const children = await db.prepare(`
    SELECT u.id, u.full_name, u.identifier_code, u.email, cl.name as class_name, l.relationship,
           (SELECT COALESCE(AVG(total_score), 0) FROM student_results r WHERE r.student_id = u.id AND r.status IN ('published','locked')) as average_score,
           (SELECT ROUND(100.0 * SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) / MAX(COUNT(*), 1), 0) FROM attendance_records a WHERE a.student_id = u.id) as attendance_rate,
           (SELECT COALESCE(SUM(amount_due - amount_paid), 0) FROM student_fees f WHERE f.student_id = u.id) as outstanding_fees
    FROM parent_student_links l
    JOIN users u ON u.id = l.student_id
    LEFT JOIN classes cl ON cl.id = u.class_id
    WHERE l.parent_id = ? AND l.school_id = ?
  `).all(req.user.id, req.user.school_id);
  res.json({ children });
}));
adminAndAiRouter.get("/fees", requireAuth, asyncHandler(async (req, res) => {
  const u = req.user;
  if (u.role === "student") {
    const invoices2 = await db.prepare(`
      SELECT f.*, fc.name as category_name
      FROM student_fees f JOIN fee_categories fc ON fc.id = f.category_id
      WHERE f.school_id = ? AND f.student_id = ?
      ORDER BY f.created_at DESC
    `).all(u.school_id, u.id);
    const payments2 = await db.prepare(`
      SELECT p.* FROM payments p JOIN student_fees f ON f.id = p.student_fee_id
      WHERE p.school_id = ? AND f.student_id = ?
      ORDER BY p.created_at DESC
    `).all(u.school_id, u.id);
    res.json({ invoices: invoices2, payments: payments2 });
    return;
  }
  if (u.role === "parent") {
    const linked = await db.prepare("SELECT student_id FROM parent_student_links WHERE parent_id = ? AND school_id = ?").all(u.id, u.school_id);
    const ids = linked.map((l) => l.student_id);
    if (ids.length === 0) {
      res.json({ invoices: [], payments: [] });
      return;
    }
    const placeholders = ids.map(() => "?").join(",");
    const invoices2 = await db.prepare(`
      SELECT f.*, fc.name as category_name, u.full_name as student_name
      FROM student_fees f
      JOIN fee_categories fc ON fc.id = f.category_id
      JOIN users u ON u.id = f.student_id
      WHERE f.school_id = ? AND f.student_id IN (${placeholders})
    `).all(u.school_id, ...ids);
    const payments2 = await db.prepare(`
      SELECT p.*, f.invoice_number FROM payments p
      JOIN student_fees f ON f.id = p.student_fee_id
      WHERE p.school_id = ? AND f.student_id IN (${placeholders})
      ORDER BY p.created_at DESC
    `).all(u.school_id, ...ids);
    res.json({ invoices: invoices2, payments: payments2 });
    return;
  }
  const categories = await db.prepare("SELECT * FROM fee_categories WHERE school_id = ?").all(u.school_id);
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
adminAndAiRouter.post("/fees/categories", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    name: z4.string().trim().min(2).max(120),
    amount: z4.number().min(1),
    dueDate: z4.string().optional().default("2026-12-30")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Category name and amount are required." });
    return;
  }
  const id = newId("fc");
  await db.prepare("INSERT INTO fee_categories (id, school_id, name, amount, due_date) VALUES (?, ?, ?, ?, ?)").run(
    id,
    req.user.school_id,
    parsed.data.name,
    parsed.data.amount,
    parsed.data.dueDate
  );
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.post("/fees/invoices", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    studentId: z4.string().min(1),
    categoryId: z4.string().min(1)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Student and fee category are required." });
    return;
  }
  const cat = await db.prepare("SELECT * FROM fee_categories WHERE id = ? AND school_id = ?").get(parsed.data.categoryId, req.user.school_id);
  if (!cat) {
    res.status(404).json({ error: "Fee category not found." });
    return;
  }
  const targetStudent = await db.prepare(`SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'student'`).get(parsed.data.studentId, req.user.school_id);
  if (!targetStudent) {
    res.status(404).json({ error: "Student not found in your institution." });
    return;
  }
  const id = newId("sf");
  const invNum = `INV-${Date.now().toString().slice(-6)}-${crypto5.randomInt(10, 99)}`;
  await db.prepare(`
    INSERT INTO student_fees (id, school_id, student_id, category_id, invoice_number, amount_due, amount_paid, due_date, status)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'unpaid')
  `).run(id, req.user.school_id, parsed.data.studentId, parsed.data.categoryId, invNum, cat.amount, cat.due_date);
  res.status(201).json({ ok: true, id, invoiceNumber: invNum });
}));
async function canAccessStudentFee(user, invoice) {
  if (invoice.school_id !== user.school_id) return false;
  if (user.role === "school_admin") return true;
  if (user.role === "student") return String(invoice.student_id) === user.id;
  if (user.role === "parent") {
    const link = await db.prepare(`SELECT id FROM parent_student_links WHERE parent_id = ? AND student_id = ? AND school_id = ?`).get(user.id, String(invoice.student_id), user.school_id);
    return Boolean(link);
  }
  return false;
}
adminAndAiRouter.post("/fees/invoices/:id/manual-payment", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const inv = await db.prepare("SELECT * FROM student_fees WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!inv) {
    res.status(404).json({ error: "Invoice not found." });
    return;
  }
  const schema = z4.object({
    amount: z4.number().positive(),
    paymentMethod: z4.enum(["bank_transfer", "cash", "pos"]).default("bank_transfer"),
    evidenceNote: z4.string().trim().min(4).max(300)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid amount and supporting evidence note." });
    return;
  }
  const ref = `ENX-MAN-${Date.now().toString().slice(-8)}-${crypto5.randomInt(10, 99)}`;
  const newPaid = Math.min(Number(inv.amount_due), Number(inv.amount_paid) + parsed.data.amount);
  const newStatus = newPaid >= Number(inv.amount_due) ? "paid" : "partial";
  const payId = newId("pay");
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, evidence_note, verified_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', ?, 'school_fee', 'successful', ?, datetime('now'), datetime('now'))
  `).run(payId, req.user.school_id, req.params.id, ref, parsed.data.amount, parsed.data.paymentMethod, parsed.data.evidenceNote);
  await db.prepare("UPDATE student_fees SET amount_paid = ?, status = ? WHERE id = ?").run(newPaid, newStatus, req.params.id);
  await recordAudit(req.user, "payment.manual_recorded", "student_fee", req.params.id, String(inv.amount_paid), String(newPaid), parsed.data.evidenceNote);
  res.json({ ok: true, id: payId, reference: ref, status: newStatus });
}));
adminAndAiRouter.post("/fees/invoices/:id/initiate", requireAuth, requireRole("student", "parent"), asyncHandler(async (req, res) => {
  const inv = await db.prepare("SELECT * FROM student_fees WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!inv || !await canAccessStudentFee(req.user, inv)) {
    res.status(404).json({ error: "Invoice not found." });
    return;
  }
  const remaining = Math.max(0, Number(inv.amount_due) - Number(inv.amount_paid));
  if (remaining <= 0) {
    res.status(400).json({ error: "Invoice is already paid." });
    return;
  }
  const idempotencyKey = typeof req.body?.idempotencyKey === "string" ? req.body.idempotencyKey.trim().slice(0, 80) : "";
  if (idempotencyKey) {
    const byKey = await db.prepare(`
      SELECT id, transaction_reference, amount, payment_status, created_at FROM payments
      WHERE school_id = ? AND student_fee_id = ? AND idempotency_key = ? LIMIT 1
    `).get(req.user.school_id, req.params.id, idempotencyKey);
    if (byKey) {
      res.json({
        ok: true,
        duplicatePrevented: true,
        paymentId: String(byKey.id),
        transactionReference: String(byKey.transaction_reference),
        amount: Number(byKey.amount),
        status: String(byKey.payment_status),
        message: "Existing payment attempt returned to prevent a duplicate charge."
      });
      return;
    }
  }
  const recentPending = await db.prepare(`
    SELECT id, transaction_reference, amount, payment_status, created_at FROM payments
    WHERE school_id = ? AND student_fee_id = ? AND payment_method = 'card' AND payment_status = 'pending'
      AND amount = ? AND datetime(created_at) >= datetime('now', '-30 minutes')
    ORDER BY created_at DESC LIMIT 1
  `).get(req.user.school_id, req.params.id, remaining);
  if (recentPending) {
    res.json({
      ok: true,
      duplicatePrevented: true,
      paymentId: String(recentPending.id),
      transactionReference: String(recentPending.transaction_reference),
      amount: Number(recentPending.amount),
      status: "pending",
      message: "An active pending card payment already exists for this invoice. Reusing reference to prevent a duplicate charge."
    });
    return;
  }
  const payId = newId("pay");
  const ref = `ENX-PAY-${Date.now().toString().slice(-6)}-${crypto5.randomInt(100, 999)}`;
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, idempotency_key, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', 'card', 'school_fee', 'pending', ?, datetime('now'))
  `).run(payId, req.user.school_id, req.params.id, ref, remaining, idempotencyKey || null);
  await recordAudit(req.user, "payment.card_initiated", "student_fee", req.params.id, "", ref, `Amount: NGN ${remaining}`);
  res.status(201).json({
    ok: true,
    duplicatePrevented: false,
    paymentId: payId,
    transactionReference: ref,
    amount: remaining,
    status: "pending",
    message: "Payment reference generated. Settlement activates automatically once verified by the payment provider webhook."
  });
}));
adminAndAiRouter.post("/fees/invoices/:id/bank-transfer", requireAuth, requireRole("student", "parent"), asyncHandler(async (req, res) => {
  const inv = await db.prepare("SELECT * FROM student_fees WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!inv || !await canAccessStudentFee(req.user, inv)) {
    res.status(404).json({ error: "Invoice not found." });
    return;
  }
  const remaining = Math.max(0, Number(inv.amount_due) - Number(inv.amount_paid));
  if (remaining <= 0) {
    res.status(400).json({ error: "Invoice is already paid." });
    return;
  }
  const schema = z4.object({
    amount: z4.number().positive().max(remaining),
    senderBank: z4.string().trim().min(2).max(80),
    senderReference: z4.string().trim().min(4).max(120),
    note: z4.string().trim().max(240).optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Enter a valid transfer amount (up to \u20A6${remaining.toLocaleString("en-NG")}), bank name, and transaction reference.` });
    return;
  }
  const payId = newId("pay");
  const ref = `ENX-TRF-${Date.now().toString().slice(-6)}-${crypto5.randomInt(100, 999)}`;
  const evidence = `Bank: ${parsed.data.senderBank} | Ref: ${parsed.data.senderReference}${parsed.data.note ? ` | ${parsed.data.note}` : ""}`;
  await db.prepare(`
    INSERT INTO payments (id, school_id, student_fee_id, transaction_reference, amount, currency, payment_method, payment_type, payment_status, evidence_note, provider_reference, updated_at)
    VALUES (?, ?, ?, ?, ?, 'NGN', 'bank_transfer', 'school_fee', 'pending', ?, ?, datetime('now'))
  `).run(payId, req.user.school_id, req.params.id, ref, parsed.data.amount, evidence, parsed.data.senderReference);
  await recordAudit(req.user, "payment.bank_transfer_submitted", "student_fee", req.params.id, "", ref, evidence);
  res.status(201).json({
    ok: true,
    paymentId: payId,
    transactionReference: ref,
    status: "pending",
    message: "Bank transfer proof recorded. Your school bursar will verify and issue a receipt once funds settle."
  });
}));
adminAndAiRouter.post("/fees/payments/:id/reconcile", requireAuth, asyncHandler(async (req, res) => {
  const pay = await db.prepare("SELECT * FROM payments WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!pay) {
    res.status(404).json({ error: "Payment not found." });
    return;
  }
  if (pay.student_fee_id) {
    const inv = await db.prepare("SELECT * FROM student_fees WHERE id = ?").get(String(pay.student_fee_id));
    if (!inv || !await canAccessStudentFee(req.user, inv)) {
      res.status(403).json({ error: "You do not have permission to access this payment." });
      return;
    }
  } else if (req.user.role !== "school_admin") {
    res.status(403).json({ error: "You do not have permission to access this payment." });
    return;
  }
  const webhookEvent = await db.prepare(`
    SELECT status, attempt_count, processed_at, last_error FROM webhook_events
    WHERE transaction_reference = ? ORDER BY created_at DESC LIMIT 1
  `).get(String(pay.transaction_reference));
  res.json({
    ok: true,
    paymentId: String(pay.id),
    transactionReference: String(pay.transaction_reference),
    status: String(pay.payment_status),
    verifiedAt: pay.verified_at ? String(pay.verified_at) : null,
    webhook: webhookEvent || null,
    message: pay.payment_status === "successful" ? "Payment is settled and verified." : pay.payment_status === "pending" ? "Still awaiting settlement confirmation from your payment provider or school bursar." : `Payment status is ${String(pay.payment_status)}.`
  });
}));
adminAndAiRouter.post("/fees/payments/:id/cancel", requireAuth, asyncHandler(async (req, res) => {
  const pay = await db.prepare("SELECT * FROM payments WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!pay) {
    res.status(404).json({ error: "Payment not found." });
    return;
  }
  if (pay.student_fee_id) {
    const inv = await db.prepare("SELECT * FROM student_fees WHERE id = ?").get(String(pay.student_fee_id));
    if (!inv || !await canAccessStudentFee(req.user, inv)) {
      res.status(403).json({ error: "You do not have permission to modify this payment." });
      return;
    }
  } else if (req.user.role !== "school_admin") {
    res.status(403).json({ error: "You do not have permission to modify this payment." });
    return;
  }
  if (pay.payment_status !== "pending") {
    res.status(400).json({ error: "Only pending payment references can be cancelled." });
    return;
  }
  await db.prepare(`UPDATE payments SET payment_status = 'cancelled', updated_at = datetime('now') WHERE id = ?`).run(String(pay.id));
  await recordAudit(req.user, "payment.cancelled", "payment", String(pay.id), "pending", "cancelled", "Cancelled by user");
  res.json({ ok: true, message: "Pending payment reference cancelled. You can safely initiate a new checkout." });
}));
adminAndAiRouter.get("/fees/payments/:id/receipt", requireAuth, asyncHandler(async (req, res) => {
  const pay = await db.prepare(`
    SELECT p.*, s.school_name, s.email as school_email, s.phone as school_phone, s.address as school_address
    FROM payments p JOIN schools s ON s.id = p.school_id
    WHERE p.id = ? AND p.school_id = ?
  `).get(req.params.id, req.user.school_id);
  if (!pay) {
    res.status(404).json({ error: "Receipt not found." });
    return;
  }
  let feeDetails = null;
  if (pay.student_fee_id) {
    const inv = await db.prepare(`
      SELECT f.*, fc.name as category_name, u.full_name as student_name, u.identifier_code
      FROM student_fees f
      JOIN fee_categories fc ON fc.id = f.category_id
      JOIN users u ON u.id = f.student_id
      WHERE f.id = ?
    `).get(String(pay.student_fee_id));
    if (!inv || !await canAccessStudentFee(req.user, inv)) {
      res.status(403).json({ error: "You do not have permission to view this receipt." });
      return;
    }
    feeDetails = inv;
  } else if (req.user.role !== "school_admin") {
    res.status(403).json({ error: "You do not have permission to view this receipt." });
    return;
  }
  res.json({
    receipt: {
      receiptNumber: `RCP-${String(pay.transaction_reference)}`,
      transactionReference: String(pay.transaction_reference),
      status: String(pay.payment_status),
      amount: Number(pay.amount),
      currency: String(pay.currency || "NGN"),
      paymentMethod: String(pay.payment_method),
      evidenceNote: String(pay.evidence_note || ""),
      verifiedAt: pay.verified_at ? String(pay.verified_at) : null,
      createdAt: String(pay.created_at),
      school: {
        name: String(pay.school_name),
        email: String(pay.school_email),
        phone: String(pay.school_phone),
        address: String(pay.school_address)
      },
      invoice: feeDetails ? {
        invoiceNumber: String(feeDetails.invoice_number),
        category: String(feeDetails.category_name),
        studentName: String(feeDetails.student_name),
        studentCode: String(feeDetails.identifier_code || ""),
        amountDue: Number(feeDetails.amount_due),
        amountPaid: Number(feeDetails.amount_paid),
        balance: Math.max(0, Number(feeDetails.amount_due) - Number(feeDetails.amount_paid))
      } : null
    }
  });
}));
async function settlePaymentRecord(pay, eventStatus) {
  if (eventStatus === "successful" || eventStatus === "charge.success") {
    if (pay.payment_status === "successful") return;
    await db.prepare(`UPDATE payments SET payment_status = 'successful', verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(String(pay.id));
    if (pay.student_fee_id) {
      const inv = await db.prepare("SELECT amount_due, amount_paid FROM student_fees WHERE id = ?").get(String(pay.student_fee_id));
      if (inv) {
        const paid = Math.min(inv.amount_due, inv.amount_paid + Number(pay.amount));
        await db.prepare("UPDATE student_fees SET amount_paid = ?, status = ? WHERE id = ?").run(paid, paid >= inv.amount_due ? "paid" : "partial", String(pay.student_fee_id));
      }
    }
    if (pay.subscription_id) {
      await db.prepare(`UPDATE subscriptions SET payment_status = 'paid', subscription_status = 'active' WHERE id = ?`).run(String(pay.subscription_id));
      await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(String(pay.school_id));
    }
    await recordAudit(null, "payment.webhook_settled", "payment", String(pay.id), String(pay.payment_status), "successful", `Ref ${String(pay.transaction_reference)}`, String(pay.school_id));
  } else if (["failed", "cancelled", "refunded"].includes(eventStatus)) {
    await db.prepare(`UPDATE payments SET payment_status = ?, updated_at = datetime('now') WHERE id = ?`).run(eventStatus, String(pay.id));
    await recordAudit(null, `payment.webhook_${eventStatus}`, "payment", String(pay.id), String(pay.payment_status), eventStatus, `Ref ${String(pay.transaction_reference)}`, String(pay.school_id));
  }
}
adminAndAiRouter.post("/webhooks/payments", asyncHandler(async (req, res) => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET || "";
  if (!secret) {
    res.status(503).json({ error: "Payment webhook secret is not configured." });
    return;
  }
  const edunexaSig = String(req.headers["x-edunexa-signature"] || "");
  const paystackSig = String(req.headers["x-paystack-signature"] || "");
  const payloadStr = JSON.stringify(req.body || {});
  const expectedSha256 = crypto5.createHmac("sha256", secret).update(payloadStr).digest("hex");
  const expectedSha512 = crypto5.createHmac("sha512", secret).update(payloadStr).digest("hex");
  const valid256 = edunexaSig.length === expectedSha256.length && crypto5.timingSafeEqual(Buffer.from(edunexaSig), Buffer.from(expectedSha256));
  const valid512 = paystackSig.length === expectedSha512.length && crypto5.timingSafeEqual(Buffer.from(paystackSig), Buffer.from(expectedSha512));
  if (!valid256 && !valid512) {
    res.status(401).json({ error: "Invalid webhook signature." });
    return;
  }
  const ref = String(req.body?.reference || req.body?.data?.reference || "").trim();
  const eventStatus = String(req.body?.status || req.body?.event || req.body?.data?.status || "").toLowerCase().trim();
  const eventId = String(req.body?.eventId || req.body?.id || `${ref}:${eventStatus}`).slice(0, 120);
  if (!ref) {
    res.status(400).json({ error: "Missing transaction reference." });
    return;
  }
  const existingEvt = await db.prepare("SELECT id, status, attempt_count FROM webhook_events WHERE provider_event_id = ?").get(eventId);
  if (existingEvt && existingEvt.status === "processed") {
    await db.prepare("UPDATE webhook_events SET attempt_count = attempt_count + 1 WHERE id = ?").run(existingEvt.id);
    res.json({ ok: true, idempotent: true });
    return;
  }
  const evtDbId = existingEvt ? existingEvt.id : newId("whk");
  if (existingEvt) {
    await db.prepare("UPDATE webhook_events SET attempt_count = attempt_count + 1, payload_json = ? WHERE id = ?").run(payloadStr.slice(0, 4e3), evtDbId);
  } else {
    await db.prepare(`
      INSERT INTO webhook_events (id, provider_event_id, transaction_reference, event_type, status, attempt_count, payload_json)
      VALUES (?, ?, ?, ?, 'received', 1, ?)
    `).run(evtDbId, eventId, ref, eventStatus || "payment.update", payloadStr.slice(0, 4e3));
  }
  const pay = await db.prepare("SELECT * FROM payments WHERE transaction_reference = ?").get(ref);
  if (!pay) {
    await db.prepare(`UPDATE webhook_events SET status = 'failed', last_error = 'Transaction not found' WHERE id = ?`).run(evtDbId);
    res.status(404).json({ error: "Transaction not found." });
    return;
  }
  await settlePaymentRecord(pay, eventStatus);
  await db.prepare(`UPDATE webhook_events SET status = 'processed', last_error = '', processed_at = datetime('now') WHERE id = ?`).run(evtDbId);
  res.json({ ok: true, verified: true, eventId });
}));
adminAndAiRouter.get("/school-admin/overview", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const sid = req.user.school_id;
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
  const school = await db.prepare("SELECT * FROM schools WHERE id = ?").get(sid);
  res.json({ stats, subscription, school });
}));
adminAndAiRouter.get("/school-admin/users", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const role = req.query.role ? String(req.query.role) : null;
  let sql = `
    SELECT u.id, u.full_name, u.email, u.phone, u.role, u.identifier_code, u.department_name, u.class_id, u.designation, u.account_status, u.last_login, u.created_at,
           cl.name as class_name
    FROM users u
    LEFT JOIN classes cl ON cl.id = u.class_id
    WHERE u.school_id = ?
  `;
  const params = [req.user.school_id];
  if (role) {
    sql += " AND u.role = ?";
    params.push(role);
  }
  sql += " ORDER BY u.created_at DESC";
  res.json({ users: await db.prepare(sql).all(...params) });
}));
adminAndAiRouter.post("/school-admin/users", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    fullName: z4.string().trim().min(2).max(120),
    email: z4.string().trim().email(),
    role: z4.enum(["student", "teacher", "parent"]),
    phone: z4.string().trim().max(40).optional().default(""),
    departmentName: z4.string().trim().max(100).optional().default(""),
    classId: z4.string().optional().nullable(),
    designation: z4.string().trim().max(100).optional().default(""),
    tempPassword: z4.string().min(10).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete all required user fields." });
    return;
  }
  const d = parsed.data;
  const generatedTemp = !d.tempPassword;
  const initialPassword = d.tempPassword || `${crypto5.randomBytes(6).toString("base64url")}!A1`;
  const pwCheck = validatePasswordPolicy(initialPassword);
  if (!pwCheck.valid) {
    res.status(400).json({ error: pwCheck.message });
    return;
  }
  if (await db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(d.email)) {
    res.status(409).json({ error: "A user with this email already exists." });
    return;
  }
  const id = newId("usr");
  const code = `${d.role === "student" ? "STD" : d.role === "teacher" ? "STF" : "PAR"}-${crypto5.randomInt(1e3, 9999)}`;
  await db.prepare(`
    INSERT INTO users (id, school_id, full_name, email, password_hash, phone, role, identifier_code, department_name, class_id, designation, account_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, req.user.school_id, d.fullName, d.email.toLowerCase(), hashPassword(initialPassword), d.phone, d.role, code, d.departmentName, d.classId || null, d.designation);
  await recordAudit(req.user, "user.created", "user", id, "", `${d.fullName} (${d.role})`, "Created by School Admin");
  res.status(201).json({
    ok: true,
    id,
    identifierCode: code,
    ...generatedTemp ? { oneTimePassword: initialPassword } : {}
  });
}));
adminAndAiRouter.patch("/school-admin/users/:id/status", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || "");
  if (!["active", "suspended", "inactive"].includes(status)) {
    res.status(400).json({ error: "Invalid status." });
    return;
  }
  const target = await db.prepare("SELECT role, account_status FROM users WHERE id = ? AND school_id = ?").get(req.params.id, req.user.school_id);
  if (!target || target.role === "global_admin") {
    res.status(403).json({ error: "Cannot modify this account." });
    return;
  }
  await db.prepare("UPDATE users SET account_status = ? WHERE id = ? AND school_id = ?").run(status, req.params.id, req.user.school_id);
  await recordAudit(req.user, "user.status_changed", "user", req.params.id, target.account_status, status, "School Admin action");
  res.json({ ok: true });
}));
adminAndAiRouter.post("/school-admin/link-parent", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const { parentId, studentId, relationship } = req.body || {};
  if (!parentId || !studentId) {
    res.status(400).json({ error: "Parent and student are required." });
    return;
  }
  await db.prepare(`INSERT OR IGNORE INTO parent_student_links (id, school_id, parent_id, student_id, relationship) VALUES (?, ?, ?, ?, ?)`).run(
    newId("psl"),
    req.user.school_id,
    String(parentId),
    String(studentId),
    String(relationship || "Parent")
  );
  res.json({ ok: true });
}));
adminAndAiRouter.get("/school-admin/structure", requireAuth, requireRole("school_admin", "teacher"), asyncHandler(async (req, res) => {
  const sid = req.user.school_id;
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
  const sessions = await db.prepare("SELECT * FROM academic_sessions WHERE school_id = ? ORDER BY is_active DESC, start_date DESC").all(sid);
  const terms = await db.prepare("SELECT * FROM terms WHERE school_id = ? ORDER BY start_date ASC").all(sid);
  res.json({ classes, departments, sessions, terms });
}));
adminAndAiRouter.post("/school-admin/classes", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const { name, code, departmentId, classTeacherId } = req.body || {};
  if (!name || !code) {
    res.status(400).json({ error: "Class name and code are required." });
    return;
  }
  const id = newId("cls");
  await db.prepare(`INSERT INTO classes (id, school_id, department_id, name, code, class_teacher_id) VALUES (?, ?, ?, ?, ?, ?)`).run(id, req.user.school_id, departmentId || null, String(name), String(code), classTeacherId || null);
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.post("/school-admin/departments", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const { name, hodUserId } = req.body || {};
  if (!name) {
    res.status(400).json({ error: "Department name is required." });
    return;
  }
  const id = newId("dep");
  await db.prepare(`INSERT INTO departments (id, school_id, name, hod_user_id) VALUES (?, ?, ?, ?)`).run(id, req.user.school_id, String(name), hodUserId || null);
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.post("/school-admin/sessions", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const { name, startDate, endDate, setActive } = req.body || {};
  if (!name || !startDate || !endDate) {
    res.status(400).json({ error: "Session name and dates are required." });
    return;
  }
  if (setActive) {
    await db.prepare("UPDATE academic_sessions SET is_active = 0 WHERE school_id = ?").run(req.user.school_id);
  }
  const id = newId("ses");
  await db.prepare(`INSERT INTO academic_sessions (id, school_id, name, start_date, end_date, is_active) VALUES (?, ?, ?, ?, ?, ?)`).run(id, req.user.school_id, String(name), String(startDate), String(endDate), setActive ? 1 : 0);
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.put("/school-admin/settings", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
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
  `).run(schoolName || null, phone || null, address || null, timezone || null, reportPrimaryColor || null, allowAiDuringExams !== void 0 ? allowAiDuringExams ? 1 : 0 : null, req.user.school_id);
  await recordAudit(req.user, "school.settings_updated", "school", req.user.school_id, "", JSON.stringify({ schoolName, timezone }), "Settings updated");
  res.json({ ok: true, message: "School settings saved." });
}));
adminAndAiRouter.get("/school-admin/staff-permissions", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const perms = await db.prepare(`
    SELECT sp.*, u.full_name, u.email, u.role
    FROM school_staff_permissions sp
    JOIN users u ON u.id = sp.user_id
    WHERE sp.school_id = ?
  `).all(req.user.school_id);
  res.json({ permissions: perms });
}));
adminAndAiRouter.post("/school-admin/staff-permissions", requireAuth, requireRole("school_admin"), asyncHandler(async (req, res) => {
  const { userId, roleLabel, permissions } = req.body || {};
  if (!userId || !roleLabel) {
    res.status(400).json({ error: "Staff member and role label are required." });
    return;
  }
  const safePerms = Array.isArray(permissions) ? permissions.filter((p) => p !== "global_admin") : [];
  const existing = await db.prepare("SELECT id FROM school_staff_permissions WHERE school_id = ? AND user_id = ?").get(req.user.school_id, String(userId));
  if (existing) {
    await db.prepare(`UPDATE school_staff_permissions SET role_label = ?, permissions_json = ?, updated_at = datetime('now') WHERE id = ?`).run(String(roleLabel), JSON.stringify(safePerms), existing.id);
  } else {
    await db.prepare(`INSERT INTO school_staff_permissions (id, school_id, user_id, role_label, permissions_json) VALUES (?, ?, ?, ?, ?)`).run(newId("ssp"), req.user.school_id, String(userId), String(roleLabel), JSON.stringify(safePerms));
  }
  await recordAudit(req.user, "staff_permissions.updated", "user", String(userId), "", String(roleLabel), "RBAC matrix saved");
  res.json({ ok: true });
}));
adminAndAiRouter.get("/tickets", requireAuth, asyncHandler(async (req, res) => {
  if (req.user.role === "global_admin") {
    const tickets2 = await db.prepare(`
      SELECT t.*, s.school_name, u.full_name as submitted_by_name,
             (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) as message_count
      FROM support_tickets t
      LEFT JOIN schools s ON s.id = t.school_id
      JOIN users u ON u.id = t.user_id
      ORDER BY t.updated_at DESC
    `).all();
    res.json({ tickets: tickets2 });
    return;
  }
  const tickets = await db.prepare(`
    SELECT t.*, (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) as message_count
    FROM support_tickets t
    WHERE t.school_id = ? OR t.user_id = ?
    ORDER BY t.updated_at DESC
  `).all(req.user.school_id, req.user.id);
  res.json({ tickets });
}));
adminAndAiRouter.post("/tickets", requireAuth, asyncHandler(async (req, res) => {
  const schema = z4.object({
    subject: z4.string().trim().min(3).max(160),
    description: z4.string().trim().min(10).max(3e3),
    category: z4.string().trim().default("Technical"),
    priority: z4.enum(["low", "medium", "high", "critical"]).default("medium")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please complete the ticket subject and description." });
    return;
  }
  const id = newId("tkt");
  const ref = `ENX-TKT-${crypto5.randomInt(2e3, 9999)}`;
  await db.prepare(`
    INSERT INTO support_tickets (id, ticket_ref, school_id, user_id, subject, description, category, priority, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')
  `).run(id, ref, req.user.school_id, req.user.id, parsed.data.subject, parsed.data.description, parsed.data.category, parsed.data.priority);
  await db.prepare(`INSERT INTO ticket_messages (id, ticket_id, sender_id, message) VALUES (?, ?, ?, ?)`).run(newId("tm"), id, req.user.id, parsed.data.description);
  res.status(201).json({ ok: true, id, ticketRef: ref });
}));
adminAndAiRouter.get("/tickets/:id/messages", requireAuth, asyncHandler(async (req, res) => {
  const ticket = await db.prepare("SELECT school_id, user_id FROM support_tickets WHERE id = ?").get(req.params.id);
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found." });
    return;
  }
  if (req.user.role !== "global_admin" && ticket.school_id !== req.user.school_id && ticket.user_id !== req.user.id) {
    res.status(403).json({ error: "You do not have permission to view this ticket." });
    return;
  }
  const msgs = await db.prepare(`
    SELECT m.*, u.full_name as sender_name, u.role as sender_role
    FROM ticket_messages m JOIN users u ON u.id = m.sender_id
    WHERE m.ticket_id = ? ORDER BY m.created_at ASC
  `).all(req.params.id);
  res.json({ messages: msgs });
}));
adminAndAiRouter.post("/tickets/:id/reply", requireAuth, asyncHandler(async (req, res) => {
  const ticket = await db.prepare("SELECT school_id, user_id FROM support_tickets WHERE id = ?").get(req.params.id);
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found." });
    return;
  }
  if (req.user.role !== "global_admin" && ticket.school_id !== req.user.school_id && ticket.user_id !== req.user.id) {
    res.status(403).json({ error: "You do not have permission to reply to this ticket." });
    return;
  }
  const message = String(req.body?.message || "").trim();
  if (!message) {
    res.status(400).json({ error: "Message cannot be empty." });
    return;
  }
  await db.prepare(`INSERT INTO ticket_messages (id, ticket_id, sender_id, message) VALUES (?, ?, ?, ?)`).run(newId("tm"), req.params.id, req.user.id, message);
  const nextStatus = req.body?.status;
  if (nextStatus && ["open", "in_progress", "awaiting_response", "resolved", "closed"].includes(String(nextStatus))) {
    await db.prepare(`UPDATE support_tickets SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(String(nextStatus), req.params.id);
  } else {
    await db.prepare(`UPDATE support_tickets SET updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
  }
  res.json({ ok: true });
}));
adminAndAiRouter.get("/global-admin/overview", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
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
  const recentAudit = await db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 12").all();
  const revenueSeries = [
    { month: "Jul", revenue: 112e4, subscriptions: 14 },
    { month: "Aug", revenue: 138e4, subscriptions: 17 },
    { month: "Sep", revenue: 164e4, subscriptions: 21 },
    { month: "Oct", revenue: 185e4, subscriptions: 24 },
    { month: "Nov", revenue: 204e4, subscriptions: 27 },
    { month: "Dec", revenue: Number(stats.total_revenue || 2215e3), subscriptions: 31 }
  ];
  res.json({ stats, recentSchools, recentAudit, revenueSeries });
}));
adminAndAiRouter.get("/global-admin/schools", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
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
adminAndAiRouter.patch("/global-admin/schools/:id/status", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || "");
  const reason = String(req.body?.reason || "Global Admin action");
  if (!["active", "trial", "suspended", "pending_verification"].includes(status)) {
    res.status(400).json({ error: "Invalid status." });
    return;
  }
  const prev = await db.prepare("SELECT status FROM schools WHERE id = ?").get(req.params.id);
  if (!prev) {
    res.status(404).json({ error: "School not found." });
    return;
  }
  await db.prepare("UPDATE schools SET status = ? WHERE id = ?").run(status, req.params.id);
  await recordAudit(req.user, `school.${status}`, "school", req.params.id, prev.status, status, reason, req.params.id);
  res.json({ ok: true });
}));
adminAndAiRouter.post("/global-admin/schools/:id/extend-subscription", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const days = Number(req.body?.days || 30);
  const sub = await db.prepare("SELECT * FROM subscriptions WHERE school_id = ? ORDER BY created_at DESC LIMIT 1").get(req.params.id);
  if (!sub) {
    res.status(404).json({ error: "Subscription not found." });
    return;
  }
  const nextExp = new Date(Math.max(Date.now(), new Date(sub.expiry_date).getTime()) + days * 864e5).toISOString().slice(0, 10);
  await db.prepare(`UPDATE subscriptions SET expiry_date = ?, renewal_date = ?, subscription_status = 'active' WHERE id = ?`).run(nextExp, nextExp, sub.id);
  await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(req.params.id);
  await recordAudit(req.user, "subscription.extended", "subscription", sub.id, sub.expiry_date, nextExp, `Extended by ${days} days`, req.params.id);
  res.json({ ok: true, expiryDate: nextExp });
}));
adminAndAiRouter.get("/global-admin/users", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const users = await db.prepare(`
    SELECT u.id, u.full_name, u.email, u.phone, u.role, u.account_status, u.last_login, u.created_at, s.school_name
    FROM users u LEFT JOIN schools s ON s.id = u.school_id
    ORDER BY u.created_at DESC
  `).all();
  res.json({ users });
}));
adminAndAiRouter.patch("/global-admin/users/:id/status", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const status = String(req.body?.status || "");
  if (!["active", "suspended"].includes(status)) {
    res.status(400).json({ error: "Invalid status." });
    return;
  }
  await db.prepare("UPDATE users SET account_status = ? WHERE id = ?").run(status, req.params.id);
  if (status === "suspended") {
    await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(req.params.id);
  }
  await recordAudit(req.user, `user.${status}`, "user", req.params.id, "", status, "Global Admin moderation");
  res.json({ ok: true });
}));
adminAndAiRouter.get("/global-admin/plans", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const plans = await db.prepare(`SELECT * FROM subscription_plans WHERE status = 'active' ORDER BY monthly_price ASC`).all();
  res.json({
    plans: plans.map((p) => {
      let includedFeatures = [];
      try {
        includedFeatures = JSON.parse(String(p.included_features || "[]"));
      } catch {
        includedFeatures = [];
      }
      return {
        ...p,
        term_price: Number(p.term_price || Number(p.monthly_price || 0) * 3),
        billing_model: String(p.billing_model || "per_student"),
        included_features: includedFeatures
      };
    })
  });
}));
adminAndAiRouter.post("/global-admin/plans", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    name: z4.string().trim().min(2).max(80),
    description: z4.string().trim().max(300).optional().default(""),
    monthlyPrice: z4.number().min(0),
    termPrice: z4.number().min(0).optional(),
    annualPrice: z4.number().min(0).optional(),
    billingModel: z4.enum(["per_student", "flat"]).optional().default("per_student"),
    studentLimit: z4.number().int().min(1),
    teacherLimit: z4.number().int().min(1),
    storageLimitMb: z4.number().int().min(100),
    aiQuotaLimit: z4.number().int().min(0).default(100),
    includedFeatures: z4.array(z4.string().trim().min(1)).optional().default([])
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid subscription plan configuration." });
    return;
  }
  const d = parsed.data;
  const termPrice = d.termPrice ?? d.monthlyPrice * 3;
  const annualPrice = d.annualPrice ?? d.monthlyPrice * 12;
  const id = newId("plan");
  await db.prepare(`
    INSERT INTO subscription_plans (
      id, name, description, monthly_price, term_price, annual_price, billing_model,
      student_limit, teacher_limit, storage_limit, ai_quota_limit, included_features, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(id, d.name, d.description, d.monthlyPrice, termPrice, annualPrice, d.billingModel, d.studentLimit, d.teacherLimit, d.storageLimitMb, d.aiQuotaLimit, JSON.stringify(d.includedFeatures));
  await recordAudit(req.user, "plan.created", "subscription_plan", id, "", d.name, "Configured via Global Admin");
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.get("/global-admin/payments", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const payments = await db.prepare(`
    SELECT p.*, s.school_name FROM payments p
    JOIN schools s ON s.id = p.school_id
    ORDER BY p.created_at DESC
  `).all();
  res.json({ payments });
}));
adminAndAiRouter.post("/global-admin/payments/:id/action", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const action = String(req.body?.action || "");
  const pay = await db.prepare("SELECT * FROM payments WHERE id = ?").get(req.params.id);
  if (!pay) {
    res.status(404).json({ error: "Payment not found." });
    return;
  }
  if (action === "verify") {
    await db.prepare(`UPDATE payments SET payment_status = 'successful', verified_at = datetime('now') WHERE id = ?`).run(req.params.id);
    if (pay.subscription_id) {
      await db.prepare(`UPDATE subscriptions SET payment_status = 'paid', subscription_status = 'active' WHERE id = ?`).run(String(pay.subscription_id));
      await db.prepare(`UPDATE schools SET status = 'active' WHERE id = ?`).run(String(pay.school_id));
    }
    await recordAudit(req.user, "payment.verified", "payment", req.params.id, String(pay.payment_status), "successful", "Verified by Global Admin", String(pay.school_id));
  } else if (action === "refund") {
    await db.prepare(`UPDATE payments SET payment_status = 'refunded' WHERE id = ?`).run(req.params.id);
    await recordAudit(req.user, "payment.refunded", "payment", req.params.id, String(pay.payment_status), "refunded", String(req.body?.reason || "Authorized refund"), String(pay.school_id));
  } else {
    res.status(400).json({ error: "Invalid payment action." });
    return;
  }
  res.json({ ok: true });
}));
adminAndAiRouter.get("/global-admin/webhooks", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const events = await db.prepare(`
    SELECT id, provider_event_id, transaction_reference, event_type, status, attempt_count, last_error, processed_at, created_at
    FROM webhook_events ORDER BY created_at DESC LIMIT 100
  `).all();
  res.json({ events });
}));
adminAndAiRouter.post("/global-admin/webhooks/:id/retry", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const evt = await db.prepare("SELECT * FROM webhook_events WHERE id = ?").get(req.params.id);
  if (!evt) {
    res.status(404).json({ error: "Webhook event not found." });
    return;
  }
  const pay = await db.prepare("SELECT * FROM payments WHERE transaction_reference = ?").get(String(evt.transaction_reference));
  if (!pay) {
    await db.prepare(`UPDATE webhook_events SET attempt_count = attempt_count + 1, status = 'failed', last_error = 'Transaction not found' WHERE id = ?`).run(String(evt.id));
    res.status(404).json({ error: "Linked payment transaction not found." });
    return;
  }
  await settlePaymentRecord(pay, String(evt.event_type || "successful"));
  await db.prepare(`UPDATE webhook_events SET attempt_count = attempt_count + 1, status = 'processed', last_error = '', processed_at = datetime('now') WHERE id = ?`).run(String(evt.id));
  await recordAudit(req.user, "webhook.retried", "webhook_event", String(evt.id), String(evt.status), "processed", "Manual Global Admin retry", String(pay.school_id));
  res.json({ ok: true, message: "Webhook event reprocessed successfully." });
}));
adminAndAiRouter.get("/global-admin/promotions", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  res.json({ promotions: await db.prepare("SELECT * FROM promotions ORDER BY created_at DESC").all() });
}));
adminAndAiRouter.post("/global-admin/promotions", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    name: z4.string().trim().min(2),
    code: z4.string().trim().min(3).max(30),
    discountType: z4.enum(["percentage", "fixed"]),
    discountValue: z4.number().positive(),
    startDate: z4.string(),
    expiryDate: z4.string(),
    usageLimit: z4.number().int().min(1).default(100)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Complete all promotion fields." });
    return;
  }
  const id = newId("prm");
  await db.prepare(`
    INSERT INTO promotions (id, name, code, discount_type, discount_value, start_date, expiry_date, usage_limit, status)
    VALUES (?, ?, UPPER(?), ?, ?, ?, ?, ?, 'active')
  `).run(id, parsed.data.name, parsed.data.code, parsed.data.discountType, parsed.data.discountValue, parsed.data.startDate, parsed.data.expiryDate, parsed.data.usageLimit);
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.get("/global-admin/feature-flags", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  res.json({ flags: await db.prepare("SELECT * FROM feature_flags ORDER BY feature_name ASC").all() });
}));
adminAndAiRouter.patch("/global-admin/feature-flags/:id", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  const scope = String(req.body?.scope || "all");
  await db.prepare(`UPDATE feature_flags SET enabled = ?, scope = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).run(enabled, scope, req.user.id, req.params.id);
  await recordAudit(req.user, "feature_flag.updated", "feature_flag", req.params.id, "", enabled ? `enabled (${scope})` : "disabled", "Backend flag toggled");
  res.json({ ok: true });
}));
adminAndAiRouter.get("/global-admin/notifications", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  res.json({ notifications: await db.prepare("SELECT * FROM platform_notifications ORDER BY created_at DESC").all() });
}));
adminAndAiRouter.post("/global-admin/notifications", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const { title, message, notificationType, recipientType, deliveryChannel } = req.body || {};
  if (!title || !message) {
    res.status(400).json({ error: "Title and message are required." });
    return;
  }
  const id = newId("pnf");
  await db.prepare(`
    INSERT INTO platform_notifications (id, title, message, notification_type, recipient_type, delivery_channel, status, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))
  `).run(id, String(title), String(message), String(notificationType || "announcement"), String(recipientType || "all_schools"), String(deliveryChannel || "in_app"));
  const users = await db.prepare("SELECT id, school_id FROM users").all();
  for (const u of users) {
    await db.prepare(`INSERT INTO notifications (id, school_id, user_id, category, title, message) VALUES (?, ?, ?, 'platform', ?, ?)`).run(newId("ntf"), u.school_id, u.id, String(title), String(message));
  }
  res.status(201).json({ ok: true, id });
}));
adminAndAiRouter.get("/global-admin/audit-logs", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  res.json({ logs: await db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200").all() });
}));
adminAndAiRouter.get("/global-admin/admin-roles", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  res.json({ roles: await db.prepare("SELECT * FROM admin_roles ORDER BY role_name ASC").all() });
}));
adminAndAiRouter.get("/global-admin/settings", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const rows = await db.prepare("SELECT key, value FROM platform_settings").all();
  res.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}));
adminAndAiRouter.put("/global-admin/settings", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  const entries = Object.entries(req.body || {});
  const upsert = db.prepare(`INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`);
  for (const [k, v] of entries) {
    if (typeof v === "string" || typeof v === "boolean" || typeof v === "number") {
      await upsert.run(k, String(v));
    }
  }
  await recordAudit(req.user, "platform.settings_updated", "platform_settings", "global", "", "Updated settings", "Global Admin save");
  res.json({ ok: true });
}));
adminAndAiRouter.get("/global-admin/system-health", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
  const activeSessionsRow = await db.prepare(`SELECT COUNT(*) as c FROM sessions WHERE revoked_at IS NULL AND datetime(expires_at) > datetime('now')`).get();
  const enquiriesCountRow = await db.prepare("SELECT COUNT(*) as c FROM contact_enquiries").get();
  const enquiries = await db.prepare("SELECT * FROM contact_enquiries ORDER BY created_at DESC LIMIT 20").all();
  const aiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY");
  res.json({
    services: [
      { name: "Web Application", status: "Operational" },
      { name: "Backend API Server", status: "Operational" },
      { name: isRemoteDb ? "Turso / libSQL Cloud Database" : "Local SQLite (libSQL)", status: "Operational" },
      { name: "Authentication & Sessions", status: "Operational" },
      { name: "Serverless Real-Time Sync (REST)", status: "Operational" },
      { name: "Assessment Engine", status: "Operational" },
      { name: "Centralized AI Engine (Gemini)", status: aiConfigured ? "Operational" : "Unavailable" },
      { name: "Payment Webhook Processor", status: process.env.PAYMENT_WEBHOOK_SECRET ? "Operational" : "Maintenance" }
    ],
    activeSessions: Number(activeSessionsRow?.c || 0),
    enquiriesCount: Number(enquiriesCountRow?.c || 0),
    enquiries
  });
}));
adminAndAiRouter.post("/global-admin/sessions/revoke-all", requireAuth, requireRole("global_admin"), asyncHandler(async (req, res) => {
  await db.prepare(`UPDATE sessions SET revoked_at = datetime('now') WHERE user_id != ? AND revoked_at IS NULL`).run(req.user.id);
  await recordAudit(req.user, "security.sessions_revoked", "sessions", "all", "", "revoked", "Emergency session revocation");
  res.json({ ok: true, message: "All other active sessions have been revoked." });
}));
adminAndAiRouter.post("/ai/chat", requireAuth, rateLimit("ai_chat", 20, 6e4), asyncHandler(async (req, res) => {
  const schema = z4.object({
    message: z4.string().trim().min(1).max(3e3),
    module: z4.string().trim().max(80).default("dashboard"),
    conversationId: z4.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid message." });
    return;
  }
  const ctx = await buildAuthorizedContext(req.user, parsed.data.module);
  const sys = `You are the EduNexa AI Assistant operating inside an integrated multi-tenant educational platform. Be clear, concise, structured, and helpful.
Authorized Context:
${ctx}`;
  const result = await runCentralAi({
    user: req.user,
    module: parsed.data.module,
    requestType: "assistant_chat",
    prompt: parsed.data.message,
    systemInstruction: sys,
    conversationId: parsed.data.conversationId
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ reply: result.text, conversationId: result.conversationId, quota: await getOrCheckQuota(req.user.school_id) });
}));
adminAndAiRouter.get("/ai/conversations", requireAuth, asyncHandler(async (req, res) => {
  const convs = await db.prepare(`
    SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20
  `).all(req.user.id);
  res.json({ conversations: convs });
}));
adminAndAiRouter.get("/ai/conversations/:id/messages", requireAuth, asyncHandler(async (req, res) => {
  const conv = await db.prepare("SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!conv) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const messages = await db.prepare("SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC").all(req.params.id);
  res.json({ messages });
}));
adminAndAiRouter.post("/ai/generate-questions", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    subject: z4.string().min(2),
    topic: z4.string().min(2),
    classLevel: z4.string().default("SS2"),
    count: z4.number().int().min(1).max(10).default(5),
    difficulty: z4.enum(["easy", "medium", "hard"]).default("medium"),
    questionType: z4.enum(["mcq", "true_false", "short_answer", "essay"]).default("mcq")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please provide valid subject and topic." });
    return;
  }
  const d = parsed.data;
  const result = await runCentralAi({
    user: req.user,
    module: "examinations",
    requestType: "generate_questions",
    prompt: `Generate ${d.count} ${d.difficulty} ${d.questionType} questions on "${d.topic}" for ${d.subject} (${d.classLevel}). Provide accurate options, correct answer, explanation, and marks.`,
    systemInstruction: "You are an expert curriculum assessment designer. Return strictly valid JSON matching the schema.",
    jsonSchema: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              question_text: { type: "string" },
              question_type: { type: "string" },
              options: { type: "array", items: { type: "string" } },
              correct_answer: { type: "string" },
              explanation: { type: "string" },
              marks: { type: "number" },
              difficulty: { type: "string" }
            },
            required: ["question_text", "question_type", "correct_answer", "marks"]
          }
        }
      },
      required: ["questions"]
    }
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ draft: true, data: result.json });
}));
adminAndAiRouter.post("/ai/suggest-grade", requireAuth, requireRole("teacher", "school_admin"), asyncHandler(async (req, res) => {
  const schema = z4.object({
    questionOrTitle: z4.string().min(3),
    studentResponse: z4.string().min(2),
    maxMarks: z4.number().positive(),
    rubricHint: z4.string().optional().default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide the student response and maximum marks." });
    return;
  }
  const d = parsed.data;
  const result = await runCentralAi({
    user: req.user,
    module: "grading",
    requestType: "suggest_grade",
    prompt: `Question/Assignment: ${d.questionOrTitle}
Max marks: ${d.maxMarks}
Rubric: ${d.rubricHint}
Student response: ${d.studentResponse}`,
    systemInstruction: "Suggest a fair partial mark and constructive feedback highlighting what was covered and what was omitted. Human teacher will approve.",
    jsonSchema: {
      type: "object",
      properties: {
        suggested_marks: { type: "number" },
        feedback: { type: "string" },
        missing_points: { type: "array", items: { type: "string" } }
      },
      required: ["suggested_marks", "feedback"]
    }
  });
  if (!result.ok) {
    res.status(result.statusCode || 500).json({ error: result.error });
    return;
  }
  res.json({ humanInTheLoop: true, suggestion: result.json });
}));
adminAndAiRouter.get("/ai/admin-overview", requireAuth, requireRole("global_admin"), asyncHandler(async (_req, res) => {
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
  const recentLogs = await db.prepare("SELECT * FROM ai_audit_logs ORDER BY created_at DESC LIMIT 30").all();
  res.json({ totals, byRole, quotas, recentLogs });
}));

// server/app.ts
function createApp() {
  const app2 = express();
  app2.set("trust proxy", true);
  app2.use(express.json({ limit: "5mb" }));
  app2.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app2.get("/api/health", (_req, res) => {
    getDbStatus().then((dbStatus) => {
      res.status(dbStatus.connected ? 200 : 503).json({
        ok: dbStatus.connected,
        service: "edunexa-api",
        database: dbStatus
      });
    }).catch((err) => {
      res.status(503).json({
        ok: false,
        service: "edunexa-api",
        database: {
          connected: false,
          error: err instanceof Error ? err.message : "Database health check failed."
        }
      });
    });
  });
  app2.use("/api", (_req, _res, next) => {
    ensureDbReady().then(() => next()).catch(next);
  });
  app2.use("/api", publicAndAuthRouter);
  app2.use("/api", academicsRouter);
  app2.use("/api", assessmentsRouter);
  app2.use("/api", adminAndAiRouter);
  app2.use("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  app2.use((err, _req, res, _next) => {
    console.error("EduNexa API error:", err);
    if (res.headersSent) return;
    const e = err;
    const msg = String(e?.message || "");
    if (e?.code === "DB_CONFIG_ERROR") {
      res.status(503).json({ error: msg });
      return;
    }
    if (/401|UNAUTHORIZED|invalid.*token|auth/i.test(msg) && /libsql|turso|hrana|SERVER_ERROR/i.test(msg)) {
      res.status(503).json({
        error: "Database authentication failed. Verify TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Environment Variables and redeploy."
      });
      return;
    }
    if (/EROFS|read-only file system/i.test(msg)) {
      res.status(503).json({
        error: "Database storage is read-only. Configure TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Environment Variables and redeploy."
      });
      return;
    }
    res.status(500).json({ error: "An unexpected server error occurred. Please try again." });
  });
  return app2;
}

// server/vercel-entry.ts
var app = createApp();
var vercel_entry_default = app;
export {
  vercel_entry_default as default
};
