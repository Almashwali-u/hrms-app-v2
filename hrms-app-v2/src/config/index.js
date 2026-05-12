"use strict";

// ===== إعدادات الخادم =====
const PORT = parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const SESSION_SECRET = process.env.SESSION_SECRET || "change-this-secret-key";
const NODE_ENV = process.env.NODE_ENV || "development";
const IS_PROD = NODE_ENV === "production";
const RUN_BACKGROUND_JOBS = (process.env.RUN_BACKGROUND_JOBS || "1") === "1";
const ADMIN_OTP_ENABLED = false;
const LOGIN_MAX_FAILURES = Math.max(parseInt(process.env.LOGIN_MAX_FAILURES || "5", 10) || 5, 3);
const LOGIN_LOCK_MINUTES = Math.max(parseInt(process.env.LOGIN_LOCK_MINUTES || "15", 10) || 15, 5);
const BACKUP_RETENTION_DAYS = Math.max(parseInt(process.env.BACKUP_RETENTION_DAYS || "14", 10) || 14, 3);
const STORE_SYNC_LOOKBACK_DAYS = Math.max(parseInt(process.env.STORE_SYNC_LOOKBACK_DAYS || "60", 10) || 60, 7);

// ===== إعدادات الإيميل =====
const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const EMAIL_FROM = process.env.EMAIL_FROM || SMTP_USER;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");

// ===== إعدادات المبيعات =====
const SALES_DROP_THRESHOLD_PCT = Math.max(
  parseInt(process.env.SALES_DROP_THRESHOLD_PCT || "30", 10) || 30,
  10
);
const PAYROLL_PREVIEW_DAY = Math.min(
  Math.max(parseInt(process.env.PAYROLL_PREVIEW_DAY || "25", 10) || 25, 20),
  28
);

// ===== معلومات الشركة =====
const COMPANY_NAME = "شركة عواض سعد الثبيتي";
const COMPANY_TAGLINE = "للعناية بالبشرة والتجميل";
const DEVELOPER_NAME = "محمد المشولي";

// ===== الصلاحيات =====
const ROLES = {
  ADMIN: "admin",
  MANAGER: "manager",
  ACCOUNTANT: "accountant",
  EMPLOYEE: "employee",
};

const ROLE_LABELS = {
  admin: "مدير",
  manager: "مشرف",
  accountant: "محاسب",
  employee: "موظف",
};

const ALL_ROLES = Object.values(ROLES);
const STAFF_ROLES = [ROLES.ADMIN, ROLES.MANAGER, ROLES.ACCOUNTANT];

// ===== مفاتيح التقارير =====
const REPORT_KEYS = {
  SALARY: "salary_report",
  ATTENDANCE: "attendance_report",
  TRENDYOL: "trendyol_sales",
  SECOND_STORE: "second_store_sales",
};

const REPORT_DEFINITIONS = [
  { key: REPORT_KEYS.SALARY, label: "تقرير الرواتب", path: "/admin/salary-report" },
  { key: REPORT_KEYS.ATTENDANCE, label: "تقرير الحضور اليومي", path: "/admin/attendance-report" },
  { key: REPORT_KEYS.TRENDYOL, label: "مبيعات ترينديول", path: "/admin/trendyol-sales" },
  { key: REPORT_KEYS.SECOND_STORE, label: "المتجر الثاني", path: "/admin/second-store-sales" },
];

// ===== مفاتيح الإعدادات =====
const SETTINGS_KEYS = {
  TRENDYOL_LOSS_NOTIFY_USER_IDS: "trendyol_loss_notify_user_ids",
  TRENDYOL_DAILY_REPORT_NOTIFY_USER_IDS: "trendyol_daily_report_notify_user_ids",
  TRENDYOL_LOSS_NOTIFY_USER_ID_LEGACY: "trendyol_loss_notify_user_id",
  TRENDYOL_DAILY_REPORT_NOTIFY_USER_ID_LEGACY: "trendyol_daily_report_notify_user_id",
  SECOND_STORE_LOSS_NOTIFY_USER_IDS: "second_store_loss_notify_user_ids",
  SECOND_STORE_DAILY_REPORT_NOTIFY_USER_IDS: "second_store_daily_report_notify_user_ids",
};

// ===== إعدادات وقت العمل =====
const WORK_START_HOUR = 9;
const WORK_END_HOUR = 17;
const REQUIRED_WORK_MINUTES = 8 * 60;
const WORKING_MINUTES_PER_DAY = (WORK_END_HOUR - WORK_START_HOUR) * 60;

// ===== Regex =====
const WALL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ONLY_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

// ===== دوال الصلاحيات =====
function isAdminRole(role) { return role === ROLES.ADMIN; }
function isManagerOrAbove(role) { return role === ROLES.ADMIN || role === ROLES.MANAGER; }
function isAccountantOrAbove(role) { return role === ROLES.ADMIN || role === ROLES.MANAGER || role === ROLES.ACCOUNTANT; }
function isStaffRole(role) { return STAFF_ROLES.includes(role); }

module.exports = {
  PORT, HOST, SESSION_SECRET, NODE_ENV, IS_PROD, RUN_BACKGROUND_JOBS,
  ADMIN_OTP_ENABLED, LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES,
  BACKUP_RETENTION_DAYS, STORE_SYNC_LOOKBACK_DAYS,
  SMTP_USER, SMTP_PASS, EMAIL_FROM, ADMIN_EMAIL, PUBLIC_BASE_URL,
  SALES_DROP_THRESHOLD_PCT, PAYROLL_PREVIEW_DAY,
  COMPANY_NAME, COMPANY_TAGLINE, DEVELOPER_NAME,
  ROLES, ROLE_LABELS, ALL_ROLES, STAFF_ROLES,
  REPORT_KEYS, REPORT_DEFINITIONS, SETTINGS_KEYS,
  WORK_START_HOUR, WORK_END_HOUR, REQUIRED_WORK_MINUTES, WORKING_MINUTES_PER_DAY,
  WALL_TIME_RE, DATE_RE, TIME_ONLY_RE,
  isAdminRole, isManagerOrAbove, isAccountantOrAbove, isStaffRole,
};
