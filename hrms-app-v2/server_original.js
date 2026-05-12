const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

const app = express();
const dbPath = process.env.DB_PATH || path.join(__dirname, "attendance.db");
const dbDir = path.dirname(dbPath);

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(dbPath);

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

const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const EMAIL_FROM = process.env.EMAIL_FROM || SMTP_USER;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const SALES_DROP_THRESHOLD_PCT = Math.max(
  parseInt(process.env.SALES_DROP_THRESHOLD_PCT || "30", 10) || 30,
  10
);
const PAYROLL_PREVIEW_DAY = Math.min(
  Math.max(parseInt(process.env.PAYROLL_PREVIEW_DAY || "25", 10) || 25, 20),
  28
);

// ============ صلاحيات متعددة المستويات ============
const ROLES = {
  ADMIN: "admin",        // مدير عام (root)
  MANAGER: "manager",    // مشرف
  ACCOUNTANT: "accountant", // محاسب
  EMPLOYEE: "employee",  // موظف
};

const ROLE_LABELS = {
  admin: "مدير",
  manager: "مشرف",
  accountant: "محاسب",
  employee: "موظف",
};

const ALL_ROLES = Object.values(ROLES);
const STAFF_ROLES = [ROLES.ADMIN, ROLES.MANAGER, ROLES.ACCOUNTANT];

function isAdminRole(role) {
  return role === ROLES.ADMIN;
}
function isManagerOrAbove(role) {
  return role === ROLES.ADMIN || role === ROLES.MANAGER;
}
function isAccountantOrAbove(role) {
  return role === ROLES.ADMIN || role === ROLES.MANAGER || role === ROLES.ACCOUNTANT;
}
function isStaffRole(role) {
  return STAFF_ROLES.includes(role);
}

const WALL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ONLY_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

const COMPANY_NAME = "شركة عواض سعد الثبيتي";
const COMPANY_TAGLINE = "للعناية بالبشرة والتجميل";
const DEVELOPER_NAME = "محمد المشولي";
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

const SETTINGS_KEYS = {
  TRENDYOL_LOSS_NOTIFY_USER_IDS: "trendyol_loss_notify_user_ids",
  TRENDYOL_DAILY_REPORT_NOTIFY_USER_IDS: "trendyol_daily_report_notify_user_ids",
  TRENDYOL_LOSS_NOTIFY_USER_ID_LEGACY: "trendyol_loss_notify_user_id",
  TRENDYOL_DAILY_REPORT_NOTIFY_USER_ID_LEGACY: "trendyol_daily_report_notify_user_id",
  SECOND_STORE_LOSS_NOTIFY_USER_IDS: "second_store_loss_notify_user_ids",
  SECOND_STORE_DAILY_REPORT_NOTIFY_USER_IDS: "second_store_daily_report_notify_user_ids",
};

// ============ إرسال الإيميل عبر Gmail SMTP ============
const mailTransporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: SMTP_USER,
    pass: SMTP_PASS,
  },
});

async function sendEmail({ to, subject, html }) {
  const recipients = Array.isArray(to) ? to.filter(Boolean) : [to].filter(Boolean);

  if (!SMTP_USER || !SMTP_PASS) {
    console.log(
      `[EMAIL DISABLED] Missing SMTP_USER or SMTP_PASS | To: ${recipients.join(", ")} | Subject: ${subject}`
    );
    return { sent: false, reason: "missing_smtp_config" };
  }

  if (recipients.length === 0) {
    return { sent: false, reason: "no_recipients" };
  }

  try {
    await mailTransporter.sendMail({
      from: EMAIL_FROM,
      to: recipients.join(","),
      subject,
      html,
    });

    console.log(`[EMAIL SENT] To: ${recipients.join(", ")} | Subject: ${subject}`);
    return { sent: true };
  } catch (err) {
    console.error("[EMAIL ERROR]", err.message);
    return { sent: false, reason: err.message };
  }
}

function sendEmailAsync(payload) {
  sendEmail(payload).catch((e) => console.error("[EMAIL ERROR async]", e));
}

function todayLocalYMD() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
  );
}

function todayDate() {
  return todayLocalYMD();
}

function formatDateTime(date) {
  return date.toISOString();
}

function toWallDateTimeString(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    "T" +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes()) +
    ":" +
    pad(date.getSeconds())
  );
}

function parseStoredDateTime(value, dateText) {
  if (!value) return null;

  const text = String(value).trim();

  if (WALL_TIME_RE.test(text)) {
    return new Date(text);
  }

  if (TIME_ONLY_RE.test(text)) {
    const pieces = text.split(":");
    const hh = pieces[0].padStart(2, "0");
    const mm = pieces[1];
    const ss = pieces[2] || "00";
    const baseDate = DATE_RE.test(dateText || "") ? dateText : todayLocalYMD();
    return new Date(`${baseDate}T${hh}:${mm}:${ss}`);
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeStoredDateTime(value, dateText) {
  const parsed = parseStoredDateTime(value, dateText);
  if (!parsed) return value;
  return toWallDateTimeString(parsed);
}

function getClientDateTime(req) {
  const clientTime = (req.body && req.body.client_time) || "";
  const clientDate = (req.body && req.body.client_date) || "";

  if (WALL_TIME_RE.test(clientTime) && DATE_RE.test(clientDate)) {
    return { date: clientDate, now: clientTime };
  }

  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date =
    d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const now =
    date +
    "T" +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes()) +
    ":" +
    pad(d.getSeconds());
  return { date, now };
}

function formatTime(value) {
  if (!value) return "-";

  if (typeof value === "string" && TIME_ONLY_RE.test(value)) {
    const pieces = value.split(":");
    const h = parseInt(pieces[0], 10);
    const m = parseInt(pieces[1], 10);
    const period = h >= 12 ? "م" : "ص";
    let displayH = h % 12;
    if (displayH === 0) displayH = 12;
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(displayH)}:${pad(m)} ${period}`;
  }

  let parsed = null;

  if (typeof value === "string" && WALL_TIME_RE.test(value)) {
    parsed = new Date(value);
  } else {
    parsed = new Date(value);
  }

  if (Number.isNaN(parsed.getTime())) {
    return "-";
  }

  const h = parsed.getHours();
  const m = parsed.getMinutes();
  const period = h >= 12 ? "م" : "ص";
  let displayH = h % 12;
  if (displayH === 0) displayH = 12;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(displayH)}:${pad(m)} ${period}`;
}

function minutesBetween(start, end) {
  return Math.max(0, Math.round((end - start) / 60000));
}

const WORK_START_HOUR = 9;
const WORK_END_HOUR = 17;
const REQUIRED_WORK_MINUTES = 8 * 60;
const WORKING_MINUTES_PER_DAY = (WORK_END_HOUR - WORK_START_HOUR) * 60;

function getWorkStart(dateText) {
  return new Date(`${dateText}T${String(WORK_START_HOUR).padStart(2, "0")}:00:00`);
}

function getWorkEnd(dateText) {
  return new Date(`${dateText}T${String(WORK_END_HOUR).padStart(2, "0")}:00:00`);
}

function calculateAttendance(row) {
  if (!row || !row.check_in) {
    return {
      workMinutes: 0,
      overtimeMinutes: 0,
      shortfallMinutes: REQUIRED_WORK_MINUTES,
    };
  }

  const checkIn = parseStoredDateTime(row.check_in, row.date);
  const checkOut = row.check_out ? parseStoredDateTime(row.check_out, row.date) : null;

  if (!checkIn) {
    return {
      workMinutes: 0,
      overtimeMinutes: 0,
      shortfallMinutes: REQUIRED_WORK_MINUTES,
    };
  }

  let workMinutes = 0;
  if (checkOut) {
    workMinutes = minutesBetween(checkIn, checkOut);
  }

  const overtimeMinutes = Math.max(0, workMinutes - REQUIRED_WORK_MINUTES);
  const shortfallMinutes = checkOut
    ? Math.max(0, REQUIRED_WORK_MINUTES - workMinutes)
    : REQUIRED_WORK_MINUTES;

  return {
    workMinutes,
    overtimeMinutes,
    shortfallMinutes,
  };
}

function minutesToHoursText(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} ساعة و ${m} دقيقة`;
}

function isWorkingDay(d) {
  return d.getDay() !== 5;
}

function currentMonth() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

function monthInfo(monthStr) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthStr || "");
  const now = new Date();
  let year;
  let month;

  if (match) {
    year = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
  } else {
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }

  const pad = (n) => String(n).padStart(2, "0");
  const firstDay = `${year}-${pad(month)}-01`;
  const lastDate = new Date(year, month, 0).getDate();
  const lastDay = `${year}-${pad(month)}-${pad(lastDate)}`;

  let endDay;
  if (year === now.getFullYear() && month === now.getMonth() + 1) {
    endDay = now.getDate();
  } else if (
    year < now.getFullYear() ||
    (year === now.getFullYear() && month < now.getMonth() + 1)
  ) {
    endDay = lastDate;
  } else {
    endDay = 0;
  }

  let workingDaysTotal = 0;
  let workingDaysElapsed = 0;
  for (let day = 1; day <= lastDate; day++) {
    if (isWorkingDay(new Date(year, month - 1, day))) {
      workingDaysTotal++;
      if (day <= endDay) workingDaysElapsed++;
    }
  }

  return {
    year,
    month,
    label: `${year}-${pad(month)}`,
    firstDay,
    lastDay,
    workingDaysTotal,
    workingDaysElapsed,
    lastDate,
  };
}

function calculateMonthlyPayroll(
  userId,
  salary,
  monthStr,
  absenceStartDate,
  absenceFreeDays = 0
) {
  const info = monthInfo(monthStr);
  const rows = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date >= ? AND date <= ?")
    .all(userId, info.firstDay, info.lastDay);

  const attendanceByDate = new Map();
  for (const r of rows) {
    if (r.check_in) attendanceByDate.set(r.date, r);
  }

  const leaves = db
    .prepare(
      "SELECT date, reason, status, type FROM leave_requests WHERE user_id = ? AND date >= ? AND date <= ?"
    )
    .all(userId, info.firstDay, info.lastDay);
  const leavesByDate = new Map();
  for (const l of leaves) {
    leavesByDate.set(l.date, l);
  }

  let totalWork = 0;
  let totalOvertime = 0;
  let totalShortfall = 0;
  for (const r of rows) {
    if (!r.check_in) continue;
    const c = calculateAttendance(r);
    totalWork += c.workMinutes;
    totalOvertime += c.overtimeMinutes;
    const leave = leavesByDate.get(r.date);
    const isApprovedEarly =
      leave && leave.type === "early_departure" && leave.status === "approved";
    if (!isApprovedEarly) {
      totalShortfall += c.shortfallMinutes;
    }
  }

  const today = todayLocalYMD();
  const startDateStr =
    absenceStartDate && absenceStartDate > info.firstDay
      ? absenceStartDate
      : info.firstDay;

  let endDateStr;
  if (today > info.lastDay) {
    endDateStr = info.lastDay;
  } else if (today < info.firstDay) {
    endDateStr = info.firstDay;
  } else {
    const y = parseInt(today.slice(0, 4), 10);
    const m = parseInt(today.slice(5, 7), 10);
    const d = parseInt(today.slice(8, 10), 10);
    if (d <= 1) {
      endDateStr = info.firstDay;
    } else {
      const pad = (n) => String(n).padStart(2, "0");
      endDateStr = `${y}-${pad(m)}-${pad(d - 1)}`;
    }
  }

  const dailyLog = [];
  let attendedDays = 0;
  let approvedLeaveDays = 0;
  let absentDays = 0;
  let workingDaysForAbsence = 0;

  const pad = (n) => String(n).padStart(2, "0");
  for (let d = 1; d <= info.lastDate; d++) {
    const curDate = new Date(info.year, info.month - 1, d);
    const iso = `${info.year}-${pad(info.month)}-${pad(d)}`;
    const inRange = iso >= startDateStr && iso <= endDateStr;
    const isWorking = isWorkingDay(curDate);
    const attendanceRow = attendanceByDate.get(iso);
    const leave = leavesByDate.get(iso);

    let status;
    if (!isWorking) status = "friday";
    else if (iso > today) status = "future";
    else if (iso < startDateStr) status = "before_start";
    else if (leave && leave.status === "approved") {
      if (leave.type === "early_departure") {
        status = attendanceRow ? "attended" : "leave_approved";
      } else {
        status = "leave_approved";
      }
    } else if (leave && leave.status === "rejected") {
      if (leave.type === "early_departure") {
        status = "absent";
      } else {
        status = attendanceRow ? "attended" : "absent";
      }
    } else {
      status = attendanceRow ? "attended" : "absent";
    }

    if (status === "attended") attendedDays++;
    if (status === "leave_approved") approvedLeaveDays++;
    if (status === "absent") absentDays++;
    if (
      inRange &&
      isWorking &&
      (status === "attended" || status === "leave_approved" || status === "absent")
    ) {
      workingDaysForAbsence++;
    }

    dailyLog.push({
      date: iso,
      dayOfWeek: curDate.getDay(),
      status,
      checkIn: attendanceRow ? attendanceRow.check_in : null,
      checkOut: attendanceRow ? attendanceRow.check_out : null,
      workMinutes: attendanceRow ? calculateAttendance(attendanceRow).workMinutes : 0,
      leave: leave || null,
    });
  }

  const dailyRate = info.lastDate > 0 ? (salary || 0) / info.lastDate : 0;
  const minuteRate = dailyRate / WORKING_MINUTES_PER_DAY;

  const freeAbsenceDays = Math.max(0, parseInt(absenceFreeDays || 0, 10) || 0);
  const countedAbsentDays = Math.max(0, absentDays - freeAbsenceDays);
  const absenceDeduction = +(countedAbsentDays * dailyRate).toFixed(2);
  const shortfallDeduction = +(totalShortfall * minuteRate).toFixed(2);
  const overtimeBonus = +(totalOvertime * minuteRate).toFixed(2);

  const advanceRow = db
    .prepare(
      "SELECT SUM(amount) AS total FROM advances WHERE user_id = ? AND status = 'approved' AND deduction_month = ?"
    )
    .get(userId, info.label);
  const advanceDeduction = +(((advanceRow && advanceRow.total) || 0)).toFixed(2);

  // Phase 2: manual salary adjustments (bonus/deduction)
  let manualBonus = 0;
  let manualDeduction = 0;
  let manualAdjustments = [];
  try {
    manualAdjustments = db
      .prepare("SELECT * FROM salary_adjustments WHERE user_id = ? AND month = ? ORDER BY id ASC")
      .all(userId, info.label);
    for (const adj of manualAdjustments) {
      if (adj.type === "bonus") manualBonus += Number(adj.amount) || 0;
      else if (adj.type === "deduction") manualDeduction += Number(adj.amount) || 0;
    }
  } catch (_) {}
  manualBonus = +manualBonus.toFixed(2);
  manualDeduction = +manualDeduction.toFixed(2);

  // Phase 2: loan installment for this month (active loans whose installment falls in this month)
  let loanDeduction = 0;
  let activeLoans = [];
  try {
    const userLoans = db
      .prepare("SELECT * FROM loans WHERE user_id = ? AND status = 'active'")
      .all(userId);
    for (const loan of userLoans) {
      if (!loan.start_month) continue;
      const startInfo = monthInfo(loan.start_month);
      const startIdx = startInfo.year * 12 + startInfo.month;
      const curIdx = info.year * 12 + info.month;
      const monthsPassed = curIdx - startIdx;
      if (monthsPassed >= 0 && monthsPassed < loan.installments_count) {
        loanDeduction += Number(loan.monthly_installment) || 0;
        activeLoans.push({
          ...loan,
          currentInstallment: monthsPassed + 1,
          remainingInstallments: loan.installments_count - monthsPassed - 1,
        });
      }
    }
  } catch (_) {}
  loanDeduction = +loanDeduction.toFixed(2);

  const netSalary = +(
    (salary || 0) -
    absenceDeduction -
    shortfallDeduction +
    overtimeBonus -
    advanceDeduction +
    manualBonus -
    manualDeduction -
    loanDeduction
  ).toFixed(2);

  return {
    monthLabel: info.label,
    daysInMonth: info.lastDate,
    workingDaysTotal: info.workingDaysTotal,
    workingDaysForAbsence,
    attendedDays,
    actualAbsentDays: absentDays,
    absenceFreeDays: freeAbsenceDays,
    absentDays: countedAbsentDays,
    approvedLeaveDays,
    totalWorkMinutes: totalWork,
    totalOvertimeMinutes: totalOvertime,
    totalShortfallMinutes: totalShortfall,
    salary: salary || 0,
    dailyRate: +dailyRate.toFixed(2),
    minuteRate: +minuteRate.toFixed(4),
    absenceDeduction,
    shortfallDeduction,
    overtimeBonus,
    advanceDeduction,
    manualBonus,
    manualDeduction,
    manualAdjustments,
    loanDeduction,
    activeLoans,
    netSalary,
    absenceStartDate: startDateStr,
    dailyLog,
  };
}

function formatMoney(n) {
  return (Number(n) || 0).toLocaleString("ar", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function deviceNameFromUserAgent(userAgent) {
  const ua = userAgent || "";

  let device = "جهاز غير معروف";
  if (/iPhone/i.test(ua)) device = "iPhone";
  else if (/iPad/i.test(ua)) device = "iPad";
  else if (/Android/i.test(ua)) device = "Android";
  else if (/Windows/i.test(ua)) device = "Windows";
  else if (/Macintosh|Mac OS/i.test(ua)) device = "Mac";

  let browser = "متصفح غير معروف";
  if (/CriOS|Chrome/i.test(ua)) browser = "Chrome";
  else if (/Safari/i.test(ua)) browser = "Safari";
  else if (/Firefox/i.test(ua)) browser = "Firefox";
  else if (/Edg/i.test(ua)) browser = "Edge";

  return `${device} - ${browser}`;
}

function employeeEmailOf(emp) {
  if (emp.email && emp.email.trim()) return emp.email.trim();
  if (emp.username && emp.username.includes("@")) return emp.username.trim();
  return "";
}

function alertEmailOf(emp) {
  if (emp.email && emp.email.trim()) return emp.email.trim();
  if (emp.username && emp.username.includes("@")) return emp.username.trim();
  return "";
}

function isSalaryEmailDay() {
  return new Date().getDate() === 28;
}

async function sendSalaryEmailForEmployee(emp, month, isTest = false) {
  const employeeEmail = employeeEmailOf(emp);

  if (!employeeEmail) {
    return { sent: false, reason: "no_email", employee: emp.name };
  }

  const payroll = calculateMonthlyPayroll(
    emp.id,
    emp.salary,
    month,
    emp.absence_start_date,
    emp.absence_free_days
  );

  const subject = isTest
    ? `تجربة - ملخص الراتب والخصومات لشهر ${payroll.monthLabel}`
    : `ملخص الراتب والخصومات لشهر ${payroll.monthLabel}`;

  const result = await sendEmail({
    to: employeeEmail,
    subject,
    html: `
      <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fff8ed;padding:20px;border-radius:8px">
        <h2 style="color:#7c5e3c">💰 ملخص الراتب الشهري</h2>
        ${isTest ? `<p style="color:#b91c1c"><b>هذه رسالة تجربة فقط.</b></p>` : ""}

        <p>مرحبًا ${escapeHtml(emp.name || emp.username || "الموظف")},</p>
        <p>هذا ملخص راتبك وخصوماتك لشهر <b>${payroll.monthLabel}</b>.</p>

        <table style="width:100%;border-collapse:collapse;margin-top:12px">
          <tr>
            <th style="border:1px solid #ddd;padding:8px;background:#f4e9da">البند</th>
            <th style="border:1px solid #ddd;padding:8px;background:#f4e9da">القيمة</th>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">الراتب الأساسي</td>
            <td style="border:1px solid #ddd;padding:8px">${formatMoney(payroll.salary || 0)}</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">أيام الغياب الفعلية</td>
            <td style="border:1px solid #ddd;padding:8px">${payroll.actualAbsentDays || 0} يوم</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">أيام الغياب المحسوبة</td>
            <td style="border:1px solid #ddd;padding:8px">${payroll.absentDays || 0} يوم</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">خصم الغياب</td>
            <td style="border:1px solid #ddd;padding:8px;color:#b91c1c">${formatMoney(payroll.absenceDeduction || 0)}</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">خصم التأخير / النقص</td>
            <td style="border:1px solid #ddd;padding:8px;color:#b91c1c">${formatMoney(payroll.shortfallDeduction || 0)}</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">خصم السلفة</td>
            <td style="border:1px solid #ddd;padding:8px;color:#b91c1c">${formatMoney(payroll.advanceDeduction || 0)}</td>
          </tr>
          <tr>
            <td style="border:1px solid #ddd;padding:8px">الإضافي</td>
            <td style="border:1px solid #ddd;padding:8px;color:#15803d">+${formatMoney(payroll.overtimeBonus || 0)}</td>
          </tr>
          <tr>
            <th style="border:1px solid #ddd;padding:8px;background:#dcfce7">صافي الراتب المتوقع</th>
            <th style="border:1px solid #ddd;padding:8px;background:#dcfce7;color:#15803d;font-size:18px">${formatMoney(payroll.netSalary || 0)}</th>
          </tr>
        </table>

        <p style="font-size:12px;color:#7c5e3c;margin-top:14px">
          هذا الملخص آلي وقد يخضع للمراجعة النهائية من الإدارة.
        </p>
      </div>
    `,
  });

  return {
    sent: !!result.sent,
    email: employeeEmail,
    employee: emp.name,
    reason: result.reason || "",
  };
}

async function sendSalaryEmailsIfDue(force = false, isTest = false) {
  if (!force && !isSalaryEmailDay()) {
    return { sent: 0, skipped: 0, message: "ليس يوم 28" };
  }

  const month = currentMonth();
  const employees = db
    .prepare(`
      SELECT id, name, username, email, salary, absence_start_date, absence_free_days
      FROM users
      WHERE role = 'employee'
    `)
    .all();

  let sent = 0;
  let skipped = 0;

  for (const emp of employees) {
    if (!isTest) {
      const alreadySent = db
        .prepare("SELECT id FROM salary_email_logs WHERE user_id = ? AND month = ?")
        .get(emp.id, month);

      if (alreadySent) {
        skipped++;
        continue;
      }
    }

    const result = await sendSalaryEmailForEmployee(emp, month, isTest);

    if (result.sent) {
      sent++;
      if (!isTest) {
        db.prepare(`
          INSERT INTO salary_email_logs (user_id, month, sent_at)
          VALUES (?, ?, ?)
        `).run(emp.id, month, new Date().toISOString());
      }
      console.log(`[SALARY EMAIL SENT] ${emp.name} - ${result.email}`);
    } else {
      skipped++;
      console.log(`[SALARY EMAIL SKIPPED] ${emp.name} - ${result.reason}`);
    }
  }

  return { sent, skipped, month };
}

function ksaNowInfo() {
  const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");

  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    timeText: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    day: d.getUTCDay(),
  };
}

// ============ إيميل ملخص الرواتب المتوقّعة قبل نهاية الشهر (الافتراضي: يوم 25) ============
function isPayrollPreviewDay() {
  return new Date().getDate() === PAYROLL_PREVIEW_DAY;
}

async function sendMonthlyPayrollPreviewEmail(force = false, isTest = false) {
  if (!force && !isPayrollPreviewDay()) {
    return { sent: 0, skipped: 0, message: `ليس يوم ${PAYROLL_PREVIEW_DAY}` };
  }

  const recipients = getAdminRecipients();
  if (!recipients || recipients.length === 0) {
    return { sent: 0, skipped: 0, message: "لا يوجد مستلمون (ADMIN_EMAIL غير مضبوط)" };
  }

  const month = currentMonth();

  // منع التكرار في نفس الشهر (نستخدم user_id=0 كـ "ملخص عام")
  if (!isTest) {
    const alreadySent = db
      .prepare("SELECT id FROM payroll_preview_email_logs WHERE user_id = ? AND month = ?")
      .get(0, month);
    if (alreadySent) {
      return { sent: 0, skipped: 1, message: "أُرسل مسبقًا لهذا الشهر" };
    }
  }

  const employees = db
    .prepare(`
      SELECT id, name, username, email, salary, absence_start_date, absence_free_days
      FROM users
      WHERE role = 'employee'
      ORDER BY name
    `)
    .all();

  if (employees.length === 0) {
    return { sent: 0, skipped: 0, message: "لا يوجد موظفون" };
  }

  let totalNet = 0;
  let totalSalary = 0;
  let totalDeductions = 0;
  let totalOvertime = 0;

  const rowsHtml = employees
    .map((emp) => {
      const p = calculateMonthlyPayroll(
        emp.id,
        emp.salary,
        month,
        emp.absence_start_date,
        emp.absence_free_days
      );
      const deductions =
        (p.absenceDeduction || 0) +
        (p.shortfallDeduction || 0) +
        (p.advanceDeduction || 0);
      totalNet += p.netSalary || 0;
      totalSalary += p.salary || 0;
      totalDeductions += deductions;
      totalOvertime += p.overtimeBonus || 0;

      return `
        <tr>
          <td style="border:1px solid #ddd;padding:8px">${escapeHtml(emp.name || emp.username || "")}</td>
          <td style="border:1px solid #ddd;padding:8px;text-align:center">${formatMoney(p.salary || 0)}</td>
          <td style="border:1px solid #ddd;padding:8px;text-align:center">${p.absentDays || 0}</td>
          <td style="border:1px solid #ddd;padding:8px;text-align:center;color:#b91c1c">${formatMoney(deductions)}</td>
          <td style="border:1px solid #ddd;padding:8px;text-align:center;color:#15803d">+${formatMoney(p.overtimeBonus || 0)}</td>
          <td style="border:1px solid #ddd;padding:8px;text-align:center;font-weight:bold;color:#15803d">${formatMoney(p.netSalary || 0)}</td>
        </tr>
      `;
    })
    .join("");

  const subject = isTest
    ? `[تجربة] ملخص الرواتب المتوقّعة لشهر ${month}`
    : `📊 ملخص الرواتب المتوقّعة لشهر ${month} — قبل نهاية الشهر`;

  const html = `
    <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f8fafc;padding:20px;border-radius:8px">
      <h2 style="color:#06264a;margin:0 0 10px">💰 ملخص الرواتب المتوقّعة لشهر ${month}</h2>
      ${isTest ? `<p style="color:#b91c1c"><b>هذه رسالة تجربة فقط.</b></p>` : ""}
      <p style="color:#475569">هذا ملخص أوّلي يحتوي صافي الرواتب المتوقّعة قبل نهاية الشهر، لمراجعة المخصصات وتجهيز السيولة.</p>

      <table style="width:100%;border-collapse:collapse;margin-top:14px;background:#fff">
        <thead>
          <tr>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">الموظف</th>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">الراتب الأساسي</th>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">أيام الغياب</th>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">إجمالي الخصومات</th>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">الإضافي</th>
            <th style="border:1px solid #ddd;padding:10px;background:#06264a;color:#fff">صافي الراتب المتوقّع</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr style="background:#dcfce7">
            <th style="border:1px solid #ddd;padding:10px;text-align:right">الإجمالي (${employees.length} موظف)</th>
            <th style="border:1px solid #ddd;padding:10px">${formatMoney(totalSalary)}</th>
            <th style="border:1px solid #ddd;padding:10px">—</th>
            <th style="border:1px solid #ddd;padding:10px;color:#b91c1c">${formatMoney(totalDeductions)}</th>
            <th style="border:1px solid #ddd;padding:10px;color:#15803d">+${formatMoney(totalOvertime)}</th>
            <th style="border:1px solid #ddd;padding:10px;color:#15803d">${formatMoney(totalNet)}</th>
          </tr>
        </tfoot>
      </table>

      <p style="font-size:12px;color:#64748b;margin-top:14px">
        هذا ملخص آلي وقد يخضع للمراجعة النهائية. الإيميل النهائي للموظفين يُرسَل يوم 28.
      </p>
    </div>
  `;

  const result = await sendEmail({ to: recipients, subject, html });

  if (result.sent && !isTest) {
    db.prepare(`
      INSERT OR IGNORE INTO payroll_preview_email_logs (user_id, month, sent_at)
      VALUES (?, ?, ?)
    `).run(0, month, new Date().toISOString());
  }

  return {
    sent: result.sent ? 1 : 0,
    skipped: result.sent ? 0 : 1,
    month,
    recipients,
    reason: result.reason || "",
    totalNet,
  };
}

// ============ تنبيه هبوط مبيعات يوم عن متوسط آخر 7 أيام ============
async function checkStoreSalesDropAlert(storeKey, force = false) {
  const recipients = getStoreLossRecipients(storeKey);
  if (!recipients || recipients.length === 0) {
    return { sent: false, reason: "no_recipients" };
  }

  const today = todayLocalYMD();

  if (!force) {
    const already = db
      .prepare("SELECT id FROM sales_drop_alert_logs WHERE store_key = ? AND date = ?")
      .get(storeKey, today);
    if (already) return { sent: false, reason: "already_sent_today" };
  }

  // يجب أن يكون قد مر وقت كافٍ من اليوم (بعد الظهر) كي يكون اليوم قابلاً للمقارنة
  const ksa = ksaNowInfo();
  if (!force && ksa.minutes < 14 * 60) {
    return { sent: false, reason: "too_early" };
  }

  // اجلب مبيعات اليوم
  const todayResult = await getStoreSalesForToday(storeKey);
  const todaySales = Number(todayResult.totalSales || 0);

  // اجلب مبيعات آخر 7 أيام (اليوم الذي قبله رجوعًا)
  const dailySales = [];
  for (let i = 1; i <= 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const startDate = new Date(`${d.toISOString().slice(0, 10)}T00:00:00`);
    const endDate = new Date(`${d.toISOString().slice(0, 10)}T23:59:59`);
    try {
      const orders = await fetchStoreOrders(storeKey, { startDate, endDate });
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();
      let sum = 0;
      for (const order of orders) {
        const t = tyOrderTime(order);
        if (t < startMs || t > endMs) continue;
        sum += tyOrderTotal(order);
      }
      dailySales.push(sum);
    } catch (_e) {
      // تجاهل اليوم الذي تفشل قراءته
    }
  }

  if (dailySales.length === 0) {
    return { sent: false, reason: "no_history" };
  }

  const avgSales = dailySales.reduce((a, b) => a + b, 0) / dailySales.length;

  if (avgSales <= 0) {
    return { sent: false, reason: "avg_zero" };
  }

  const dropPct = ((avgSales - todaySales) / avgSales) * 100;

  if (!force && dropPct < SALES_DROP_THRESHOLD_PCT) {
    return { sent: false, reason: "no_drop", dropPct };
  }

  const meta = storeMeta(storeKey);
  const subject = `⚠️ تنبيه هبوط مبيعات اليوم — ${meta.name}`;
  const html = `
    <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fff7ed;padding:20px;border-radius:8px;border-right:6px solid #f97316">
      <h2 style="color:#9a3412;margin:0 0 10px">⚠️ هبوط ملحوظ في مبيعات ${escapeHtml(meta.name)}</h2>
      <p style="color:#7c2d12">مبيعات اليوم أقل من متوسط آخر 7 أيام بنسبة <b>${dropPct.toFixed(1)}%</b>.</p>

      <table style="width:100%;border-collapse:collapse;margin-top:12px;background:#fff">
        <tr><td style="border:1px solid #fed7aa;padding:10px"><b>مبيعات اليوم (${escapeHtml(today)})</b></td><td style="border:1px solid #fed7aa;padding:10px;text-align:center">${formatMoney(todaySales)}</td></tr>
        <tr><td style="border:1px solid #fed7aa;padding:10px"><b>متوسط آخر 7 أيام</b></td><td style="border:1px solid #fed7aa;padding:10px;text-align:center">${formatMoney(avgSales)}</td></tr>
        <tr><td style="border:1px solid #fed7aa;padding:10px"><b>عدد الطلبات اليوم</b></td><td style="border:1px solid #fed7aa;padding:10px;text-align:center">${todayResult.orderCount || 0}</td></tr>
        <tr><td style="border:1px solid #fed7aa;padding:10px;background:#fef3c7"><b>نسبة الانخفاض</b></td><td style="border:1px solid #fed7aa;padding:10px;text-align:center;color:#b91c1c;font-weight:bold">${dropPct.toFixed(1)}%</td></tr>
      </table>

      <p style="font-size:12px;color:#9a3412;margin-top:12px">يُنصح بمراجعة سبب الانخفاض (مشاكل تشغيلية، مخزون، تسعير، إلخ).</p>
    </div>
  `;

  const result = await sendEmail({ to: recipients, subject, html });

  if (result.sent) {
    db.prepare(`
      INSERT OR IGNORE INTO sales_drop_alert_logs (store_key, date, today_sales, avg_sales, drop_pct, sent_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(storeKey, today, todaySales, avgSales, dropPct, new Date().toISOString());
  }

  return {
    sent: !!result.sent,
    storeKey,
    todaySales,
    avgSales,
    dropPct,
    recipients,
  };
}

async function sendNoCheckInEmailsIfDue(force = false, isTest = false) {
  const now = ksaNowInfo();

  if (!force && now.minutes < 9 * 60 + 30) {
    return { sent: 0, skipped: 0, date: now.date, message: "قبل 9:30" };
  }

  if (!force && now.day === 5) {
    return { sent: 0, skipped: 0, date: now.date, message: "اليوم جمعة" };
  }

  const employees = db
    .prepare(`
      SELECT id, name, username, email, absence_start_date
      FROM users
      WHERE role = 'employee'
    `)
    .all();

  let sent = 0;
  let skipped = 0;

  const adminRow = db
    .prepare("SELECT email FROM users WHERE role = 'admin' AND email IS NOT NULL AND email != '' LIMIT 1")
    .get();

  for (const emp of employees) {
    if (emp.absence_start_date && now.date < emp.absence_start_date) {
      skipped++;
      continue;
    }

    const attendanceRow = db
      .prepare("SELECT id, check_in FROM attendance WHERE user_id = ? AND date = ?")
      .get(emp.id, now.date);

    if (attendanceRow && attendanceRow.check_in) {
      skipped++;
      continue;
    }

    const approvedLeave = db
      .prepare(`
        SELECT id FROM leave_requests
        WHERE user_id = ?
          AND date = ?
          AND status = 'approved'
          AND (type IS NULL OR type = 'full_day')
      `)
      .get(emp.id, now.date);

    if (approvedLeave) {
      skipped++;
      continue;
    }

    if (!isTest) {
      const alreadySent = db
        .prepare("SELECT id FROM no_checkin_email_logs WHERE user_id = ? AND date = ?")
        .get(emp.id, now.date);

      if (alreadySent) {
        skipped++;
        continue;
      }
    }

    const employeeEmail = alertEmailOf(emp);
    const recipients = [ADMIN_EMAIL, adminRow && adminRow.email, employeeEmail]
      .map((x) => (x || "").trim())
      .filter(Boolean);
    const uniqueRecipients = [...new Set(recipients)];

    if (uniqueRecipients.length === 0) {
      skipped++;
      continue;
    }

    const result = await sendEmail({
      to: uniqueRecipients.join(", "),
      subject: `${isTest ? "تجربة - " : ""}⚠️ لم يتم تسجيل الحضور — ${emp.name}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fff8ed;padding:20px;border-radius:8px">
          <h2 style="color:#b45309">⚠️ تنبيه عدم تسجيل الحضور</h2>
          ${isTest ? `<p style="color:#b91c1c"><b>هذه رسالة تجربة فقط.</b></p>` : ""}
          <p><strong>الموظف:</strong> ${escapeHtml(emp.name || emp.username || "الموظف")}</p>
          <p><strong>التاريخ:</strong> ${now.date}</p>
          <p><strong>وقت الفحص:</strong> ${now.timeText}</p>
          <p>لم يتم تسجيل الحضور حتى بعد الساعة <b>9:30 صباحًا</b>.</p>
          <hr />
          <p style="color:#7c5e3c">${COMPANY_NAME}</p>
        </div>
      `,
    });

    if (result.sent) {
      sent++;
      if (!isTest) {
        db.prepare(`
          INSERT INTO no_checkin_email_logs (user_id, date, sent_at)
          VALUES (?, ?, ?)
        `).run(emp.id, now.date, new Date().toISOString());
        createNotification({
          userId: emp.id,
          title: "تنبيه: لم يتم تسجيل الحضور",
          content: `التاريخ: ${now.date} — تم إرسال تنبيه بعد 9:30 صباحًا`,
          type: "warning",
          link: "/employee",
        });
      }
      console.log(`[NO CHECK-IN EMAIL SENT] ${emp.name} - ${now.date}`);
    } else {
      skipped++;
      console.log(`[NO CHECK-IN EMAIL SKIPPED] ${emp.name}`);
    }
  }

  return { sent, skipped, date: now.date };
}

function unreadMessagesCount(userId) {
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM messages WHERE to_user_id = ? AND is_read = 0")
    .get(userId);
  return row ? row.c : 0;
}

function unreadNotificationsCount(userId) {
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0")
    .get(userId);
  return row ? row.c : 0;
}

function createNotification({ userId, title, content, type = "info", link = "" }) {
  if (!userId || !title) return;
  db.prepare(`
    INSERT INTO notifications (user_id, title, content, type, link, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(
    userId,
    String(title).slice(0, 200),
    String(content || "").slice(0, 2000),
    String(type || "info").slice(0, 20),
    String(link || "").slice(0, 400),
    new Date().toISOString()
  );
}

function sanitizeAuditData(input, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) return input.map((item) => sanitizeAuditData(item, depth + 1));
  if (typeof input !== "object") return input;

  const maskedKeys = new Set([
    "password",
    "current_password",
    "new_password",
    "confirm_password",
    "code",
    "smtp_pass",
    "session_secret",
  ]);
  const out = {};
  for (const key of Object.keys(input)) {
    if (maskedKeys.has(key)) {
      out[key] = "[masked]";
    } else {
      out[key] = sanitizeAuditData(input[key], depth + 1);
    }
  }
  return out;
}

function writeAuditLog(req, action, targetType = "", targetId = null, details = {}) {
  try {
    const actor = req && req.session ? req.session.user : null;
    const ip = (req && (req.headers["x-forwarded-for"] || "").split(",")[0].trim()) ||
      (req && req.socket && req.socket.remoteAddress) ||
      "";
    const userAgent = (req && req.headers && req.headers["user-agent"]) || "";

    db.prepare(`
      INSERT INTO audit_logs (
        actor_user_id, actor_name, actor_username, actor_role,
        action, target_type, target_id, details_json, ip, user_agent, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      actor ? actor.id : null,
      actor ? actor.name : "",
      actor ? actor.username : "",
      actor ? actor.role : "",
      String(action || "").slice(0, 120),
      String(targetType || "").slice(0, 120),
      targetId === null || targetId === undefined ? null : String(targetId).slice(0, 120),
      JSON.stringify(sanitizeAuditData(details || {})),
      String(ip || "").slice(0, 100),
      String(userAgent || "").slice(0, 400),
      new Date().toISOString()
    );
  } catch (err) {
    console.error("[AUDIT LOG ERROR]", err.message);
  }
}

function parseIsoDateTime(text) {
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isMonthLocked(monthLabel) {
  if (!monthLabel) return false;
  const row = db.prepare("SELECT month FROM payroll_month_locks WHERE month = ?").get(monthLabel);
  return !!row;
}

function getMonthFromDateText(dateText) {
  const text = String(dateText || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  return text.slice(0, 7);
}

function assertMonthUnlocked(monthLabel) {
  if (!monthLabel) return;
  if (isMonthLocked(monthLabel)) {
    const err = new Error(`تم إقفال شهر ${monthLabel} ولا يمكن إجراء تعديلات عليه`);
    err.code = "MONTH_LOCKED";
    throw err;
  }
}

function loginSecurityRow(username) {
  return db.prepare("SELECT * FROM login_security WHERE username = ?").get(username);
}

function clearLoginFailures(username) {
  db.prepare(`
    INSERT INTO login_security (username, failed_count, locked_until, last_failed_at)
    VALUES (?, 0, NULL, NULL)
    ON CONFLICT(username) DO UPDATE SET
      failed_count = 0,
      locked_until = NULL,
      last_failed_at = NULL
  `).run(username);
}

function registerLoginFailure(username) {
  const row = loginSecurityRow(username);
  const now = new Date();
  const failedCount = ((row && row.failed_count) || 0) + 1;
  let lockedUntil = null;

  if (failedCount >= LOGIN_MAX_FAILURES) {
    lockedUntil = new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60000).toISOString();
  }

  db.prepare(`
    INSERT INTO login_security (username, failed_count, locked_until, last_failed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET
      failed_count = excluded.failed_count,
      locked_until = excluded.locked_until,
      last_failed_at = excluded.last_failed_at
  `).run(username, failedCount, lockedUntil, now.toISOString());

  return {
    failedCount,
    lockedUntil,
  };
}

function isLoginLocked(username) {
  const row = loginSecurityRow(username);
  if (!row || !row.locked_until) return false;
  const lockedDate = parseIsoDateTime(row.locked_until);
  if (!lockedDate) return false;
  return lockedDate.getTime() > Date.now();
}

const rateLimitBuckets = new Map();

function simpleRateLimiter({ keyPrefix, windowMs, maxHits }) {
  return (req, res, next) => {
    const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, windowStart: now };

    if (now - bucket.windowStart > windowMs) {
      bucket.count = 0;
      bucket.windowStart = now;
    }

    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);

    if (rateLimitBuckets.size > 5000) {
      for (const [bucketKey, value] of rateLimitBuckets.entries()) {
        if (now - value.windowStart > windowMs * 2) {
          rateLimitBuckets.delete(bucketKey);
        }
      }
    }

    if (bucket.count > maxHits) {
      return res.status(429).send("تم تجاوز عدد المحاولات. حاول مرة أخرى بعد قليل.");
    }

    next();
  };
}

function sameOriginCsrfGuard(req, res, next) {
  const method = String(req.method || "GET").toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return next();

  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  const host = req.headers.host || "";
  if (!host) return next();

  const isSameHost = (urlText) => {
    if (!urlText) return false;
    try {
      const url = new URL(urlText);
      return url.host === host;
    } catch (e) {
      return false;
    }
  };

  if (origin && !isSameHost(origin)) {
    return res.status(403).send("تم رفض الطلب (CSRF)");
  }
  if (!origin && referer && !isSameHost(referer)) {
    return res.status(403).send("تم رفض الطلب (CSRF)");
  }
  if (!origin && !referer && fetchSite && !["same-origin", "same-site", "none"].includes(fetchSite)) {
    return res.status(403).send("تم رفض الطلب (CSRF)");
  }

  next();
}

function effectiveSessionCookieAge(req) {
  if (req && req.session && req.session.cookie && typeof req.session.cookie.maxAge === "number") {
    return req.session.cookie.maxAge;
  }
  return 24 * 60 * 60 * 1000;
}

function passwordValidationError(password) {
  const text = String(password || "");
  if (text.length < 8) return "يجب أن تكون كلمة المرور 8 أحرف على الأقل";
  if (!/[A-Za-z]/.test(text)) return "يجب أن تحتوي كلمة المرور على حرف واحد على الأقل";
  if (!/[0-9]/.test(text)) return "يجب أن تحتوي كلمة المرور على رقم واحد على الأقل";
  return "";
}

function layoutForUser(title, content, req) {
  const user = req && req.session ? req.session.user : null;
  const opts = { user };
  if (user) {
    opts.unreadMessages = unreadMessagesCount(user.id);
    opts.unreadNotifications = unreadNotificationsCount(user.id);
  }
  return pageLayout(title, content, opts);
}

function escapeHtml(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function requireLogin(req, res, next) {
  if (!req.session.user) {
    return res.redirect("/login");
  }
  next();
}

function requireAdmin(req, res, next) {
  // الإدارة العليا فقط (مدير عام). تظل صارمة لحماية الإعدادات الجوهرية.
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).send("غير مسموح");
  }
  next();
}

// تسمح بالوصول للمدير + المشرف. تستخدم في الإدارة اليومية (إجازات، رسائل، تقارير عامة).
function requireManager(req, res, next) {
  if (!req.session.user || !isManagerOrAbove(req.session.user.role)) {
    return res.status(403).send("غير مسموح");
  }
  next();
}

// تسمح بالوصول للمدير + المشرف + المحاسب (للأمور المالية).
function requireAccountant(req, res, next) {
  if (!req.session.user || !isAccountantOrAbove(req.session.user.role)) {
    return res.status(403).send("غير مسموح");
  }
  next();
}

// أداة عامة لتمرير قائمة أدوار مسموح بها.
function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.session.user || !roles.includes(req.session.user.role)) {
      return res.status(403).send("غير مسموح");
    }
    next();
  };
}

// ============ توقيع روابط الموافقة على الإجازة من الإيميل ============
function signLeaveAction(leaveId, action) {
  const data = `leave:${leaveId}:${action}`;
  return crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("hex").slice(0, 24);
}
function verifyLeaveAction(leaveId, action, token) {
  const expected = signLeaveAction(leaveId, action);
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(String(token || ""));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_e) {
    return false;
  }
}
function buildPublicUrl(req, pathPart) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL + pathPart;
  const proto = (req && req.headers && req.headers["x-forwarded-proto"]) || (req && req.protocol) || "http";
  const host = (req && req.headers && req.headers.host) || `${HOST}:${PORT}`;
  return `${proto}://${host}${pathPart}`;
}


function getUserReportPermissions(userId) {
  const map = {};
  for (const def of REPORT_DEFINITIONS) map[def.key] = 0;

  const rows = db
    .prepare("SELECT report_key, can_view FROM report_permissions WHERE user_id = ?")
    .all(userId);

  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(map, row.report_key)) {
      map[row.report_key] = Number(row.can_view) ? 1 : 0;
    }
  }

  return map;
}

function canUserViewReport(userId, reportKey) {
  const row = db
    .prepare("SELECT can_view FROM report_permissions WHERE user_id = ? AND report_key = ?")
    .get(userId, reportKey);

  return !!(row && Number(row.can_view) === 1);
}

function requireReportAccess(reportKey) {
  return (req, res, next) => {
    if (!req.session.user) return res.redirect("/login");
    if (req.session.user.role === "admin") return next();

    if (
      req.session.user.role === "employee" &&
      canUserViewReport(req.session.user.id, reportKey)
    ) {
      return next();
    }

    return res.status(403).send("غير مسموح لك الوصول لهذا التقرير");
  };
}
function pageLayout(title, content, opts = {}) {
  const user = opts.user || null;
  const unreadMessages = opts.unreadMessages || 0;
  const unreadNotifications = opts.unreadNotifications || 0;
  return `
  <!DOCTYPE html>
  <html lang="ar" dir="rtl">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet">
    <link rel="icon" type="image/png" href="/static/logo.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content="#06264a" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="الحضور" />
    <link rel="apple-touch-icon" href="/static/logo.png" />
    <script>
      // تطبيق الوضع الليلي مبكرًا قبل عرض الصفحة لمنع الوميض
      (function () {
        try {
          var t = localStorage.getItem("theme");
          if (!t) t = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
          document.documentElement.setAttribute("data-theme", t);
        } catch (_e) {}
      })();
    </script>
    <title>${escapeHtml(title)} — ${COMPANY_NAME}</title>
    <style>
      * { box-sizing: border-box; }
      :root {
        --bg-grad-1: #f1f5f9;
        --bg-grad-2: #dbe5ee;
        --surface: #ffffff;
        --surface-2: #f8fafc;
        --surface-3: #f1f5f9;
        --border: #dbe5ee;
        --text: #092442;
        --text-2: #06264a;
        --muted: #475569;
        --primary: #06264a;
        --primary-2: #031b35;
        --accent: #14b8a6;
        --accent-2: #0ea5a4;
        --link: #0ea5a4;
        --header-grad-1: #06264a;
        --header-grad-2: #031b35;
        --error-bg: #fee2e2;
        --error-fg: #b91c1c;
        --success-bg: #dcfce7;
        --success-fg: #15803d;
        --shadow: 0 4px 18px rgba(6,38,74,0.10);
        --shadow-strong: 0 8px 20px rgba(0,0,0,0.15);
        --th-bg: #f1f5f9;
      }
      [data-theme="dark"] {
        --bg-grad-1: #0b1220;
        --bg-grad-2: #060a14;
        --surface: #111827;
        --surface-2: #0f1626;
        --surface-3: #1a2436;
        --border: #1f2a3d;
        --text: #e5e7eb;
        --text-2: #cbd5e1;
        --muted: #94a3b8;
        --primary: #14b8a6;
        --primary-2: #0d9488;
        --accent: #14b8a6;
        --accent-2: #2dd4bf;
        --link: #2dd4bf;
        --header-grad-1: #0b1220;
        --header-grad-2: #060a14;
        --error-bg: #3b0d10;
        --error-fg: #fca5a5;
        --success-bg: #052e1a;
        --success-fg: #86efac;
        --shadow: 0 4px 18px rgba(0,0,0,0.45);
        --shadow-strong: 0 8px 22px rgba(0,0,0,0.55);
        --th-bg: #1a2436;
      }
      body {
        font-family: "Tajawal", "Segoe UI", Arial, sans-serif;
        background: linear-gradient(180deg, var(--bg-grad-1) 0%, var(--bg-grad-2) 100%);
        margin: 0;
        padding: 0;
        min-height: 100vh;
        color: var(--text);
      }
      .page-header {
        background: linear-gradient(180deg, #06264a, #031b35);
        border-bottom: 2px solid #14b8a6;
        padding: 14px 30px;
        box-shadow: 0 2px 8px rgba(6,38,74,0.25);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        flex-wrap: wrap;
      }
      .company-brand {
        display: flex;
        align-items: center;
        gap: 14px;
      }
      .company-brand img {
        width: 60px;
        height: 60px;
        object-fit: contain;
        border-radius: 8px;
        background: white;
        padding: 4px;
      }
      .company-brand .name {
        font-size: 20px;
        font-weight: bold;
        color: #ffffff;
        margin: 0;
      }
      .company-brand .tagline {
        font-size: 12px;
        color: #2dd4bf;
        margin: 0;
      }
      .header-right {
        display: flex;
        align-items: center;
        gap: 12px;
        font-size: 14px;
        color: #ffffff;
      }
      .header-right a {
        color: #ffffff;
      }
      .msg-badge {
        background: #dc2626;
        color: white;
        padding: 2px 8px;
        border-radius: 12px;
        font-size: 12px;
        margin-right: 4px;
      }
      .main-wrapper {
        padding: 25px 20px 60px;
      }
      .container {
        max-width: 1100px;
        margin: auto;
        background: white;
        padding: 25px;
        border-radius: 14px;
        box-shadow: 0 4px 18px rgba(6,38,74,0.10);
      }
      h1, h2 { color: #092442; }
      h2 { border-bottom: 2px solid #dbe5ee; padding-bottom: 6px; }
      input, button, select, textarea {
        padding: 10px;
        margin: 6px 0;
        width: 100%;
        box-sizing: border-box;
        font-family: inherit;
      }
      input, select, textarea {
        border: 1px solid #14b8a6;
        border-radius: 6px;
        font-size: 14px;
      }
      input:focus, select:focus, textarea:focus {
        outline: none;
        border-color: #06264a;
        box-shadow: 0 0 0 3px rgba(20,184,166,0.2);
      }
      button {
        background: #06264a;
        color: white;
        border: none;
        cursor: pointer;
        border-radius: 6px;
        font-size: 15px;
        font-weight: bold;
        transition: background 0.15s;
      }
      button:hover { background: #031b35; }
      table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 15px;
      }
      th, td {
        border: 1px solid #dbe5ee;
        padding: 10px;
        text-align: center;
      }
      th {
        background: #f1f5f9;
        color: #092442;
      }
      tr:hover td { background: #f8fafc; }
      .top {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        align-items: center;
        flex-wrap: wrap;
      }
      a { color: #0ea5a4; text-decoration: none; font-weight: 600; }
      a:hover { text-decoration: underline; }
      .card {
        background: #f1f5f9;
        padding: 15px;
        border-radius: 10px;
        margin: 10px 0;
        border: 1px solid #dbe5ee;
      }
      .danger { background: #dc2626; }
      .danger:hover { background: #991b1b; }
      .success { background: #14b8a6; }
      .success:hover { background: #0ea5a4; }
      label {
        display: block;
        margin-top: 10px;
        color: #092442;
        font-weight: bold;
        font-size: 14px;
      }
      .error {
        background: #fee2e2;
        color: #b91c1c;
        padding: 12px;
        border-radius: 6px;
        margin: 10px 0;
      }
      .page-footer {
        text-align: center;
        padding: 20px;
        color: #06264a;
        font-size: 13px;
        border-top: 1px solid #dbe5ee;
        margin-top: 40px;
      }
      .page-footer b { color: #092442; }
      .print-btn {
        position: fixed;
        bottom: 20px;
        left: 20px;
        width: auto;
        padding: 12px 18px;
        border-radius: 999px;
        background: #16a34a;
        color: white;
        border: none;
        font-weight: bold;
        box-shadow: 0 4px 14px rgba(0,0,0,0.18);
        z-index: 9999;
      }
      .print-title {
        display: none;
      }
      .dashboard-shell {
        display: grid;
        gap: 18px;
      }
      .dashboard-toolbar {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 16px;
        flex-wrap: wrap;
      }
      .dashboard-title {
        margin: 0;
        color: #092442;
      }
      .dashboard-subtitle {
        margin: 6px 0 0;
        color: #06264a;
        font-size: 13px;
      }
      .toolbar-actions {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .menu-card {
        position: absolute;
        z-index: 999;
        background: white;
        border: 1px solid #dbe5ee;
        border-radius: 12px;
        box-shadow: 0 8px 20px rgba(0,0,0,0.15);
        padding: 10px;
        min-width: 230px;
        margin-top: 8px;
      }
      .surface {
        background: #f8fafc;
        border: 1px solid #dbe5ee;
        border-radius: 14px;
        padding: 18px;
      }
      .surface-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }
      .surface-title {
        margin: 0;
        font-size: 20px;
        color: #092442;
      }
      .surface-note {
        color: #06264a;
        font-size: 13px;
      }
      .stat-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
        gap: 12px;
      }
      .stat-card {
        background: linear-gradient(180deg, #f8fafc 0%, #e6eef6 100%);
        border: 1px solid #cdd9e6;
        border-radius: 14px;
        padding: 16px;
      }
      .stat-label {
        color: #06264a;
        font-size: 13px;
        margin-bottom: 8px;
      }
      .stat-value {
        color: #092442;
        font-size: 28px;
        font-weight: bold;
        line-height: 1;
      }
      .stat-meta {
        color: #64748b;
        font-size: 12px;
        margin-top: 8px;
      }
      .quick-links {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 12px;
      }
      .quick-link {
        display: block;
        background: #f1f5f9;
        border: 1px solid #dbe5ee;
        border-radius: 12px;
        padding: 14px;
        color: #092442;
      }
      .quick-link-title {
        display: block;
        font-weight: bold;
        margin-bottom: 6px;
      }
      .quick-link-note {
        display: block;
        color: #06264a;
        font-size: 13px;
        font-weight: normal;
      }
      .split-layout {
        display: grid;
        grid-template-columns: minmax(0, 1.3fr) minmax(320px, 0.9fr);
        gap: 18px;
      }
      .stack-layout {
        display: grid;
        gap: 18px;
      }
      .form-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 12px;
        align-items: end;
      }
      .table-wrap,
      .report-table-wrap {
        overflow-x: auto;
        border: 1px solid #dbe5ee;
        border-radius: 12px;
        background: white;
      }
      .table-wrap table,
      .report-table-wrap table {
        margin-top: 0;
      }
      .actions-row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        justify-content: center;
      }
      .inline-form {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        margin: 0;
      }
      .inline-form input,
      .inline-form select,
      .inline-form button {
        width: auto;
        margin: 0;
      }
      .inline-form input[type="number"] {
        min-width: 84px;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: bold;
        white-space: nowrap;
      }
      .pill-neutral {
        background: #f1f5f9;
        color: #475569;
      }
      .pill-success {
        background: #dcfce7;
        color: #15803d;
      }
      .pill-warning {
        background: #fef3c7;
        color: #a16207;
      }
      .pill-danger {
        background: #fee2e2;
        color: #b91c1c;
      }
      .muted {
        color: #64748b;
        font-size: 13px;
      }
      .report-shell {
        display: grid;
        gap: 16px;
      }
      .report-sheet {
        background: #f8fafc;
        border: 1px solid #dbe5ee;
        border-radius: 14px;
        padding: 18px;
      }
      .report-meta {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 12px;
      }
      .report-meta-item {
        background: #f1f5f9;
        border: 1px solid #dbe5ee;
        border-radius: 12px;
        padding: 12px;
      }
      .report-meta-label {
        color: #06264a;
        font-size: 12px;
        margin-bottom: 6px;
      }
      .report-meta-value {
        color: #092442;
        font-size: 18px;
        font-weight: bold;
      }
      .employee-report-block {
        margin-top: 16px;
      }
      @media (max-width: 960px) {
        .split-layout {
          grid-template-columns: 1fr;
        }
      }
      @media (max-width: 720px) {
        .dashboard-toolbar,
        .surface-header {
          align-items: stretch;
        }
        .page-header {
          padding: 12px 14px;
          gap: 10px;
        }
        .company-brand img {
          width: 50px;
          height: 50px;
        }
        .company-brand .name {
          font-size: 17px;
        }
        .company-brand .tagline {
          font-size: 11px;
        }
        .main-wrapper {
          padding: 14px 10px 36px;
        }
        .container {
          padding: 14px;
          border-radius: 12px;
        }
        .toolbar-actions {
          width: 100%;
        }
        .toolbar-actions > * {
          flex: 1 1 auto;
        }
        .quick-links,
        .stat-grid,
        .form-grid,
        .report-meta {
          grid-template-columns: 1fr;
        }
        .top {
          align-items: stretch;
        }
        .top > * {
          width: 100%;
        }
      }
      @media (max-width: 560px) {
        h1 {
          font-size: 21px;
        }
        h2 {
          font-size: 18px;
        }
        .header-right {
          width: 100%;
          justify-content: space-between;
          font-size: 13px;
        }
        input,
        button,
        select,
        textarea {
          font-size: 16px;
          min-height: 44px;
        }
        th,
        td {
          padding: 8px 6px;
          font-size: 12px;
        }
        .table-wrap,
        .report-table-wrap {
          border-radius: 10px;
        }
        .table-wrap table,
        .report-table-wrap table {
          min-width: 680px;
        }
        .actions-row {
          justify-content: flex-start;
        }
        .inline-form {
          width: 100%;
        }
        .inline-form input,
        .inline-form select,
        .inline-form button {
          width: 100%;
        }
        .print-btn {
          left: 12px;
          right: 12px;
          width: auto;
          text-align: center;
        }
      }
      @page {
        size: A4 landscape;
        margin: 12mm;
      }
      @media print {
        body {
          background: white !important;
          color: black !important;
        }
        .page-header,
        .page-footer,
        .no_print,
        .no-print,
        button,
        form,
        a[href="/logout"] {
          display: none !important;
        }
        .main-wrapper {
          padding: 0 !important;
        }
        .container {
          max-width: none !important;
          width: auto !important;
          box-shadow: none !important;
          border-radius: 0 !important;
          padding: 0 !important;
          background: white !important;
        }
        .print-title {
          display: block !important;
          text-align: center;
          margin: 0 0 14px !important;
          font-size: 20px;
          font-weight: bold;
        }
        .printable-report {
          max-width: 100% !important;
          width: 100% !important;
          margin: 0 auto !important;
        }
        .report-sheet,
        .surface,
        .stat-card,
        .report-meta-item,
        .quick-link {
          box-shadow: none !important;
          border-radius: 0 !important;
        }
        .report-sheet {
          border: none !important;
          padding: 0 !important;
          background: white !important;
        }
        .report-table-wrap,
        .table-wrap {
          overflow: visible !important;
          border: none !important;
          border-radius: 0 !important;
        }
        table {
          width: 100% !important;
          border-collapse: collapse !important;
          page-break-inside: auto;
          font-size: 10px !important;
          table-layout: fixed !important;
        }
        .report-meta {
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
        }
        th, td {
          border: 1px solid #999 !important;
          padding: 6px !important;
          color: black !important;
          white-space: normal !important;
          word-break: break-word !important;
        }
        th {
          background: #eee !important;
        }
        tr {
          page-break-inside: avoid;
        }
        h1, h2, h3 {
          color: black !important;
        }
      }
    
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }

      /* ============ تطبيقات الوضع الليلي على العناصر ذات الألوان الثابتة ============ */
      [data-theme="dark"] body { color: var(--text); }
      [data-theme="dark"] .container { background: var(--surface); box-shadow: var(--shadow); }
      [data-theme="dark"] h1, [data-theme="dark"] h2, [data-theme="dark"] h3, [data-theme="dark"] h4 { color: var(--text); }
      [data-theme="dark"] h2 { border-bottom-color: var(--border); }
      [data-theme="dark"] label { color: var(--text-2); }
      [data-theme="dark"] input,
      [data-theme="dark"] select,
      [data-theme="dark"] textarea {
        background: var(--surface-3);
        color: var(--text);
        border-color: var(--accent);
      }
      [data-theme="dark"] input::placeholder,
      [data-theme="dark"] textarea::placeholder { color: var(--muted); }
      [data-theme="dark"] th { background: var(--th-bg); color: var(--text); }
      [data-theme="dark"] td { background: transparent; color: var(--text); }
      [data-theme="dark"] th, [data-theme="dark"] td { border-color: var(--border); }
      [data-theme="dark"] tr:hover td { background: var(--surface-3); }
      [data-theme="dark"] .card,
      [data-theme="dark"] .surface { background: var(--surface-2); border-color: var(--border); color: var(--text); }
      [data-theme="dark"] .menu-card { background: var(--surface); border-color: var(--border); }
      [data-theme="dark"] a { color: var(--link); }
      [data-theme="dark"] .page-footer { color: var(--text-2); border-top-color: var(--border); }
      [data-theme="dark"] .page-footer b { color: var(--text); }
      [data-theme="dark"] button { background: var(--primary); color: #fff; }
      [data-theme="dark"] button:hover { background: var(--primary-2); }
      [data-theme="dark"] .error { background: var(--error-bg); color: var(--error-fg); }

      /* زر تبديل الثيم */
      .theme-toggle {
        background: rgba(255,255,255,0.12);
        border: 1px solid rgba(255,255,255,0.25);
        color: #fff;
        padding: 6px 12px;
        border-radius: 999px;
        font-size: 14px;
        cursor: pointer;
        width: auto;
        margin: 0;
        font-weight: 600;
      }
      .theme-toggle:hover { background: rgba(255,255,255,0.22); }

      /* زر تثبيت التطبيق (PWA) */
      .pwa-install-btn {
        background: #14b8a6;
        border: none;
        color: #fff;
        padding: 6px 12px;
        border-radius: 999px;
        font-size: 13px;
        cursor: pointer;
        width: auto;
        margin: 0;
        font-weight: 700;
        display: none;
      }
      .pwa-install-btn:hover { background: #0d9488; }
    </style>
  </head>
  <body>
    <a class="skip-link" href="#app-main">تجاوز إلى المحتوى</a>
    
    
    
    <div class="page-header">
      <div class="company-brand">
        <img src="/static/logo.png" alt="شعار الشركة" data-testid="company-logo" />
        <div>
          <p class="name" data-testid="company-name">${COMPANY_NAME}</p>
          <p class="tagline">${COMPANY_TAGLINE}</p>
        </div>
      </div>
      <div class="header-right">
        <button type="button" class="pwa-install-btn" id="pwaInstallBtn" data-testid="pwa-install-btn" title="تثبيت التطبيق على جهازك">📲 ثبّت التطبيق</button>
        <button type="button" class="theme-toggle" id="themeToggleBtn" data-testid="theme-toggle" aria-label="تبديل الوضع الليلي/النهاري">
          <span id="themeToggleIcon">🌙</span> <span id="themeToggleLabel">ليلي</span>
        </button>
        ${
          user
            ? `<span>مرحبًا، <b>${escapeHtml(user.name)}</b></span>
               <a href="/notifications" data-testid="notifications-link">🔔 التنبيهات${unreadNotifications > 0 ? ` <span class="msg-badge" style="background:#0ea5a4">${unreadNotifications}</span>` : ""}</a>
               ${unreadMessages > 0 ? `<span class="msg-badge" data-testid="unread-msg-badge">${unreadMessages}</span>` : ""}
               <a href="${user.role === "admin" ? "/admin/messages" : "/messages"}" data-testid="messages-link">💬 المراسلات</a>
               <a href="/logout">خروج</a>`
            : ""
        }
      </div>
    </div>
    <div class="main-wrapper" id="app-main">
      <div class="container">
        ${content}
      </div>
    </div>
    <div class="page-footer">
      <div>© ${new Date().getFullYear()} <b>${COMPANY_NAME}</b> — جميع الحقوق محفوظة</div>
      <div style="margin-top:6px;font-size:12px" data-testid="developer-credit">تصميم وبرمجة: <b>${DEVELOPER_NAME}</b></div>
    </div>
    <script>
      function getLocalDateTimeParts() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const date =
          d.getFullYear() +
          "-" +
          pad(d.getMonth() + 1) +
          "-" +
          pad(d.getDate());
        const dateTime =
          date +
          "T" +
          pad(d.getHours()) +
          ":" +
          pad(d.getMinutes()) +
          ":" +
          pad(d.getSeconds());

        return {
          date,
          dateTime,
          tzOffset: String(-d.getTimezoneOffset())
        };
      }

      function fillClientTime(form) {
        const parts = getLocalDateTimeParts();
        const timeInput = form.querySelector('input[name="client_time"]');
        const dateInput = form.querySelector('input[name="client_date"]');
        const tzInput = form.querySelector('input[name="client_tz_offset"]');

        if (timeInput) timeInput.value = parts.dateTime;
        if (dateInput) dateInput.value = parts.date;
        if (tzInput) tzInput.value = parts.tzOffset;
        return true;
      }

      (function () {
        var printablePages = ["/admin/salary-report", "/admin/attendance-report"];

        if (printablePages.includes(window.location.pathname)) {
          var title = document.createElement("div");
          title.className = "print-title";
          title.textContent = document.title || "تقرير";

          var container = document.querySelector(".container");
          if (container) {
            container.insertBefore(title, container.firstChild);
          }

          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "print-btn no-print";
          btn.textContent = "🖨️ طباعة التقرير";
          btn.onclick = function () {
            window.print();
          };

          document.body.appendChild(btn);
        }
      })();

      // ============ زر تبديل الوضع الليلي ============
      (function () {
        var btn = document.getElementById("themeToggleBtn");
        if (!btn) return;
        var iconEl = document.getElementById("themeToggleIcon");
        var labelEl = document.getElementById("themeToggleLabel");
        var meta = document.querySelector('meta[name="theme-color"]');

        function applyVisual(t) {
          if (iconEl) iconEl.textContent = t === "dark" ? "☀️" : "🌙";
          if (labelEl) labelEl.textContent = t === "dark" ? "نهاري" : "ليلي";
          if (meta) meta.setAttribute("content", t === "dark" ? "#0b1220" : "#06264a");
        }

        var current = document.documentElement.getAttribute("data-theme") || "light";
        applyVisual(current);

        btn.addEventListener("click", function () {
          var cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
          var next = cur === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          try { localStorage.setItem("theme", next); } catch (_e) {}
          applyVisual(next);
        });
      })();

      // ============ تثبيت التطبيق (PWA) + تسجيل service worker ============
      (function () {
        if ("serviceWorker" in navigator) {
          window.addEventListener("load", function () {
            navigator.serviceWorker.register("/sw.js").catch(function (err) {
              console.log("SW register failed:", err && err.message);
            });
          });
        }

        var deferredPrompt = null;
        var installBtn = document.getElementById("pwaInstallBtn");

        window.addEventListener("beforeinstallprompt", function (e) {
          e.preventDefault();
          deferredPrompt = e;
          if (installBtn) installBtn.style.display = "inline-block";
        });

        if (installBtn) {
          installBtn.addEventListener("click", function () {
            if (!deferredPrompt) return;
            deferredPrompt.prompt();
            deferredPrompt.userChoice.finally(function () {
              deferredPrompt = null;
              installBtn.style.display = "none";
            });
          });
        }

        window.addEventListener("appinstalled", function () {
          if (installBtn) installBtn.style.display = "none";
        });
      })();
    </script>
  </body>
  </html>
  `;
}

if (IS_PROD) {
  app.set("trust proxy", 1);
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "geolocation=(self)");
  next();
});

app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));
app.use("/static", express.static(path.join(__dirname, "public")));

// ============ PWA: manifest + service worker ============
app.get("/manifest.webmanifest", (_req, res) => {
  res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(JSON.stringify({
    name: COMPANY_NAME + " — نظام الحضور",
    short_name: "الحضور",
    description: "نظام إدارة الحضور والرواتب لـ " + COMPANY_NAME,
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#06264a",
    theme_color: "#06264a",
    lang: "ar",
    dir: "rtl",
    icons: [
      { src: "/static/logo.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/static/logo.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  }));
});

app.get("/sw.js", (_req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Service-Worker-Allowed", "/");
  res.send(`
const CACHE_NAME = "attendance-app-v1";
const OFFLINE_ASSETS = ["/static/logo.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(OFFLINE_ASSETS).catch(() => null))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // الأصول الثابتة: cache-first
  if (url.pathname.startsWith("/static/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => null);
        return res;
      }).catch(() => cached))
    );
    return;
  }

  // باقي الطلبات: network-first مع fallback من الكاش
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok && req.headers.get("accept")?.includes("text/html")) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => null);
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
`);
});
app.use(
  session({
    name: "attendance.sid",
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: IS_PROD,
      sameSite: "lax",
      maxAge: 24 * 60 * 60 * 1000,
    },
  })
);

app.use(sameOriginCsrfGuard);

const adminPostLimiter = simpleRateLimiter({
  keyPrefix: "admin-post",
  windowMs: 60 * 1000,
  maxHits: 120,
});
const loginPostLimiter = simpleRateLimiter({
  keyPrefix: "login-post",
  windowMs: 60 * 1000,
  maxHits: 25,
});
const messageSendLimiter = simpleRateLimiter({
  keyPrefix: "msg-send",
  windowMs: 60 * 1000,
  maxHits: 30,
});

app.use((req, res, next) => {
  if (req.method === "POST" && req.path.startsWith("/admin/")) {
    return adminPostLimiter(req, res, next);
  }
  next();
});

app.use((req, res, next) => {
  if (req.method === "POST" && req.path === "/messages/send") {
    return messageSendLimiter(req, res, next);
  }
  next();
});

app.use((req, res, next) => {
  if (req.method === "POST" && (req.path === "/admin-otp" || req.path === "/admin-otp/resend")) {
    return loginPostLimiter(req, res, next);
  }
  next();
});

app.use((req, res, next) => {
  const actor = req.session && req.session.user;
  if (req.method === "POST" && req.path.startsWith("/admin/") && actor && actor.role === "admin") {
    const rawPath = req.path;
    const bodySnapshot = sanitizeAuditData(req.body || {});
    const querySnapshot = sanitizeAuditData(req.query || {});
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        writeAuditLog(
          req,
          `admin:${rawPath}`,
          "route",
          rawPath,
          {
            statusCode: res.statusCode,
            body: bodySnapshot,
            query: querySnapshot,
          }
        );
      }
    });
  }
  next();
});

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'manager', 'accountant', 'employee'))
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  check_in TEXT,
  check_out TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id),
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id),
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS salary_raise_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  current_salary REAL NOT NULL,
  requested_salary REAL NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(from_user_id) REFERENCES users(id),
  FOREIGN KEY(to_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS advances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  reason TEXT,
  type TEXT NOT NULL CHECK(type IN ('requested','granted')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  deduction_month TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS report_permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  report_key TEXT NOT NULL,
  can_view INTEGER NOT NULL DEFAULT 0 CHECK(can_view IN (0,1)),
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, report_key),
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

{
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "email")) {
    db.exec("ALTER TABLE users ADD COLUMN email TEXT");
  }
}

// ترقية CHECK constraint ليسمح بأدوار متعددة (admin/manager/accountant/employee)
{
  const tableInfo = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")
    .get();
  const hasNewRoles =
    tableInfo &&
    tableInfo.sql &&
    tableInfo.sql.includes("'manager'") &&
    tableInfo.sql.includes("'accountant'");

  if (!hasNewRoles) {
    const userColsForMigrate = db.prepare("PRAGMA table_info(users)").all();
    const hasEmail = userColsForMigrate.some((c) => c.name === "email");
    const hasSalary = userColsForMigrate.some((c) => c.name === "salary");
    const hasAbsenceStart = userColsForMigrate.some((c) => c.name === "absence_start_date");
    const hasAbsenceFree = userColsForMigrate.some((c) => c.name === "absence_free_days");

    db.exec("BEGIN");
    try {
      const extraCols = [];
      if (hasEmail) extraCols.push("email TEXT");
      if (hasSalary) extraCols.push("salary REAL NOT NULL DEFAULT 0");
      if (hasAbsenceStart) extraCols.push("absence_start_date TEXT");
      if (hasAbsenceFree) extraCols.push("absence_free_days INTEGER NOT NULL DEFAULT 0");

      const extraColsSql = extraCols.length ? "," + extraCols.join(",") : "";

      db.exec(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          username TEXT UNIQUE NOT NULL,
          password TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'manager', 'accountant', 'employee'))
          ${extraColsSql}
        )
      `);

      const colNames = ["id", "name", "username", "password", "role"];
      if (hasEmail) colNames.push("email");
      if (hasSalary) colNames.push("salary");
      if (hasAbsenceStart) colNames.push("absence_start_date");
      if (hasAbsenceFree) colNames.push("absence_free_days");

      db.exec(
        `INSERT INTO users_new (${colNames.join(",")}) SELECT ${colNames.join(",")} FROM users`
      );
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users_new RENAME TO users");
      db.exec("COMMIT");
      console.log("[MIGRATION] Users table CHECK constraint upgraded to support multi-roles");
    } catch (e) {
      db.exec("ROLLBACK");
      console.error("[MIGRATION ERROR] users role check:", e.message);
    }
  }
}

const userCols = db.prepare("PRAGMA table_info(users)").all();
if (!userCols.some((c) => c.name === "salary")) {
  db.exec("ALTER TABLE users ADD COLUMN salary REAL NOT NULL DEFAULT 0");
}
if (!userCols.some((c) => c.name === "absence_start_date")) {
  db.exec("ALTER TABLE users ADD COLUMN absence_start_date TEXT");
}
if (!userCols.some((c) => c.name === "absence_free_days")) {
  db.exec("ALTER TABLE users ADD COLUMN absence_free_days INTEGER NOT NULL DEFAULT 0");
}

{
  const absenceStartDate = todayLocalYMD();
  db.prepare(`
    UPDATE users
    SET absence_start_date = ?
    WHERE role = 'employee'
      AND (absence_start_date IS NULL OR TRIM(absence_start_date) = '')
  `).run(absenceStartDate);
}

const leaveCols = db.prepare("PRAGMA table_info(leave_requests)").all();
if (!leaveCols.some((c) => c.name === "type")) {
  db.exec("ALTER TABLE leave_requests ADD COLUMN type TEXT NOT NULL DEFAULT 'full_day'");
}

db.exec(`
CREATE TABLE IF NOT EXISTS salary_email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  month TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(user_id, month)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS no_checkin_email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(user_id, date)
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS trendyol_product_costs (
  product_key TEXT PRIMARY KEY,
  product_name TEXT,
  cost REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS second_store_product_costs (
  product_key TEXT PRIMARY KEY,
  product_name TEXT,
  cost REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS trendyol_loss_email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  order_date TEXT,
  loss_value REAL NOT NULL,
  recipient_email TEXT NOT NULL,
  sent_at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS trendyol_daily_sales_report_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_date TEXT NOT NULL UNIQUE,
  sent_at TEXT NOT NULL,
  recipients TEXT
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS second_store_loss_email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  order_date TEXT,
  loss_value REAL NOT NULL,
  recipient_email TEXT NOT NULL,
  sent_at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS second_store_daily_sales_report_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_date TEXT NOT NULL UNIQUE,
  sent_at TEXT NOT NULL,
  recipients TEXT
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS combined_daily_report_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_date TEXT NOT NULL UNIQUE,
  sent_at TEXT NOT NULL,
  recipients TEXT
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS login_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  name TEXT,
  username TEXT,
  role TEXT,
  logged_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS verification_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('email_change','password_change')),
  pending_value TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','used','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  cost REAL NOT NULL,
  created_at TEXT NOT NULL
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS login_security (
  username TEXT PRIMARY KEY,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_failed_at TEXT
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS admin_login_otp (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','used','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER,
  actor_name TEXT,
  actor_username TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details_json TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT,
  type TEXT NOT NULL DEFAULT 'info',
  link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0,1)),
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

// سجلات تنبيهات هبوط المبيعات (متجر/تاريخ — لمنع التكرار في نفس اليوم)
db.exec(`
CREATE TABLE IF NOT EXISTS sales_drop_alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_key TEXT NOT NULL,
  date TEXT NOT NULL,
  today_sales REAL NOT NULL,
  avg_sales REAL NOT NULL,
  drop_pct REAL NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(store_key, date)
);
`);

// سجلات إيميل ملخص الراتب المتوقع قبل نهاية الشهر
db.exec(`
CREATE TABLE IF NOT EXISTS payroll_preview_email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  month TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(user_id, month)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS payroll_month_locks (
  month TEXT PRIMARY KEY,
  closed_at TEXT NOT NULL,
  closed_by_user_id INTEGER,
  note TEXT,
  FOREIGN KEY(closed_by_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS monthly_sales_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL,
  store_key TEXT NOT NULL,
  target_amount REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(year, month, store_key)
);

CREATE TABLE IF NOT EXISTS salary_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  month TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('bonus','deduction')),
  amount REAL NOT NULL,
  reason TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_by_user_id INTEGER,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  total_amount REAL NOT NULL,
  installments_count INTEGER NOT NULL,
  monthly_installment REAL NOT NULL,
  start_month TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','cancelled')),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_by_user_id INTEGER,
  FOREIGN KEY(user_id) REFERENCES users(id)
);
`);

function getAdminRecipients() {
  const recipients = new Set();
  if (ADMIN_EMAIL) recipients.add(ADMIN_EMAIL);
  const admins = db
    .prepare("SELECT email FROM users WHERE role = 'admin' AND email IS NOT NULL AND TRIM(email) != ''")
    .all();
  for (const a of admins) {
    if (a.email) recipients.add(a.email.trim());
  }
  return [...recipients];
}

function getAppSetting(key, fallbackValue = "") {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
  if (!row || row.value === null || row.value === undefined || row.value === "") {
    return fallbackValue;
  }
  return String(row.value);
}

function setAppSetting(key, value) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(key, value === null || value === undefined ? "" : String(value), new Date().toISOString());
}

function generateOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function createAdminLoginOtp(userId) {
  const code = generateOtpCode();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60000).toISOString();
  db.prepare("UPDATE admin_login_otp SET status = 'expired' WHERE user_id = ? AND status = 'pending'").run(userId);
  db.prepare(`
    INSERT INTO admin_login_otp (user_id, code, status, created_at, expires_at)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(userId, code, now.toISOString(), expiresAt);
  return code;
}

function verifyAdminLoginOtp(userId, code) {
  const row = db.prepare(`
    SELECT * FROM admin_login_otp
    WHERE user_id = ? AND code = ? AND status = 'pending'
    ORDER BY id DESC
    LIMIT 1
  `).get(userId, String(code || "").trim());

  if (!row) {
    return { ok: false, reason: "invalid" };
  }

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare("UPDATE admin_login_otp SET status = 'expired' WHERE id = ?").run(row.id);
    return { ok: false, reason: "expired" };
  }

  db.prepare("UPDATE admin_login_otp SET status = 'used' WHERE id = ?").run(row.id);
  return { ok: true };
}

function storeSyncCheckpointKey(storeKey) {
  return `${normalizeStoreKey(storeKey)}_last_sync_iso`;
}

function getStoreSyncRange(storeKey, nowDate = new Date()) {
  const key = normalizeStoreKey(storeKey);
  const lastIso = getAppSetting(storeSyncCheckpointKey(key), "");
  const now = new Date(nowDate);
  let startDate;

  if (lastIso) {
    const parsed = new Date(lastIso);
    if (!Number.isNaN(parsed.getTime())) {
      startDate = tyAddDays(parsed, -1);
    }
  }

  if (!startDate) {
    startDate = tyAddDays(now, -STORE_SYNC_LOOKBACK_DAYS);
  }

  return {
    startDate,
    endDate: now,
  };
}

function saveStoreSyncCheckpoint(storeKey, date = new Date()) {
  setAppSetting(storeSyncCheckpointKey(storeKey), new Date(date).toISOString());
}

async function runDbBackupIfDue(force = false) {
  const today = tyDateText(new Date());
  const lastBackupDate = getAppSetting("db_last_backup_date", "");
  if (!force && lastBackupDate === today) {
    return { ok: true, skipped: true, reason: "already_backed_up_today" };
  }

  const backupDir = path.join(dbDir, "backups");
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const now = new Date();
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const backupFile = path.join(backupDir, `attendance-auto-${stamp}.db`);
  await db.backup(backupFile);

  setAppSetting("db_last_backup_date", today);

  const files = fs
    .readdirSync(backupDir)
    .filter((name) => name.endsWith(".db"))
    .map((name) => {
      const fullPath = path.join(backupDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, mtime: stat.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  const keepCount = BACKUP_RETENTION_DAYS;
  for (const item of files.slice(keepCount)) {
    try {
      fs.unlinkSync(item.fullPath);
    } catch (e) {
      console.error("[BACKUP CLEANUP ERROR]", e.message);
    }
  }

  return { ok: true, skipped: false, backupFile };
}

function appendQueryFlag(url, key, value = "1") {
  const hasQuery = url.includes("?");
  const safeValue = encodeURIComponent(value);
  return `${url}${hasQuery ? "&" : "?"}${key}=${safeValue}`;
}

function normalizeStoreKey(value) {
  return value === "second" ? "second" : "trendyol";
}

function storeMeta(storeKey = "trendyol") {
  const key = normalizeStoreKey(storeKey);
  if (key === "second") {
    return {
      key,
      title: "المتجر الثاني",
      emoji: "🏬",
      salesPath: "/admin/second-store-sales",
      exportPath: "/admin/second-store-sales/export.csv",
      syncPath: "/admin/second-store-sync",
      reportKey: REPORT_KEYS.SECOND_STORE,
    };
  }

  return {
    key: "trendyol",
    title: "ترينديول",
    emoji: "🛒",
    salesPath: "/admin/trendyol-sales",
    exportPath: "/admin/trendyol-sales/export.csv",
    syncPath: "/admin/trendyol-sync",
    reportKey: REPORT_KEYS.TRENDYOL,
  };
}

function parseNotifyUserIds(rawValue) {
  if (rawValue === null || rawValue === undefined) return [];
  const text = String(rawValue).trim();
  if (!text) return [];

  const ids = text
    .split(",")
    .map((part) => parseInt(part.trim(), 10))
    .filter((id) => id && !Number.isNaN(id));

  return [...new Set(ids)];
}

function getStoreNotifySettingKeys(storeKey = "trendyol") {
  const key = normalizeStoreKey(storeKey);
  if (key === "second") {
    return {
      loss: SETTINGS_KEYS.SECOND_STORE_LOSS_NOTIFY_USER_IDS,
      daily: SETTINGS_KEYS.SECOND_STORE_DAILY_REPORT_NOTIFY_USER_IDS,
      lossLegacy: "",
      dailyLegacy: "",
    };
  }

  return {
    loss: SETTINGS_KEYS.TRENDYOL_LOSS_NOTIFY_USER_IDS,
    daily: SETTINGS_KEYS.TRENDYOL_DAILY_REPORT_NOTIFY_USER_IDS,
    lossLegacy: SETTINGS_KEYS.TRENDYOL_LOSS_NOTIFY_USER_ID_LEGACY,
    dailyLegacy: SETTINGS_KEYS.TRENDYOL_DAILY_REPORT_NOTIFY_USER_ID_LEGACY,
  };
}

function getNotifyEmployeesBySetting(settingKey, legacySettingKey = "") {
  let userIds = parseNotifyUserIds(getAppSetting(settingKey, ""));
  if (!userIds.length && legacySettingKey) {
    userIds = parseNotifyUserIds(getAppSetting(legacySettingKey, ""));
  }
  if (!userIds.length) return [];

  const placeholders = userIds.map(() => "?").join(",");
  const rows = db
    .prepare(`SELECT id, name, username, email, role FROM users WHERE id IN (${placeholders})`)
    .all(...userIds);
  const byId = new Map(rows.map((row) => [row.id, row]));

  const employees = [];
  for (const id of userIds) {
    const emp = byId.get(id);
    if (!emp || emp.role !== "employee") continue;
    const email = alertEmailOf(emp);
    if (!email) continue;
    employees.push({
      id: emp.id,
      name: emp.name || emp.username || "الموظف",
      username: emp.username || "",
      email,
    });
  }
  return employees;
}

function getStoreLossNotifyEmployees(storeKey = "trendyol") {
  const keys = getStoreNotifySettingKeys(storeKey);
  return getNotifyEmployeesBySetting(keys.loss, keys.lossLegacy);
}

function getStoreDailyReportNotifyEmployees(storeKey = "trendyol") {
  const keys = getStoreNotifySettingKeys(storeKey);
  return getNotifyEmployeesBySetting(keys.daily, keys.dailyLegacy);
}

function getRecipientsFromEmployees(employees) {
  return [...new Set((employees || []).map((emp) => (emp.email || "").trim()).filter(Boolean))];
}

function getStoreLossRecipients(storeKey = "trendyol") {
  const recipients = getRecipientsFromEmployees(getStoreLossNotifyEmployees(storeKey));
  return recipients.length ? recipients : getAdminRecipients();
}

function getStoreDailyReportRecipients(storeKey = "trendyol") {
  const recipients = getRecipientsFromEmployees(getStoreDailyReportNotifyEmployees(storeKey));
  return recipients.length ? recipients : getAdminRecipients();
}

function getTrendyolLossRecipients() {
  return getStoreLossRecipients("trendyol");
}

function getTrendyolDailyReportRecipients() {
  return getStoreDailyReportRecipients("trendyol");
}
function generateVerificationCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function createVerificationCode(userId, purpose, pendingValue) {
  const code = generateVerificationCode();
  const now = new Date();
  const expires = new Date(now.getTime() + 15 * 60000);
  db.prepare(
    "UPDATE verification_codes SET status = 'expired' WHERE user_id = ? AND purpose = ? AND status = 'pending'"
  ).run(userId, purpose);
  db.prepare(`
    INSERT INTO verification_codes (user_id, code, purpose, pending_value, status, created_at, expires_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?)
  `).run(userId, code, purpose, pendingValue || null, now.toISOString(), expires.toISOString());
  return code;
}

function consumeVerificationCode(userId, purpose, code) {
  const row = db
    .prepare(
      "SELECT * FROM verification_codes WHERE user_id = ? AND purpose = ? AND code = ? AND status = 'pending' ORDER BY id DESC LIMIT 1"
    )
    .get(userId, purpose, String(code || "").trim());
  if (!row) return { ok: false, reason: "invalid" };
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare("UPDATE verification_codes SET status = 'expired' WHERE id = ?").run(row.id);
    return { ok: false, reason: "expired" };
  }
  db.prepare("UPDATE verification_codes SET status = 'used' WHERE id = ?").run(row.id);
  return { ok: true, row };
}

const adminExists = db.prepare("SELECT id FROM users WHERE username = ?").get("admin");
if (!adminExists) {
  if (IS_PROD) {
    console.error("[SECURITY] لا يوجد حساب مدير. في الإنتاج يجب إنشاء حساب المدير يدويًا عبر قاعدة البيانات.");
  } else {
    const fallbackPassword = process.env.DEFAULT_ADMIN_PASSWORD || "admin123";
    const hashedPassword = bcrypt.hashSync(fallbackPassword, 10);
    db.prepare(`
      INSERT INTO users (name, username, password, role)
      VALUES (?, ?, ?, ?)
    `).run("المدير الرئيسي", "admin", hashedPassword, "admin");

    console.log("Default admin created (development mode):");
    console.log("username: admin");
    console.log(`password: ${fallbackPassword}`);
  }
}

app.get("/test-email", requireAdmin, async (req, res) => {
  const result = await sendEmail({
    to: ADMIN_EMAIL,
    subject: "اختبار الإيميل من نظام الحضور",
    html: "<h2>تم إرسال الإيميل بنجاح ✅</h2><p>هذه رسالة اختبار فقط.</p>",
  });

  if (result.sent) {
    return res.send("تم إرسال الإيميل بنجاح ✅");
  }

  return res.status(500).send("فشل إرسال الإيميل ❌");
});

app.get("/", (req, res) => {
  if (!req.session.user) return res.redirect("/login");
  if (req.session.user.role === "admin") return res.redirect("/admin");
  return res.redirect("/employee");
});

app.get("/login", (req, res) => {
  const error = req.query.error
    ? `<div class="error" data-testid="login-error">اسم المستخدم أو كلمة المرور غير صحيحة</div>`
    : "";

  const locked = req.query.locked
    ? `<div class="error" data-testid="login-locked">تم قفل الحساب مؤقتًا بسبب محاولات دخول متكررة. حاول لاحقًا.</div>`
    : "";

  const changed = req.query.changed
    ? `<div class="error" data-testid="login-changed" style="background:#dcfce7;color:#15803d">تم تغيير كلمة المرور بنجاح. يرجى تسجيل الدخول بكلمة المرور الجديدة.</div>`
    : "";

  const employees = db.prepare("SELECT * FROM users WHERE role = 'employee'").all();
  let lowestAbsence = null;
  let mostHours = null;

  if (employees.length > 0) {
    const ranked = employees.map((emp) => ({
      emp,
      p: calculateMonthlyPayroll(
        emp.id,
        emp.salary,
        currentMonth(),
        emp.absence_start_date,
        emp.absence_free_days
      ),
    }));
    const withAttendance = ranked.filter((r) => r.p.attendedDays > 0);
    if (withAttendance.length > 0) {
      lowestAbsence = [...withAttendance].sort((a, b) => {
        if (a.p.absentDays !== b.p.absentDays) return a.p.absentDays - b.p.absentDays;
        return b.p.totalWorkMinutes - a.p.totalWorkMinutes;
      })[0];
      mostHours = [...withAttendance].sort(
        (a, b) => b.p.totalWorkMinutes - a.p.totalWorkMinutes
      )[0];
    }
  }

  const honorRoll =
    lowestAbsence || mostHours
      ? `<div class="card" data-testid="honor-roll" style="background:linear-gradient(135deg,#fef3c7,#fde68a);border:2px solid #d4a574">
          <h3 style="margin:0 0 10px;color:#7c5e3c">🏆 موظفو شهر ${currentMonth()}</h3>
          ${
            lowestAbsence
              ? `<p style="margin:6px 0" data-testid="top-commitment">
                  <b>الأكثر التزامًا:</b> ${escapeHtml(lowestAbsence.emp.name)}
                  <span style="color:#475569;font-size:13px"> (غياب ${lowestAbsence.p.absentDays}، ساعات ${minutesToHoursText(lowestAbsence.p.totalWorkMinutes)})</span>
                </p>`
              : ""
          }
          ${
            mostHours
              ? `<p style="margin:6px 0" data-testid="top-hours">
                  <b>الأكثر ساعات عمل:</b> ${escapeHtml(mostHours.emp.name)}
                  <span style="color:#475569;font-size:13px"> (${minutesToHoursText(mostHours.p.totalWorkMinutes)}، حضور ${mostHours.p.attendedDays})</span>
                </p>`
              : ""
          }
        </div>`
      : "";

  res.send(
    pageLayout(
      "تسجيل الدخول",
      `
      <div style="text-align:center;margin-bottom:14px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <a href="/pricing" data-testid="pricing-link" style="display:inline-block;background:#14b8a6;color:white;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:12px;font-size:16px;box-shadow:0 6px 14px rgba(20,184,166,0.35)">💰 قائمة التسعير</a>
        <a href="/products" data-testid="products-link" style="display:inline-block;background:#06264a;color:#2dd4bf;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:12px;font-size:16px;border:2px solid #14b8a6;box-shadow:0 6px 14px rgba(6,38,74,0.35)">📦 الأصناف</a>
      </div>

      <div style="text-align:center;margin-bottom:20px">
        <img src="/static/logo.png" alt="شعار الشركة" style="max-width:200px;height:auto" />
        <h1 style="margin:10px 0;color:#7c5e3c">${COMPANY_NAME}</h1>
        <p style="color:#a8764a;margin:0">${COMPANY_TAGLINE}</p>
      </div>

      ${honorRoll}

      <h2>تسجيل الدخول</h2>
      ${error}
      ${locked}
      ${changed}
      <form method="POST" action="/login" data-testid="login-form">
        <label>اسم المستخدم</label>
        <input name="username" autocomplete="username" data-testid="login-username-input" required />

        <label>كلمة المرور</label>
        <input name="password" type="password" autocomplete="current-password" data-testid="login-password-input" required />
        <label style="display:flex;align-items:center;gap:8px;margin:12px 0;font-weight:normal">
          <input type="checkbox" name="remember" value="1" style="width:auto;margin:0" />
          تذكرني لمدة 30 يوم
        </label>
        <button type="submit" data-testid="login-submit-button">دخول</button>
      </form>
      `
    )
  );
});

app.get("/api/products", (req, res) => {
  const rows = db.prepare("SELECT id, name, cost FROM products ORDER BY name ASC").all();
  res.json(rows);
});

app.post("/products", requireLogin, (req, res) => {
  const name = String(req.body.name || "").trim();
  const cost = parseFloat(req.body.cost);
  if (!name || isNaN(cost) || cost < 0) {
    return res.redirect("/products?error=invalid");
  }
  try {
    db.prepare("INSERT INTO products (name, cost, created_at) VALUES (?, ?, ?)").run(
      name,
      cost,
      new Date().toISOString()
    );
    return res.redirect("/products?added=1");
  } catch (e) {
    if (String(e.message || "").includes("UNIQUE")) {
      return res.redirect("/products?error=duplicate");
    }
    return res.redirect("/products?error=server");
  }
});

app.post("/products/:id/delete", requireLogin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!isNaN(id)) {
    db.prepare("DELETE FROM products WHERE id = ?").run(id);
  }
  res.redirect("/products?deleted=1");
});

app.get("/products", (req, res) => {
  const products = db.prepare("SELECT id, name, cost, created_at FROM products ORDER BY name ASC").all();
  let alert = "";
  if (req.query.added) alert = `<div class="alert ok">✅ تمت إضافة الصنف بنجاح</div>`;
  else if (req.query.deleted) alert = `<div class="alert ok">🗑️ تم حذف الصنف</div>`;
  else if (req.query.error === "duplicate") alert = `<div class="alert err">⚠️ يوجد صنف بنفس الاسم</div>`;
  else if (req.query.error === "invalid") alert = `<div class="alert err">⚠️ بيانات غير صحيحة</div>`;
  else if (req.query.error === "server") alert = `<div class="alert err">⚠️ حدث خطأ في الخادم</div>`;

  const totalCost = products.reduce((s, p) => s + Number(p.cost || 0), 0);
  const avgCost = products.length > 0 ? totalCost / products.length : 0;

  const rows = products.length
    ? products
        .map(
          (p, idx) => `
        <tr>
          <td><span class="num-cell">${idx + 1}</span></td>
          <td><span class="prod-name">${escapeHtml(p.name)}</span></td>
          <td><span class="cost-pill">${formatMoney(p.cost)} ر.س</span></td>
          <td>
            <form method="POST" action="/products/${p.id}/delete" style="margin:0" onsubmit="return confirm('هل أنت متأكد من حذف الصنف &quot;${escapeHtml(p.name)}&quot;؟')">
              <button type="submit" class="del-btn">🗑️ حذف</button>
            </form>
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="4" style="text-align:center;color:#94a3b8;padding:30px">لا توجد أصناف بعد — أضف الصنف الأول من الأعلى</td></tr>`;

  res.send(`
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>إدارة الأصناف — ${COMPANY_NAME}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;900&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Tajawal', 'Segoe UI', sans-serif;
      background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%);
      min-height: 100vh; color: #1e293b; padding: 0;
    }
    .header {
      background: linear-gradient(135deg, #06264a 0%, #0f3a6e 100%);
      color: white; padding: 24px 0; box-shadow: 0 4px 16px rgba(6,38,74,0.18);
      margin-bottom: 24px;
    }
    .header-inner {
      max-width: 1100px; margin: 0 auto; padding: 0 18px;
      display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;
    }
    .header h1 { font-size: 26px; font-weight: 900; display: flex; align-items: center; gap: 10px; }
    .header-links { display: flex; gap: 8px; flex-wrap: wrap; }
    .header-links a {
      background: rgba(255,255,255,0.12); color: white; text-decoration: none; padding: 9px 16px;
      border-radius: 10px; font-weight: 700; font-size: 14px; border: 1px solid rgba(255,255,255,0.2);
      transition: all .2s;
    }
    .header-links a:hover { background: rgba(45,212,191,0.25); border-color: #2dd4bf; }
    .wrap { max-width: 1100px; margin: 0 auto; padding: 0 18px 60px; }
    .stats-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 14px; margin-bottom: 22px;
    }
    .stat {
      background: white; padding: 18px; border-radius: 14px;
      border-right: 4px solid var(--accent, #0f766e);
      box-shadow: 0 4px 14px rgba(15,23,42,0.06);
    }
    .stat .label { font-size: 13px; color: #64748b; margin-bottom: 6px; }
    .stat .value { font-size: 26px; font-weight: 900; color: #06264a; }
    .stat .meta { font-size: 12px; color: #94a3b8; margin-top: 4px; }
    .card {
      background: white; border-radius: 14px; padding: 22px; margin-bottom: 18px;
      box-shadow: 0 6px 18px rgba(15,23,42,0.07); border: 1px solid #e2e8f0;
    }
    .card h2 {
      font-size: 19px; color: #06264a; font-weight: 800; margin-bottom: 16px;
      display: flex; align-items: center; gap: 8px; padding-bottom: 12px; border-bottom: 2px solid #f1f5f9;
    }
    .form-row { display: grid; grid-template-columns: 2fr 1fr auto; gap: 12px; align-items: end; }
    @media (max-width: 600px) { .form-row { grid-template-columns: 1fr; } }
    label { font-size: 13px; color: #475569; font-weight: 700; display: block; margin-bottom: 6px; }
    input {
      width: 100%; padding: 12px 14px; border-radius: 10px; border: 1.5px solid #cbd5e1;
      background: #f8fafc; color: #0f172a; font-size: 15px; font-weight: 600;
      font-family: inherit; transition: all .15s;
    }
    input[type="number"] { text-align: center; direction: ltr; }
    input:focus {
      outline: none; border-color: #0f766e; background: white;
      box-shadow: 0 0 0 4px rgba(15,118,110,0.12);
    }
    button {
      padding: 12px 26px; border-radius: 10px; border: none;
      background: linear-gradient(135deg, #0f766e, #14b8a6); color: white;
      font-weight: 800; font-size: 15px; cursor: pointer; font-family: inherit;
      transition: transform .15s, box-shadow .2s;
      box-shadow: 0 4px 12px rgba(15,118,110,0.25);
    }
    button:hover { transform: translateY(-1px); box-shadow: 0 6px 16px rgba(15,118,110,0.35); }
    .del-btn {
      background: linear-gradient(135deg, #dc2626, #b91c1c) !important;
      padding: 7px 14px !important; font-size: 13px !important;
      box-shadow: 0 3px 8px rgba(220,38,38,0.25) !important;
    }
    .del-btn:hover { box-shadow: 0 5px 12px rgba(220,38,38,0.35) !important; }
    .alert {
      padding: 13px 16px; border-radius: 10px; font-weight: 700; text-align: center;
      margin-bottom: 16px; border-right: 4px solid;
    }
    .alert.ok { background: #dcfce7; color: #15803d; border-color: #15803d; }
    .alert.err { background: #fee2e2; color: #b91c1c; border-color: #b91c1c; }
    .table-wrap { overflow-x: auto; border-radius: 10px; border: 1px solid #e2e8f0; }
    table { width: 100%; border-collapse: collapse; background: white; }
    thead th {
      background: linear-gradient(135deg, #06264a, #0f3a6e); color: white; padding: 13px 12px;
      text-align: right; font-size: 14px; font-weight: 800;
    }
    thead th:first-child { width: 60px; text-align: center; }
    thead th:last-child { width: 110px; }
    tbody td { padding: 13px 12px; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
    tbody tr:hover td { background: #f8fafc; }
    tbody tr:last-child td { border-bottom: none; }
    .num-cell {
      display: inline-flex; align-items: center; justify-content: center;
      width: 28px; height: 28px; border-radius: 50%;
      background: linear-gradient(135deg, #06264a, #0f3a6e); color: white;
      font-weight: 800; font-size: 12px;
    }
    .prod-name { font-weight: 700; color: #06264a; font-size: 15px; }
    .cost-pill {
      display: inline-block; padding: 5px 12px; background: #f0fdfa; color: #0f766e;
      border-radius: 20px; font-weight: 700; border: 1px solid #99f6e4;
    }
    .info-banner {
      background: linear-gradient(135deg, #fef3c7, #fde68a); color: #92400e;
      padding: 12px 16px; border-radius: 10px; margin-bottom: 18px;
      border-right: 4px solid #d97706; font-size: 14px; line-height: 1.7;
    }
  
  </style>
</head>
<body>
  <div class="header">
    <div class="header-inner">
      <h1>📦 إدارة الأصناف</h1>
      <div class="header-links">
        <a href="/pricing">💰 قائمة التسعير</a>
        <a href="/">🏠 الرئيسية</a>
        <a href="/logout">خروج</a>
      </div>
    </div>
  </div>

  <div class="wrap">
    ${alert}

    <div class="info-banner">
      ℹ️ صفحة الأصناف <b>متاحة لجميع الموظفين</b> الآن — يمكن لأيّ مستخدم مسجّل دخوله إضافة أو حذف الأصناف.
    </div>

    <div class="stats-grid">
      <div class="stat" style="--accent:#0f766e">
        <div class="label">عدد الأصناف</div>
        <div class="value">${products.length}</div>
        <div class="meta">صنف مسجّل</div>
      </div>
      <div class="stat" style="--accent:#7c3aed">
        <div class="label">إجمالي التكلفة</div>
        <div class="value">${formatMoney(totalCost)}</div>
        <div class="meta">ريال سعودي</div>
      </div>
      <div class="stat" style="--accent:#a16207">
        <div class="label">متوسط التكلفة</div>
        <div class="value">${formatMoney(avgCost)}</div>
        <div class="meta">للصنف الواحد</div>
      </div>
    </div>

    <div class="card">
      <h2>➕ إضافة صنف جديد</h2>
      <form method="POST" action="/products">
        <div class="form-row">
          <div>
            <label>اسم الصنف</label>
            <input name="name" type="text" required maxlength="120" placeholder="مثال: عطر العود الفاخر" />
          </div>
          <div>
            <label>التكلفة (ر.س)</label>
            <input name="cost" type="number" step="0.01" min="0" required placeholder="100.00" />
          </div>
          <button type="submit">➕ إضافة</button>
        </div>
      </form>
    </div>

    <div class="card">
      <h2>📋 قائمة الأصناف (${products.length})</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>اسم الصنف</th>
              <th>التكلفة</th>
              <th>إجراء</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    </div>
  </div>
</body>
</html>
  `);
});

app.get("/pricing", (req, res) => {
  res.send(`
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>قائمة التسعير — ${COMPANY_NAME}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; background:#031b35; color:#f1f5f9; margin:0; padding:0; min-height:100vh; }
    .wrap { max-width:640px; margin:0 auto; padding:18px 14px 60px; }
    .top { display:flex; align-items:center; justify-content:space-between; margin-bottom:18px; }
    .top a { color:#2dd4bf; text-decoration:none; font-weight:bold; font-size:14px; background:#06264a; padding:8px 14px; border-radius:10px; border:1px solid #14b8a6; }
    h1 { margin:0; font-size:22px; color:white; }
    .card { background:#06264a; border-radius:18px; padding:20px; margin-bottom:18px; border:1px solid #092442; box-shadow:0 6px 14px rgba(0,0,0,0.3); }
    .card h2 { margin:0 0 14px; font-size:18px; color:#2dd4bf; }
    .info { background:#031b35; border:1px dashed #14b8a6; padding:12px 14px; border-radius:10px; color:#dbe5ee; font-size:13px; margin-bottom:14px; line-height:1.8; }
    label { font-size:14px; color:#dbe5ee; font-weight:bold; display:block; margin-bottom:6px; margin-top:12px; }
    input { width:100%; padding:14px; border-radius:10px; border:1px solid #14b8a6; background:#031b35; color:white; font-size:18px; font-weight:bold; text-align:center; direction:ltr; }
    input:focus { outline:none; border-color:#2dd4bf; box-shadow:0 0 0 3px rgba(45,212,191,0.25); }
    button { width:100%; padding:14px; border-radius:10px; border:none; background:#14b8a6; color:white; font-weight:bold; font-size:16px; cursor:pointer; margin-top:16px; }
    button:hover { opacity:0.9; }
    button.reset { background:#06264a; border:1px solid #14b8a6; color:#2dd4bf; margin-top:8px; }
    .results { display:none; }
    .row { display:flex; justify-content:space-between; align-items:center; padding:12px 14px; background:#031b35; border-radius:10px; margin-bottom:8px; border:1px solid #092442; }
    .row .label { color:#dbe5ee; font-size:14px; }
    .row .value { color:white; font-weight:bold; font-size:16px; direction:ltr; }
    .row.final { background:linear-gradient(135deg,#14b8a6,#0ea5a4); border:2px solid #2dd4bf; padding:18px 14px; }
    .row.final .label, .row.final .value { color:white; font-size:20px; }
    .row.loss { background:linear-gradient(135deg,#b91c1c,#7f1d1d); border:2px solid #fca5a5; padding:18px 14px; }
    .row.loss .label, .row.loss .value { color:white; font-size:20px; }
    .err { background:#fee2e2; color:#b91c1c; padding:10px 14px; border-radius:10px; margin-top:12px; font-weight:bold; text-align:center; display:none; }
    .tabs { display:flex; gap:8px; margin-bottom:16px; }
    .tab { flex:1; padding:12px; border-radius:12px; border:1px solid #14b8a6; background:#06264a; color:#dbe5ee; font-weight:bold; font-size:14px; cursor:pointer; text-align:center; }
    .tab.active { background:linear-gradient(135deg,#14b8a6,#0ea5a4); color:white; border-color:#2dd4bf; box-shadow:0 4px 10px rgba(20,184,166,0.35); }
    .pane { display:none; }
    .pane.active { display:block; }
    select { width:100%; padding:14px; border-radius:10px; border:1px solid #14b8a6; background:#031b35; color:white; font-size:16px; font-weight:bold; text-align:center; }
    select:focus { outline:none; border-color:#2dd4bf; box-shadow:0 0 0 3px rgba(45,212,191,0.25); }
    .pick-row { display:flex; gap:8px; align-items:stretch; }
    .pick-row a { display:inline-flex; align-items:center; justify-content:center; padding:0 14px; background:#06264a; color:#2dd4bf; text-decoration:none; font-weight:bold; border:1px solid #14b8a6; border-radius:10px; font-size:13px; white-space:nowrap; }
  
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
  background: #ffffff !important;
  border: 1px solid #cbd5e1 !important;
  border-radius: 8px !important;
  color: #0f172a !important;
  -webkit-text-fill-color: #0f172a !important;
}

select, option {
  color: #0f172a !important;
  background: #ffffff !important;
}
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
</head>
<body>
    
    
  <div class="wrap">
    <div class="top">
      <h1>💰 قائمة التسعير</h1>
      <a href="/login">← تسجيل الدخول</a>
    </div>

    <div class="tabs">
      <button type="button" class="tab active" data-tab="sale">حساب سعر البيع</button>
      <button type="button" class="tab" data-tab="profit">حساب الربح من سعر البيع</button>
    </div>

    <!-- ============ تبويب 1: حساب سعر البيع ============ -->
    <div id="pane-sale" class="pane active">
      <div class="card">
        <h2>أدخل بيانات المنتج</h2>
        <div class="info">
          • التكلفة: تدخلها يدويًا<br>
          • نسبة الربح: متغيّرة (تدخلها أنت)<br>
          • الشحن: <b>7.40 ريال</b> ثابت<br>
          • العمولة: <b>10%</b> من سعر البيع النهائي<br>
          • الضريبة: <b>15%</b> من سعر البيع النهائي
        </div>

        <label>اختر صنف (اختياري)</label>
        <div class="pick-row">
          <select id="productPick"><option value="">— اختر صنف لجلب التكلفة —</option></select>
          <a href="/products" title="إدارة الأصناف">📦</a>
        </div>

        <label>التكلفة (ريال)</label>
        <input id="cost" type="number" step="0.01" min="0" placeholder="مثال: 100" />

        <label>نسبة الربح (%)</label>
        <input id="profitPct" type="number" step="0.01" min="0" placeholder="مثال: 25" />

        <label>الكمية</label>
        <input id="qty" type="number" step="1" min="1" placeholder="مثال: 10" value="1" />

        <button id="calcBtn" type="button">احسب سعر البيع</button>
        <button id="resetBtn" type="button" class="reset">إعادة تعيين</button>
        <div id="err" class="err"></div>
      </div>

      <div id="results" class="results card">
        <h2>تفاصيل التسعير</h2>
        <div class="row"><span class="label">التكلفة</span><span class="value" id="rCost">—</span></div>
        <div class="row"><span class="label">الربح المتوقع (<span id="rProfitPct">—</span>%)</span><span class="value" id="rProfit">—</span></div>
        <div class="row"><span class="label">الشحن</span><span class="value" id="rShipping">—</span></div>
        <div class="row"><span class="label">العمولة (10% من سعر البيع)</span><span class="value" id="rCommission">—</span></div>
        <div class="row"><span class="label">الضريبة (15% من سعر البيع)</span><span class="value" id="rTax">—</span></div>
        <div class="row final"><span class="label">سعر البيع النهائي</span><span class="value" id="rFinal">—</span></div>

        <h2 style="margin-top:22px">إجمالي الكمية</h2>
        <div class="row"><span class="label">الربح المتوقع للوحدة</span><span class="value" id="rUnitProfit">—</span></div>
        <div class="row"><span class="label">الكمية</span><span class="value" id="rQty">—</span></div>
        <div class="row final"><span class="label">إجمالي الربح المتوقع</span><span class="value" id="rTotalProfit">—</span></div>
        <div class="row"><span class="label">إجمالي سعر البيع للكمية</span><span class="value" id="rTotalSale">—</span></div>
      </div>
    </div>

    <!-- ============ تبويب 2: حساب الربح من سعر البيع ============ -->
    <div id="pane-profit" class="pane">
      <div class="card">
        <h2>أدخل سعر البيع والتكلفة</h2>
        <div class="info">
          • أدخل سعر البيع (السعر اللي تبيع به المنتج)<br>
          • أدخل تكلفة المنتج<br>
          • النظام يخصم: <b>الضريبة 15%</b>، <b>العمولة 10%</b>، <b>الشحن 7.40 ريال</b><br>
          • ثم يعرض لك صافي الربح (وإجمالي الربح حسب الكمية)
        </div>

        <label>اختر صنف (اختياري)</label>
        <div class="pick-row">
          <select id="productPick2"><option value="">— اختر صنف لجلب التكلفة —</option></select>
          <a href="/products" title="إدارة الأصناف">📦</a>
        </div>

        <label>سعر البيع (ريال)</label>
        <input id="salePrice" type="number" step="0.01" min="0" placeholder="مثال: 200" />

        <label>تكلفة المنتج (ريال)</label>
        <input id="pCost" type="number" step="0.01" min="0" placeholder="مثال: 100" />

        <label>الكمية</label>
        <input id="pQty" type="number" step="1" min="1" placeholder="مثال: 10" value="1" />

        <button id="calcProfitBtn" type="button">احسب الربح</button>
        <button id="resetProfitBtn" type="button" class="reset">إعادة تعيين</button>
        <div id="errProfit" class="err"></div>
      </div>

      <div id="resultsProfit" class="results card">
        <h2>تفاصيل الربح</h2>
        <div class="row"><span class="label">سعر البيع</span><span class="value" id="pRSale">—</span></div>
        <div class="row"><span class="label">الضريبة (15% من سعر البيع)</span><span class="value" id="pRTax">—</span></div>
        <div class="row"><span class="label">العمولة (10% من سعر البيع)</span><span class="value" id="pRCommission">—</span></div>
        <div class="row"><span class="label">الشحن</span><span class="value" id="pRShipping">—</span></div>
        <div class="row"><span class="label">صافي ما يصلك من سعر البيع</span><span class="value" id="pRNet">—</span></div>
        <div class="row"><span class="label">التكلفة</span><span class="value" id="pRCost">—</span></div>
        <div class="row final" id="pRowProfit"><span class="label">الربح للوحدة</span><span class="value" id="pRProfit">—</span></div>

        <h2 style="margin-top:22px">إجمالي الكمية</h2>
        <div class="row"><span class="label">الكمية</span><span class="value" id="pRQty">—</span></div>
        <div class="row final" id="pRowTotalProfit"><span class="label">إجمالي الربح</span><span class="value" id="pRTotalProfit">—</span></div>
        <div class="row"><span class="label">إجمالي سعر البيع للكمية</span><span class="value" id="pRTotalSale">—</span></div>
      </div>
    </div>
  </div>

  <script>
    const COMMISSION_PCT = 0.10;
    const SHIPPING_FIXED = 7.40;
    const TAX_PCT = 0.15;

    function fmt(n) {
      return Number(n).toLocaleString('ar-SA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ر.س';
    }
function toEnglishNumber(value) {
  return String(value || "")
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(",", ".")
    .trim();
}

function numValue(id) {
  return parseFloat(toEnglishNumber(document.getElementById(id).value));
}

function intValue(id) {
  return parseInt(toEnglishNumber(document.getElementById(id).value), 10);
}
    // ====== Tabs ======
    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('pane-' + btn.dataset.tab).classList.add('active');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // ====== حاسبة 1: حساب سعر البيع ======
    function calc() {
      const errEl = document.getElementById('err');
      errEl.style.display = 'none';
      errEl.textContent = '';

      const cost = parseFloat(document.getElementById('cost').value);
      const profitPct = parseFloat(document.getElementById('profitPct').value);
      let qty = parseInt(document.getElementById('qty').value, 10);
      if (isNaN(qty) || qty < 1) qty = 1;

      if (isNaN(cost) || cost < 0) {
        errEl.textContent = '⚠️ الرجاء إدخال تكلفة صحيحة';
        errEl.style.display = 'block';
        return;
      }
      if (isNaN(profitPct) || profitPct < 0) {
        errEl.textContent = '⚠️ الرجاء إدخال نسبة ربح صحيحة';
        errEl.style.display = 'block';
        return;
      }

      const profit = cost * (profitPct / 100);
      const shipping = SHIPPING_FIXED;
      const denom = 1 - COMMISSION_PCT - TAX_PCT; // 0.75
      const finalPrice = (cost + profit + shipping) / denom;
      const commission = finalPrice * COMMISSION_PCT;
      const tax = finalPrice * TAX_PCT;

      const totalProfit = profit * qty;
      const totalSale = finalPrice * qty;

      document.getElementById('rCost').textContent = fmt(cost);
      document.getElementById('rProfitPct').textContent = profitPct;
      document.getElementById('rProfit').textContent = fmt(profit);
      document.getElementById('rShipping').textContent = fmt(shipping);
      document.getElementById('rCommission').textContent = fmt(commission);
      document.getElementById('rTax').textContent = fmt(tax);
      document.getElementById('rFinal').textContent = fmt(finalPrice);

      document.getElementById('rUnitProfit').textContent = fmt(profit);
      document.getElementById('rQty').textContent = qty.toLocaleString('ar-SA');
      document.getElementById('rTotalProfit').textContent = fmt(totalProfit);
      document.getElementById('rTotalSale').textContent = fmt(totalSale);

      document.getElementById('results').style.display = 'block';
      document.getElementById('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    document.getElementById('calcBtn').addEventListener('click', calc);
    document.getElementById('resetBtn').addEventListener('click', () => {
      document.getElementById('cost').value = '';
      document.getElementById('profitPct').value = '';
      document.getElementById('qty').value = '1';
      document.getElementById('results').style.display = 'none';
      document.getElementById('err').style.display = 'none';
      document.getElementById('cost').focus();
    });

    ['cost', 'profitPct', 'qty'].forEach(id => {
      document.getElementById(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') calc();
      });
    });

    // ====== حاسبة 2: حساب الربح من سعر البيع ======
    function calcProfit() {
      const errEl = document.getElementById('errProfit');
      errEl.style.display = 'none';
      errEl.textContent = '';

      const sale = parseFloat(document.getElementById('salePrice').value);
      const cost = parseFloat(document.getElementById('pCost').value);
      let qty = parseInt(document.getElementById('pQty').value, 10);
      if (isNaN(qty) || qty < 1) qty = 1;

      if (isNaN(sale) || sale <= 0) {
        errEl.textContent = '⚠️ الرجاء إدخال سعر بيع صحيح';
        errEl.style.display = 'block';
        return;
      }
      if (isNaN(cost) || cost < 0) {
        errEl.textContent = '⚠️ الرجاء إدخال تكلفة صحيحة';
        errEl.style.display = 'block';
        return;
      }

      const tax = sale * TAX_PCT;
      const commission = sale * COMMISSION_PCT;
      const shipping = SHIPPING_FIXED;
      const net = sale - tax - commission - shipping; // الصافي بعد الخصومات
      const profit = net - cost; // ربح الوحدة (قد يكون سالباً = خسارة)
      const totalProfit = profit * qty;
      const totalSale = sale * qty;

      document.getElementById('pRSale').textContent = fmt(sale);
      document.getElementById('pRTax').textContent = fmt(tax);
      document.getElementById('pRCommission').textContent = fmt(commission);
      document.getElementById('pRShipping').textContent = fmt(shipping);
      document.getElementById('pRNet').textContent = fmt(net);
      document.getElementById('pRCost').textContent = fmt(cost);
      document.getElementById('pRProfit').textContent = fmt(profit);
      document.getElementById('pRQty').textContent = qty.toLocaleString('ar-SA');
      document.getElementById('pRTotalProfit').textContent = fmt(totalProfit);
      document.getElementById('pRTotalSale').textContent = fmt(totalSale);

      // تلوين صف الربح أحمر إذا كانت خسارة
      const rowProfit = document.getElementById('pRowProfit');
      const rowTotal = document.getElementById('pRowTotalProfit');
      const labelUnit = rowProfit.querySelector('.label');
      const labelTotal = rowTotal.querySelector('.label');
      if (profit < 0) {
        rowProfit.classList.remove('final'); rowProfit.classList.add('loss');
        rowTotal.classList.remove('final'); rowTotal.classList.add('loss');
        labelUnit.textContent = 'الخسارة للوحدة';
        labelTotal.textContent = 'إجمالي الخسارة';
      } else {
        rowProfit.classList.remove('loss'); rowProfit.classList.add('final');
        rowTotal.classList.remove('loss'); rowTotal.classList.add('final');
        labelUnit.textContent = 'الربح للوحدة';
        labelTotal.textContent = 'إجمالي الربح';
      }

      document.getElementById('resultsProfit').style.display = 'block';
      document.getElementById('resultsProfit').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    document.getElementById('calcProfitBtn').addEventListener('click', calcProfit);
    document.getElementById('resetProfitBtn').addEventListener('click', () => {
      document.getElementById('salePrice').value = '';
      document.getElementById('pCost').value = '';
      document.getElementById('pQty').value = '1';
      document.getElementById('resultsProfit').style.display = 'none';
      document.getElementById('errProfit').style.display = 'none';
      document.getElementById('salePrice').focus();
    });

    ['salePrice', 'pCost', 'pQty'].forEach(id => {
      document.getElementById(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') calcProfit();
      });
    });

    // ====== تحميل الأصناف وربطها بالحاسبتين ======
    async function loadProducts() {
      try {
        const res = await fetch('/api/products');
        const list = await res.json();
        const sel1 = document.getElementById('productPick');
        const sel2 = document.getElementById('productPick2');
        if (!Array.isArray(list) || list.length === 0) {
          [sel1, sel2].forEach(s => {
            s.innerHTML = '<option value="">لا توجد أصناف — أضفها من صفحة الأصناف</option>';
          });
          return;
        }
        const opts = '<option value="">— اختر صنف لجلب التكلفة —</option>' +
          list.map(p =>
            '<option value="' + p.cost + '">' + p.name + ' — ' + Number(p.cost).toFixed(2) + ' ر.س</option>'
          ).join('');
        sel1.innerHTML = opts;
        sel2.innerHTML = opts;
      } catch (e) {
        console.error('Failed to load products', e);
      }
    }

    document.getElementById('productPick').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v !== '') {
        document.getElementById('cost').value = v;
        document.getElementById('cost').focus();
      }
    });
    document.getElementById('productPick2').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v !== '') {
        document.getElementById('pCost').value = v;
        document.getElementById('pCost').focus();
      }
    });

    loadProducts();
  </script>
</body>
</html>
  `);
});

app.post("/login", loginPostLimiter, async (req, res) => {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "");
  const remember = req.body.remember;
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);

  if (!user) {
    if (username) registerLoginFailure(username);
    return res.redirect("/login?error=1");
  }

  if (username && isLoginLocked(username)) {
    return res.redirect("/login?locked=1");
  }

  const ok = bcrypt.compareSync(password, user.password);
  if (!ok) {
    const failure = username ? registerLoginFailure(username) : { lockedUntil: null };
    if (failure.lockedUntil) {
      return res.redirect("/login?locked=1");
    }
    return res.redirect("/login?error=1");
  }

  clearLoginFailures(username);

  const loginIp =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "";
  const userAgent = req.headers["user-agent"] || "";

  const completeLogin = (targetUser) => {
    if (remember === "1") {
      req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    } else {
      req.session.cookie.expires = null;
      req.session.cookie.maxAge = null;
    }

    db.prepare(`
      INSERT INTO login_logs (user_id, name, username, role, logged_at, ip, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      targetUser.id,
      targetUser.name,
      targetUser.username,
      targetUser.role,
      new Date().toISOString(),
      loginIp,
      userAgent
    );

    req.session.user = {
      id: targetUser.id,
      name: targetUser.name,
      username: targetUser.username,
      role: targetUser.role,
    };
  };

  const isAdmin = user.role === "admin";
  const adminEmail = (user.email && user.email.trim()) || (ADMIN_EMAIL && ADMIN_EMAIL.trim()) || "";

  if (isAdmin && ADMIN_OTP_ENABLED && adminEmail) {
    const code = createAdminLoginOtp(user.id);
    req.session.pendingAdminLogin = {
      userId: user.id,
      remember: remember === "1" ? 1 : 0,
      issuedAt: new Date().toISOString(),
    };

    const otpResult = await sendEmail({
      to: adminEmail,
      subject: `رمز التحقق لتسجيل دخول المدير — ${COMPANY_NAME}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f8fafc;padding:20px;border-radius:10px;border:1px solid #dbe5ee">
          <h2 style="margin-top:0;color:#06264a">رمز التحقق</h2>
          <p>مرحبًا ${escapeHtml(user.name || user.username || "المدير")}،</p>
          <p>رمز التحقق الخاص بتسجيل الدخول هو:</p>
          <p style="font-size:30px;letter-spacing:4px;font-weight:bold;color:#0f766e">${code}</p>
          <p>صلاحية الرمز: 10 دقائق.</p>
          <hr style="border:none;border-top:1px solid #dbe5ee;margin:14px 0" />
          <p style="font-size:12px;color:#475569">${COMPANY_NAME}</p>
        </div>
      `,
    });

    if (!otpResult.sent) {
      console.error("[ADMIN OTP] Failed to send OTP email, falling back to password-only login");
      req.session.pendingAdminLogin = null;
      completeLogin(user);
      writeAuditLog(req, "auth:admin_otp_fallback", "user", user.id, { reason: otpResult.reason || "send_failed" });
      return res.redirect("/admin?otp_fallback=1");
    }

    return res.redirect("/admin-otp");
  }

  completeLogin(user);
  writeAuditLog(req, "auth:login_success", "user", user.id, { role: user.role });
  res.redirect("/");
});

app.get("/admin-otp", (req, res) => {
  const pending = req.session.pendingAdminLogin;
  if (!pending || !pending.userId) {
    return res.redirect("/login");
  }

  const error = req.query.error
    ? `<div class="error">رمز التحقق غير صحيح أو منتهي الصلاحية.</div>`
    : "";

  const resent = req.query.resent
    ? `<div class="error" style="background:#dcfce7;color:#15803d">تم إعادة إرسال رمز جديد إلى بريد المدير.</div>`
    : "";

  const page = `
    <h2>التحقق الثنائي للمدير</h2>
    ${error}
    ${resent}
    <form method="POST" action="/admin-otp">
      <label>رمز التحقق (6 أرقام)</label>
      <input name="code" maxlength="6" inputmode="numeric" required />
      <button type="submit">تأكيد الدخول</button>
    </form>
    <form method="POST" action="/admin-otp/resend" style="margin-top:10px">
      <button type="submit" class="success">إعادة إرسال الرمز</button>
    </form>
  `;

  res.send(pageLayout("تحقق المدير", page, {}));
});

app.post("/admin-otp", async (req, res) => {
  const pending = req.session.pendingAdminLogin;
  if (!pending || !pending.userId) return res.redirect("/login");

  const code = String(req.body.code || "").trim();
  const verified = verifyAdminLoginOtp(pending.userId, code);
  if (!verified.ok) {
    return res.redirect("/admin-otp?error=1");
  }

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(pending.userId);
  if (!user || user.role !== "admin") {
    req.session.pendingAdminLogin = null;
    return res.redirect("/login?error=1");
  }

  const remember = Number(pending.remember) === 1;
  if (remember) {
    req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
  } else {
    req.session.cookie.expires = null;
    req.session.cookie.maxAge = null;
  }

  const loginIp =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "";
  const userAgent = req.headers["user-agent"] || "";

  db.prepare(`
    INSERT INTO login_logs (user_id, name, username, role, logged_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    user.id,
    user.name,
    user.username,
    user.role,
    new Date().toISOString(),
    loginIp,
    userAgent
  );

  req.session.user = {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
  };
  req.session.pendingAdminLogin = null;

  writeAuditLog(req, "auth:admin_otp_success", "user", user.id, {});
  return res.redirect("/");
});

app.post("/admin-otp/resend", async (req, res) => {
  const pending = req.session.pendingAdminLogin;
  if (!pending || !pending.userId) return res.redirect("/login");

  const user = db.prepare("SELECT id, name, username, email, role FROM users WHERE id = ?").get(pending.userId);
  if (!user || user.role !== "admin") return res.redirect("/login");

  const adminEmail = (user.email && user.email.trim()) || (ADMIN_EMAIL && ADMIN_EMAIL.trim()) || "";
  if (!adminEmail) return res.redirect("/admin-otp?error=1");

  const code = createAdminLoginOtp(user.id);
  const sendResult = await sendEmail({
    to: adminEmail,
    subject: `رمز تحقق جديد — ${COMPANY_NAME}`,
    html: `
      <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f8fafc;padding:20px;border-radius:10px;border:1px solid #dbe5ee">
        <h2 style="margin-top:0;color:#06264a">رمز تحقق جديد</h2>
        <p style="font-size:30px;letter-spacing:4px;font-weight:bold;color:#0f766e">${code}</p>
        <p>صلاحية الرمز: 10 دقائق.</p>
      </div>
    `,
  });
  return res.redirect(sendResult.sent ? "/admin-otp?resent=1" : "/admin-otp?error=1");
});

app.get("/logout", (req, res) => {
  req.session.destroy(() => {
    res.redirect("/login");
  });
});

app.get("/notifications", requireLogin, (req, res) => {
  const user = req.session.user;
  const rows = db
    .prepare(`
      SELECT id, title, content, type, link, is_read, created_at
      FROM notifications
      WHERE user_id = ?
      ORDER BY id DESC
      LIMIT 200
    `)
    .all(user.id);

  const itemsHtml = rows.length
    ? rows
        .map((n) => {
          const createdText = new Date(n.created_at).toLocaleString("ar-SA", {
            timeZone: "Asia/Riyadh",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          });
          const badgeClass =
            n.type === "success"
              ? "pill-success"
              : n.type === "warning"
                ? "pill-warning"
                : n.type === "danger"
                  ? "pill-danger"
                  : "pill-neutral";

          return `
            <div class="card" style="border:${n.is_read ? "1px solid #dbe5ee" : "2px solid #14b8a6"};background:${n.is_read ? "#f8fafc" : "#ecfeff"}">
              <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
                <div>
                  <div style="font-weight:bold;color:#06264a">${escapeHtml(n.title)}</div>
                  <div class="muted" style="margin-top:4px">${escapeHtml(n.content || "")}</div>
                  <div class="muted" style="margin-top:6px">${createdText}</div>
                </div>
                <span class="pill ${badgeClass}">${n.is_read ? "مقروء" : "غير مقروء"}</span>
              </div>
              <div class="actions-row" style="justify-content:flex-start;margin-top:10px">
                ${
                  n.link
                    ? `<a href="${escapeHtml(n.link)}" style="background:#06264a;color:white;padding:6px 10px;border-radius:8px;text-decoration:none">فتح الرابط</a>`
                    : ""
                }
                ${
                  n.is_read
                    ? ""
                    : `<form method="POST" action="/notifications/${n.id}/read" style="margin:0">
                         <button type="submit" style="width:auto;padding:6px 10px;font-size:12px">تحديد كمقروء</button>
                       </form>`
                }
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="card">لا توجد تنبيهات.</div>`;

  res.send(
    layoutForUser(
      "التنبيهات",
      `
        <div class="top">
          <h1>🔔 التنبيهات</h1>
          <div class="actions-row">
            <form method="POST" action="/notifications/read-all" style="margin:0">
              <button type="submit" style="width:auto;padding:8px 12px">تحديد الكل كمقروء</button>
            </form>
            <a href="${user.role === "admin" ? "/admin" : "/employee"}">الرجوع</a>
          </div>
        </div>
        ${itemsHtml}
      `,
      req
    )
  );
});

app.post("/notifications/:id/read", requireLogin, (req, res) => {
  const user = req.session.user;
  const id = parseInt(req.params.id, 10);
  if (!id || Number.isNaN(id)) return res.status(400).send("معرّف غير صالح");
  db.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?").run(id, user.id);
  res.redirect("/notifications");
});

app.post("/notifications/read-all", requireLogin, (req, res) => {
  const user = req.session.user;
  db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ?").run(user.id);
  res.redirect("/notifications");
});

app.post("/employee/set-email", requireLogin, (req, res) => {
  const user = req.session.user;

  if (!user || user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const email = (req.body.email || "").trim();
  if (!email || !email.includes("@") || !email.includes(".")) {
    return res.redirect("/employee?email_error=1");
  }

  db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, user.id);

  sendEmailAsync({
    to: email,
    subject: "✅ تم تسجيل بريدك الإلكتروني بنجاح",
    html: `
      <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fff8ed;padding:22px;border-radius:12px;border:1px solid #e5d6c3">
        <h2 style="color:#15803d;margin-top:0">✅ تم تسجيل بريدك الإلكتروني بنجاح</h2>
        <p>مرحبًا ${escapeHtml(user.name || user.username || "الموظف")}،</p>
        <p>تم حفظ بريدك الإلكتروني في نظام الحضور بنجاح.</p>
        <p>من الآن ستصلك التنبيهات المهمة مثل:</p>
        <ul>
          <li>تنبيهات الحضور والتأخير</li>
          <li>تنبيهات عدم تسجيل الحضور</li>
          <li>ملخص الراتب والخصومات والسلف</li>
        </ul>
        <p style="margin-top:18px">شكرًا لاهتمامك وتعاونك 🌷</p>
        <hr style="border:none;border-top:1px solid #d4a574;margin:18px 0" />
        <p style="color:#7c5e3c;font-weight:bold">مع تحيات شركة عواض سعد الثبيتي</p>
      </div>
    `,
  });

  return res.redirect("/employee?email_saved=1");
});

function renderEmployeeMorePage(user, opts = {}) {
  const flash = opts.flash || "";
  const flashType = opts.flashType || "info";
  const flashColors = {
    success: { bg: "#dcfce7", color: "#15803d", border: "#86efac" },
    error: { bg: "#fee2e2", color: "#b91c1c", border: "#fca5a5" },
    info: { bg: "#dbe5ee", color: "#06264a", border: "#06264a" },
  };
  const fc = flashColors[flashType] || flashColors.info;
  const flashHtml = flash
    ? `<div style="background:${fc.bg};color:${fc.color};border:1px solid ${fc.border};padding:12px 14px;border-radius:10px;margin-bottom:18px;font-weight:bold;text-align:center">${escapeHtml(flash)}</div>`
    : "";

  const userRow = db.prepare("SELECT email FROM users WHERE id = ?").get(user.id);
  const currentEmail = (userRow && userRow.email) || "";

  return `
    <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
        <title>المزيد — ${escapeHtml(user.name || "الموظف")}</title>
        <style>
          * { box-sizing: border-box; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; background:#031b35; margin:0; padding:0; min-height:100vh; color:#f1f5f9; }
          .wrap { max-width:560px; margin:0 auto; padding:18px 14px 80px; }
          .top { display:flex; align-items:center; justify-content:space-between; margin-bottom:18px; }
          .top a { color:#2dd4bf; text-decoration:none; font-weight:bold; font-size:15px; background:#06264a; padding:8px 14px; border-radius:10px; border:1px solid #14b8a6; }
          h1 { font-size:22px; margin:0; color:white; }
          .card { background:#06264a; border-radius:18px; padding:20px; margin-bottom:18px; border:1px solid #092442; box-shadow:0 6px 14px rgba(0,0,0,0.25); }
          .card h2 { margin:0 0 14px; font-size:18px; color:#2dd4bf; display:flex; align-items:center; gap:8px; }
          .info { color:#dbe5ee; font-size:14px; margin-bottom:14px; line-height:1.7; }
          .current { background:#031b35; padding:10px 14px; border-radius:10px; color:#2dd4bf; font-weight:bold; margin-bottom:14px; word-break:break-all; }
          form { display:flex; flex-direction:column; gap:12px; }
          label { font-size:14px; color:#dbe5ee; font-weight:bold; }
          input { padding:12px 14px; border-radius:10px; border:1px solid #14b8a6; background:#031b35; color:white; font-size:15px; direction:ltr; text-align:right; }
          input:focus { outline:none; border-color:#2dd4bf; box-shadow:0 0 0 3px rgba(45,212,191,0.25); }
          button { padding:12px 14px; border-radius:10px; border:none; background:#14b8a6; color:white; font-weight:bold; font-size:15px; cursor:pointer; }
          button.secondary { background:#06264a; border:1px solid #14b8a6; color:#2dd4bf; }
          button:hover { opacity:0.9; }
          .row { display:flex; gap:10px; }
          .row > * { flex:1; }
          .danger-link { display:block; text-align:center; padding:14px; background:#7f1d1d; color:white; border-radius:14px; text-decoration:none; font-weight:bold; margin-top:10px; }
          .hint { font-size:12px; color:#94a3b8; margin-top:-6px; }
        
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
      </head>
      <body>
    
    
        <div class="wrap">
          <div class="top">
            <h1>☰ المزيد</h1>
            <a href="/employee">← الرئيسية</a>
          </div>

          ${flashHtml}

          <div class="card">
            <h2>📧 تغيير البريد الإلكتروني</h2>
            <div class="info">يجب طلب كود تحقق من المدير أولًا، ثم إدخاله مع البريد الجديد.</div>
            <div class="current">البريد الحالي: ${currentEmail ? escapeHtml(currentEmail) : "غير مسجل"}</div>

            <form method="POST" action="/employee/request-code" style="margin-bottom:16px">
              <input type="hidden" name="purpose" value="email_change" />
              <label>1) اطلب كود تحقق من المدير</label>
              <input name="pending_value" type="email" placeholder="البريد الجديد المراد التغيير إليه" required />
              <button type="submit" class="secondary">📨 إرسال طلب الكود للمدير</button>
            </form>

            <form method="POST" action="/employee/change-email">
              <label>2) أدخل الكود الذي وصلك من المدير</label>
              <input name="new_email" type="email" placeholder="البريد الإلكتروني الجديد" required />
              <input name="code" type="text" inputmode="numeric" maxlength="6" placeholder="كود التحقق (6 أرقام)" required />
              <button type="submit">✅ تأكيد تغيير البريد</button>
            </form>
          </div>

          <div class="card">
            <h2>🔒 تغيير كلمة المرور</h2>
            <div class="info">يجب طلب كود تحقق من المدير أولًا، ثم إدخاله مع كلمة المرور الجديدة.</div>

            <form method="POST" action="/employee/request-code" style="margin-bottom:16px">
              <input type="hidden" name="purpose" value="password_change" />
              <label>1) اطلب كود تحقق من المدير</label>
              <button type="submit" class="secondary">📨 إرسال طلب الكود للمدير</button>
            </form>

            <form method="POST" action="/employee/change-password">
              <label>2) أدخل الكود وكلمة المرور الجديدة</label>
              <input name="new_password" type="password" minlength="8" placeholder="كلمة المرور الجديدة (8 أحرف على الأقل)" required />
              <input name="confirm_password" type="password" minlength="8" placeholder="تأكيد كلمة المرور الجديدة" required />
              <input name="code" type="text" inputmode="numeric" maxlength="6" placeholder="كود التحقق (6 أرقام)" required />
              <button type="submit">✅ تأكيد تغيير كلمة المرور</button>
            </form>
          </div>

          <a class="danger-link" href="/logout">🚪 تسجيل الخروج</a>
        </div>
      </body>
    </html>
  `;
}

app.get("/employee/more", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }
  const flashMap = {
    code_sent: { msg: "✅ تم إرسال طلب كود التحقق إلى المدير. سيقوم بإرسال الكود إليك.", type: "success" },
    code_no_admin: { msg: "⚠️ لا يوجد بريد للمدير لاستقبال الطلب. يرجى التواصل مع الإدارة.", type: "error" },
    email_changed: { msg: "✅ تم تغيير بريدك الإلكتروني بنجاح.", type: "success" },
    password_changed: { msg: "✅ تم تغيير كلمة المرور بنجاح.", type: "success" },
    invalid_code: { msg: "❌ كود التحقق غير صحيح. تأكد من الكود واطلبه من جديد إذا لزم.", type: "error" },
    expired_code: { msg: "❌ انتهت صلاحية كود التحقق. الرجاء طلب كود جديد.", type: "error" },
    invalid_email: { msg: "❌ البريد الإلكتروني غير صالح.", type: "error" },
    weak_password: { msg: "❌ كلمة المرور يجب أن تكون 6 أحرف على الأقل.", type: "error" },
    password_mismatch: { msg: "❌ كلمتا المرور غير متطابقتين.", type: "error" },
    missing_value: { msg: "❌ تأكد من تعبئة جميع الحقول المطلوبة.", type: "error" },
  };
  const flashKey = req.query.flash || "";
  const flash = flashMap[flashKey] || { msg: "", type: "info" };
  res.send(renderEmployeeMorePage(user, { flash: flash.msg, flashType: flash.type }));
});

app.post("/employee/request-code", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const purpose = req.body.purpose === "email_change" ? "email_change" : "password_change";
  const pendingValue = (req.body.pending_value || "").trim();

  if (purpose === "email_change") {
    if (!pendingValue || !pendingValue.includes("@") || !pendingValue.includes(".")) {
      return res.redirect("/employee/more?flash=invalid_email");
    }
  }

  const code = createVerificationCode(user.id, purpose, purpose === "email_change" ? pendingValue : null);

  const empRow = db.prepare("SELECT name, email, username FROM users WHERE id = ?").get(user.id);
  const empName = (empRow && empRow.name) || user.name || user.username;
  const empUsername = (empRow && empRow.username) || user.username;
  const empEmail = (empRow && empRow.email) || "";

  const adminRecipients = getAdminRecipients();

  const purposeLabel = purpose === "email_change" ? "تغيير البريد الإلكتروني" : "تغيير كلمة المرور";
  const detailsHtml = purpose === "email_change"
    ? `<p><b>البريد الحالي:</b> ${escapeHtml(empEmail || "غير مسجل")}</p>
       <p><b>البريد الجديد المطلوب:</b> ${escapeHtml(pendingValue)}</p>`
    : "";

  if (adminRecipients.length === 0) {
    return res.redirect("/employee/more?flash=code_no_admin");
  }

  sendEmailAsync({
    to: adminRecipients,
    subject: `🔐 طلب كود تحقق — ${purposeLabel} — ${empName}`,
    html: `
      <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fef3c7;padding:20px;border-radius:8px">
        <h2 style="color:#a16207">طلب كود تحقق من موظف</h2>
        <p>الموظف <b>${escapeHtml(empName)}</b> (المستخدم: ${escapeHtml(empUsername)}) يطلب كود تحقق لإجراء: <b>${purposeLabel}</b>.</p>
        ${detailsHtml}
        <div style="background:white;border:2px dashed #a16207;border-radius:10px;padding:18px;text-align:center;margin:18px 0">
          <div style="font-size:14px;color:#475569;margin-bottom:8px">الكود (صالح لمدة 15 دقيقة):</div>
          <div style="font-size:36px;font-weight:bold;color:#06264a;letter-spacing:6px;direction:ltr">${code}</div>
        </div>
        <p>الرجاء إرسال هذا الكود إلى الموظف إذا كان الطلب صحيحًا.</p>
        <hr/>
        <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
      </div>
    `,
  });

  if (empEmail) {
    sendEmailAsync({
      to: empEmail,
      subject: `📩 تم إرسال طلب كود التحقق إلى المدير — ${purposeLabel}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f1f5f9;padding:20px;border-radius:8px">
          <h2 style="color:#06264a">تم إرسال طلبك</h2>
          <p>مرحبًا ${escapeHtml(empName)},</p>
          <p>تم إرسال طلب كود تحقق إلى المدير لإجراء: <b>${purposeLabel}</b>.</p>
          <p>سيقوم المدير بإرسال الكود إليك. الكود صالح لمدة 15 دقيقة من إصداره.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  return res.redirect("/employee/more?flash=code_sent");
});

app.post("/employee/change-email", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const newEmail = (req.body.new_email || "").trim();
  const code = (req.body.code || "").trim();

  if (!newEmail || !code) {
    return res.redirect("/employee/more?flash=missing_value");
  }
  if (!newEmail.includes("@") || !newEmail.includes(".")) {
    return res.redirect("/employee/more?flash=invalid_email");
  }

  const result = consumeVerificationCode(user.id, "email_change", code);
  if (!result.ok) {
    return res.redirect(`/employee/more?flash=${result.reason === "expired" ? "expired_code" : "invalid_code"}`);
  }

  db.prepare("UPDATE users SET email = ? WHERE id = ?").run(newEmail, user.id);

  sendEmailAsync({
    to: newEmail,
    subject: "✅ تم تغيير بريدك الإلكتروني",
    html: `
      <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dcfce7;padding:20px;border-radius:8px">
        <h2 style="color:#15803d">تم تغيير بريدك الإلكتروني</h2>
        <p>مرحبًا ${escapeHtml(user.name || user.username)},</p>
        <p>تم تغيير بريدك الإلكتروني المسجل في النظام إلى هذا البريد بنجاح.</p>
        <hr/>
        <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
      </div>
    `,
  });

  const adminRecipients = getAdminRecipients();
  if (adminRecipients.length > 0) {
    sendEmailAsync({
      to: adminRecipients,
      subject: `🔔 تغيير بريد موظف — ${user.name || user.username}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dbe5ee;padding:20px;border-radius:8px">
          <h2 style="color:#06264a">تم تغيير بريد موظف</h2>
          <p>الموظف <b>${escapeHtml(user.name || user.username)}</b> قام بتغيير بريده الإلكتروني إلى: <b>${escapeHtml(newEmail)}</b>.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  return res.redirect("/employee/more?flash=email_changed");
});

app.post("/employee/change-password", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const newPassword = req.body.new_password || "";
  const confirmPassword = req.body.confirm_password || "";
  const code = (req.body.code || "").trim();

  if (!newPassword || !confirmPassword || !code) {
    return res.redirect("/employee/more?flash=missing_value");
  }
  const passwordErr = passwordValidationError(newPassword);
  if (passwordErr) {
    return res.redirect("/employee/more?flash=weak_password");
  }
  if (newPassword !== confirmPassword) {
    return res.redirect("/employee/more?flash=password_mismatch");
  }

  const result = consumeVerificationCode(user.id, "password_change", code);
  if (!result.ok) {
    return res.redirect(`/employee/more?flash=${result.reason === "expired" ? "expired_code" : "invalid_code"}`);
  }

  const hashed = bcrypt.hashSync(newPassword, 10);
  db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashed, user.id);

  const empRow = db.prepare("SELECT email FROM users WHERE id = ?").get(user.id);
  if (empRow && empRow.email) {
    sendEmailAsync({
      to: empRow.email,
      subject: "🔒 تم تغيير كلمة المرور",
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dcfce7;padding:20px;border-radius:8px">
          <h2 style="color:#15803d">تم تغيير كلمة المرور</h2>
          <p>مرحبًا ${escapeHtml(user.name || user.username)},</p>
          <p>تم تغيير كلمة المرور لحسابك بنجاح. إذا لم تكن أنت من قام بذلك، يرجى التواصل مع الإدارة فورًا.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  const adminRecipients = getAdminRecipients();
  if (adminRecipients.length > 0) {
    sendEmailAsync({
      to: adminRecipients,
      subject: `🔔 تغيير كلمة مرور موظف — ${user.name || user.username}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dbe5ee;padding:20px;border-radius:8px">
          <h2 style="color:#06264a">تم تغيير كلمة مرور موظف</h2>
          <p>الموظف <b>${escapeHtml(user.name || user.username)}</b> قام بتغيير كلمة المرور الخاصة به.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  return res.redirect("/employee/more?flash=password_changed");
});

app.get("/employee", requireLogin, (req, res) => {
  const user = req.session.user;
  const emailRow = db.prepare("SELECT email FROM users WHERE id = ?").get(user.id);

  if (!emailRow || !emailRow.email || !emailRow.email.trim()) {
    const error = req.query.email_error ? `<div class="error">الرجاء إدخال إيميل صحيح</div>` : "";

    return res.send(
      layoutForUser(
        "إضافة الإيميل",
        `
          <div class="card" style="max-width:520px;margin:auto">
            <h2 style="margin-top:0">📧 إضافة الإيميل مطلوبة</h2>
            <p>يجب إضافة الإيميل حتى تصلك تنبيهات الحضور، التأخير، وملخص الراتب.</p>
            ${error}
            <form method="POST" action="/employee/set-email" data-testid="employee-email-required-form">
              <label>الإيميل</label>
              <input
                type="email"
                name="email"
                placeholder="example@email.com"
                required
                data-testid="employee-email-required-input"
              />
              <button type="submit" class="success" data-testid="employee-email-required-submit">حفظ الإيميل</button>
            </form>
          </div>
        `,
        req
      )
    );
  }

  const date = todayDate();
  const todayRow = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date = ?")
    .get(user.id, date);

  const records = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? ORDER BY date DESC")
    .all(user.id);

  const todayCalc = calculateAttendance(todayRow);
  const myLeaves = db
    .prepare("SELECT * FROM leave_requests WHERE user_id = ? ORDER BY date DESC")
    .all(user.id);

  const userRow = db
    .prepare("SELECT salary, absence_start_date, absence_free_days FROM users WHERE id = ?")
    .get(user.id);
  const salary = userRow ? userRow.salary : 0;
  const payroll = calculateMonthlyPayroll(
    user.id,
    salary,
    currentMonth(),
    userRow ? userRow.absence_start_date : null,
    userRow ? userRow.absence_free_days : 0
  );

  const showSalaryNotice = new Date().getDate() >= 28;
  const salaryNoticeBox = showSalaryNotice
    ? `
      <div class="card" style="background:#fff8ed;border:2px solid #d4a574" data-testid="salary-day-notice">
        <h3 style="margin-top:0">💰 تنبيه الراتب</h3>
        <p>صافي الراتب المتوقع لهذا الشهر:</p>
        <p style="font-size:22px;font-weight:bold;color:#15803d;margin:6px 0">${formatMoney(payroll.netSalary)}</p>
        <p style="font-size:13px;color:#7c5e3c">
          الغياب المحسوب: ${payroll.absentDays} يوم —
          خصم الغياب: ${formatMoney(payroll.absenceDeduction)} —
          خصم النقص: ${formatMoney(payroll.shortfallDeduction)} —
          خصم السلف: ${formatMoney(payroll.advanceDeduction)}
        </p>
      </div>
    `
    : "";
const grantedReports = REPORT_DEFINITIONS.filter((def) =>
  canUserViewReport(user.id, def.key)
);

const grantedReportsBox = grantedReports.length
  ? `
    <div class="emp-surface">
      <h2><span class="icon navy">📑</span>تقارير إضافية من المدير</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
        ${grantedReports
          .map(
            (rep) => `
              <a href="${rep.path}" style="display:block;padding:12px;border:1px solid #dbe5ee;border-radius:12px;background:#f8fafc;color:#06264a;font-weight:bold;text-decoration:none">
                📊 ${rep.label}
              </a>
            `
          )
          .join("")}
      </div>
    </div>
  `
  : "";

const riyadhHourForOrders = Number(
  new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Riyadh",
    hour: "2-digit",
    hour12: false,
  }).format(new Date())
);

const showTrendyolOrdersBox =latestTrendyolNewOrdersCount > 0 && riyadhHourForOrders < 12;

const trendyolNewOrdersBox = showTrendyolOrdersBox
  ? `
    <div id="employeeTrendyolOrdersBox" style="
      background:white;
      border-radius:22px;
      padding:18px;
      margin:0 0 16px;
      box-shadow:0 10px 25px rgba(2,38,74,0.18);
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:15px;
      position:relative;
      z-index:5;
    " data-testid="employee-trendyol-orders-box">

      <div style="font-size:46px;color:#0f766e">🛍️</div>

      <div style="flex:1;text-align:center">
        <div style="font-size:24px;font-weight:900;color:#06264a;margin-bottom:6px">
          عدد الطلبات الجديد
        </div>

        <div style="
          display:inline-flex;
          align-items:center;
          justify-content:center;
          min-width:76px;
          height:62px;
          border-radius:18px;
          background:linear-gradient(135deg,#0f766e,#5eead4);
          color:white;
          font-size:42px;
          font-weight:900;
          box-shadow:0 8px 18px rgba(15,118,110,0.3);
        ">
          <span id="trendyolNewOrdersCount">${latestTrendyolNewOrdersCount}</span>
        </div>

        <div id="trendyolNewOrdersText" style="font-size:20px;font-weight:800;color:#334155;margin-top:8px">
          يرجى تجهيزها
        </div>
      </div>
    </div>

    <script>
      function hideTrendyolOrdersBoxIfNeeded(count) {
        const box = document.getElementById("employeeTrendyolOrdersBox");
        const hour = new Date().getHours();

        if (!box) return;

        if (!count || count <= 0 || hour >= 12) {
          box.style.display = "none";
        } else {
          box.style.display = "flex";
        }
      }

      async function refreshTrendyolOrdersCount() {
        try {
          const res = await fetch("/employee/trendyol-new-orders-count");
          const data = await res.json();

          const count = Number(data.count || 0);
          const countEl = document.getElementById("trendyolNewOrdersCount");

          if (countEl) countEl.textContent = count;

          hideTrendyolOrdersBoxIfNeeded(count);
        } catch (err) {
          console.log("فشل تحديث عدد طلبات ترينديول", err);
        }
      }

      hideTrendyolOrdersBoxIfNeeded(${latestTrendyolNewOrdersCount || 0});
      refreshTrendyolOrdersCount();
      setInterval(refreshTrendyolOrdersCount, 2 * 60 * 1000);
    </script>
  `
  : "";
  const rowsHtml = records
    .map((row) => {
      const calc = calculateAttendance(row);
      return `
        <tr>
          <td>${escapeHtml(row.date)}</td>
          <td>${formatTime(row.check_in)}</td>
          <td>${formatTime(row.check_out)}</td>
          <td>${minutesToHoursText(calc.workMinutes)}</td>
          <td>${calc.overtimeMinutes} دقيقة</td>
          <td>${calc.shortfallMinutes} دقيقة</td>
        </tr>
      `;
    })
    .join("");

  const myRaises = db
    .prepare("SELECT * FROM salary_raise_requests WHERE user_id = ? ORDER BY created_at DESC")
    .all(user.id);

  const myAdvances = db
    .prepare("SELECT * FROM advances WHERE user_id = ? ORDER BY created_at DESC LIMIT 20")
    .all(user.id);

  const emailSavedAlert = req.query.email_saved
    ? `<div class="success">✅ تم تسجيل بريدك الإلكتروني بنجاح. شكرًا لك 🌷</div>`
    : "";

  const now = new Date();
  const curH = now.getHours();
  let workAlert = "";
  if (!todayRow?.check_in && curH >= 9 && curH < 17) {
    workAlert = `<div class="error" data-testid="work-time-alert" style="background:#fef3c7;color:#92400e;border:1px solid #d4a574">
      ⏰ الدوام الرسمي الآن من الساعة 9:00 صباحًا إلى 5:00 مساءً. لم تسجل حضورك بعد، لا تنسَ تسجيل الحضور!
    </div>`;
  } else if (todayRow?.check_in && !todayRow?.check_out && curH >= 17) {
    workAlert = `<div class="error" data-testid="work-time-alert" style="background:#fef3c7;color:#92400e;border:1px solid #d4a574">
      ⏰ انتهى الدوام الرسمي الساعة 5:00 مساءً. لا تنسَ تسجيل انصرافك.
    </div>`;
  }

  res.send(
    layoutForUser(
      "لوحة الموظف",
      `
      <style>
        .page-header { display: flex !important; }
        .company-brand { display: flex !important; }
        .header-right { font-size: 0 !important; }
        .header-right a { display: none !important; }
        .header-right a[href="/logout"] {
          display: inline-block !important;
          font-size: 16px !important;
          color: #ffffff !important;
          font-weight: bold !important;
        }
        .header-right .msg-badge { display: none !important; }
        .main-wrapper { padding-top: 10px !important; }
        .container {
          background: transparent !important;
          box-shadow: none !important;
          padding: 10px !important;
        }
      
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
      <div style="background:linear-gradient(180deg,#06264a,#031b35);border-radius:28px;padding:24px 18px 18px;color:white;margin-bottom:20px;box-shadow:0 12px 30px rgba(3,27,53,0.25);text-align:center;overflow:hidden;position:relative;">
        <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:10px">
          <div style="width:52px;height:52px;border-radius:50%;border:2px solid rgba(45,212,191,0.7);display:flex;align-items:center;justify-content:center;font-size:28px;background:rgba(255,255,255,0.08);">👤</div>
          <div>
            <div style="font-size:22px;font-weight:700">مرحبًا بك</div>
            <div style="font-size:28px;font-weight:900;margin-top:4px">${escapeHtml(user.name)}</div>
          </div>
        </div>

        ${emailSavedAlert}

        <div style="background:#fff;color:#092442;border-radius:30px;padding:26px 18px 22px;margin-top:22px;box-shadow:0 14px 30px rgba(0,0,0,0.18);" data-testid="today-card">
          <div style="width:150px;height:150px;border-radius:50%;border:10px solid #dbe5ee;margin:0 auto 18px;position:relative;box-shadow:inset 0 0 0 2px #eef3f7;">
            <div style="position:absolute;width:6px;height:48px;background:#092442;left:50%;top:28px;transform:translateX(-50%);border-radius:6px;"></div>
            <div style="position:absolute;width:48px;height:6px;background:#092442;left:50%;top:50%;transform:translateY(-50%);border-radius:6px;"></div>
            <div style="position:absolute;width:14px;height:14px;background:#0f766e;border-radius:50%;left:50%;top:50%;transform:translate(-50%,-50%);"></div>
          </div>

          <div style="font-size:44px;font-weight:900;letter-spacing:1px;margin-bottom:4px">
            <span id="liveClock">--:--:--</span>
            <span id="liveAmPm" style="font-size:22px;color:#14b8a6">AM</span>
          </div>

          <div style="font-size:18px;color:#334155;margin-bottom:22px">${date}</div>

          <form method="POST" action="/check-in" onsubmit="fillClientTime(this)" style="margin:0 0 14px">
            <input type="hidden" name="latitude" class="gps-lat" />
            <input type="hidden" name="longitude" class="gps-lng" />
            <input type="hidden" name="client_time" />
            <input type="hidden" name="client_date" />
            <input type="hidden" name="client_tz_offset" />
            <button type="submit" style="width:100%;border:none;border-radius:18px;padding:16px;font-size:22px;font-weight:900;color:white;background:linear-gradient(90deg,#0ea5a4,#14b8a6);box-shadow:0 8px 18px rgba(20,184,166,0.35);">
              ✅ تسجيل حضور
            </button>
          </form>

          <form method="POST" action="/check-out" onsubmit="fillClientTime(this)" style="margin:0">
            <input type="hidden" name="latitude" class="gps-lat" />
            <input type="hidden" name="longitude" class="gps-lng" />
            <input type="hidden" name="client_time" />
            <input type="hidden" name="client_date" />
            <input type="hidden" name="client_tz_offset" />
            <button type="submit" style="width:100%;border:none;border-radius:18px;padding:16px;font-size:22px;font-weight:900;color:white;background:#06264a;box-shadow:0 8px 18px rgba(6,38,74,0.35);">
              🔔 تسجيل انصراف
            </button>
          </form>

          <div style="margin-top:18px;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;background:#06264a;color:white;border-radius:22px;padding:12px 8px;font-size:13px;">
            <a href="/employee" style="color:#2dd4bf;text-decoration:none;font-weight:bold">🏠<br>الرئيسية</a>
            <a href="/messages" style="color:white;text-decoration:none">✉️<br>الرسائل</a>
            <a href="/employee/reports" style="color:white;text-decoration:none">📊<br>التقارير</a>
            <a href="/employee/more" style="color:white;text-decoration:none">☰<br>المزيد</a>
          </div>
        </div>
      </div>

      <script>
        function updateEmployeeLiveClock() {
          const now = new Date();
          let hours = now.getHours();
          const minutes = String(now.getMinutes()).padStart(2, "0");
          const seconds = String(now.getSeconds()).padStart(2, "0");
          const ampm = hours >= 12 ? "PM" : "AM";
          hours = hours % 12;
          hours = hours ? hours : 12;

          const clockEl = document.getElementById("liveClock");
          const ampmEl = document.getElementById("liveAmPm");

          if (clockEl) {
            clockEl.textContent =
              String(hours).padStart(2, "0") + ":" + minutes + ":" + seconds;
          }
          if (ampmEl) {
            ampmEl.textContent = ampm;
          }
        }

        updateEmployeeLiveClock();
        setInterval(updateEmployeeLiveClock, 1000);

        function fillGpsInputs(lat, lng) {
          document.querySelectorAll(".gps-lat").forEach((input) => {
            input.value = lat;
          });
          document.querySelectorAll(".gps-lng").forEach((input) => {
            input.value = lng;
          });
        }

        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            function (pos) {
              fillGpsInputs(pos.coords.latitude, pos.coords.longitude);
            },
            function () {},
            {
              enableHighAccuracy: true,
              timeout: 10000,
              maximumAge: 30000
            }
          );
        }

        document.addEventListener("submit", function (e) {
          const form = e.target;
          if (
            form &&
            (form.action.includes("/check-in") || form.action.includes("/check-out"))
          ) {
            const latInput = form.querySelector('input[name="latitude"]');
            const lngInput = form.querySelector('input[name="longitude"]');

            if (
              navigator.geolocation &&
              latInput &&
              lngInput &&
              (!latInput.value || !lngInput.value)
            ) {
              e.preventDefault();
              navigator.geolocation.getCurrentPosition(
                function (pos) {
                  latInput.value = pos.coords.latitude;
                  lngInput.value = pos.coords.longitude;
                  fillClientTime(form);
                  form.submit();
                },
                function () {
                  fillClientTime(form);
                  form.submit();
                },
                {
                  enableHighAccuracy: true,
                  timeout: 10000,
                  maximumAge: 0
                }
              );
            }
          }
        });
      </script>

     ${trendyolNewOrdersBox}
${workAlert}
${salaryNoticeBox}
${grantedReportsBox}

      <style>
        .emp-surface { background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:20px;margin-bottom:16px;box-shadow:0 6px 16px rgba(6,38,74,0.06); }
        .emp-surface h2 { margin:0 0 14px;display:flex;align-items:center;gap:10px;font-size:18px;color:#092442;border-bottom:2px solid #f1f5f9;padding-bottom:10px; }
        .emp-surface h2 .icon { width:38px;height:38px;border-radius:12px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;color:white;background:linear-gradient(135deg,#14b8a6,#0ea5a4); }
        .emp-surface h2 .icon.gold { background:linear-gradient(135deg,#d4a574,#b45309); }
        .emp-surface h2 .icon.purple { background:linear-gradient(135deg,#7c3aed,#5b21b6); }
        .emp-surface h2 .icon.cyan { background:linear-gradient(135deg,#0891b2,#0e7490); }
        .emp-surface h2 .icon.navy { background:linear-gradient(135deg,#06264a,#031b35); }
      
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>

      <div class="emp-surface" data-testid="salary-card" style="background:linear-gradient(135deg,#ecfdf5,#f0fdfa);border:1px solid #86efac">
        <h2><span class="icon">💰</span>ملخّص الراتب — شهر ${payroll.monthLabel}</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
          <div><b>الراتب الشهري:</b><br/><span data-testid="emp-salary">${formatMoney(payroll.salary)}</span></div>
          <div><b>أيام الشهر:</b><br/><span data-testid="emp-days-in-month">${payroll.daysInMonth}</span> يوم (الجمعة مدفوعة)</div>
          <div><b>الراتب اليومي:</b><br/>${formatMoney(payroll.dailyRate)}</div>
          <div><b>الأجر بالدقيقة:</b><br/>${formatMoney(payroll.minuteRate)}</div>
          <div><b>أيام الحضور:</b><br/>${payroll.attendedDays}</div>
          <div><b>أيام الإذن المعتمدة:</b><br/><span data-testid="emp-approved-leaves" style="color:#15803d">${payroll.approvedLeaveDays}</span> يوم</div>
          <div><b>أيام الغياب:</b><br/><span data-testid="emp-absent">${payroll.absentDays}</span> يوم</div>
          <div><b>إجمالي النقص:</b><br/>${payroll.totalShortfallMinutes} دقيقة</div>
          <div><b>إجمالي الإضافي:</b><br/>${payroll.totalOvertimeMinutes} دقيقة</div>
          <div><b>خصم الغياب:</b><br/><span style="color:#b91c1c">${formatMoney(payroll.absenceDeduction)}</span></div>
          <div><b>خصم النقص:</b><br/><span style="color:#b91c1c">${formatMoney(payroll.shortfallDeduction)}</span></div>
          <div><b>مكافأة الإضافي:</b><br/><span style="color:#15803d">+${formatMoney(payroll.overtimeBonus)}</span></div>
          <div><b>خصم السلف:</b><br/><span data-testid="emp-advance-deduction" style="color:#b91c1c">${formatMoney(payroll.advanceDeduction)}</span></div>
          <div style="grid-column:span 2"><b>صافي الراتب:</b><br/><span data-testid="emp-net-salary" style="color:#15803d;font-weight:bold;font-size:20px">${formatMoney(payroll.netSalary)}</span></div>
        </div>
        ${
          payroll.salary === 0
            ? '<p style="margin:10px 0 0;color:#78350f;background:#fef3c7;padding:8px;border-radius:6px">لم يتم تحديد راتب لك بعد. يرجى مراجعة المدير.</p>'
            : ""
        }
      </div>

      <div class="emp-surface">
      <h2><span class="icon purple">📈</span>مطالبة بزيادة الراتب</h2>
      <form method="POST" action="/raise-request" data-testid="raise-request-form" style="max-width:520px">
        <label>الراتب المطلوب (بالريال)</label>
        <input type="number" name="requested_salary" min="0" step="0.01" data-testid="raise-amount-input" required />
        <label>سبب المطالبة</label>
        <input type="text" name="reason" maxlength="300" data-testid="raise-reason-input" placeholder="مثال: زيادة في الأداء، سنوات خبرة..." />
        <button type="submit" data-testid="raise-submit-button">تقديم طلب الزيادة</button>
      </form>

      <table data-testid="my-raises-table" style="margin-top:10px">
        <tr><th>تاريخ الطلب</th><th>الراتب الحالي</th><th>المطلوب</th><th>السبب</th><th>الحالة</th></tr>
        ${
          myRaises.length === 0
            ? "<tr><td colspan='5'>لا توجد طلبات</td></tr>"
            : myRaises
                .map((r) => {
                  const statusMap = {
                    pending: '<span style="color:#a16207;background:#fef3c7;padding:3px 10px;border-radius:4px">قيد المراجعة</span>',
                    approved: '<span style="color:#15803d;background:#dcfce7;padding:3px 10px;border-radius:4px">✓ موافق</span>',
                    rejected: '<span style="color:#b91c1c;background:#fee2e2;padding:3px 10px;border-radius:4px">✗ مرفوض</span>',
                  };
                  return `
                    <tr>
                      <td style="font-size:12px">${escapeHtml(r.created_at.slice(0, 10))}</td>
                      <td>${formatMoney(r.current_salary)}</td>
                      <td>${formatMoney(r.requested_salary)}</td>
                      <td>${escapeHtml(r.reason || "-")}</td>
                      <td>${statusMap[r.status]}</td>
                    </tr>
                  `;
                })
                .join("")
        }
      </table>
      </div>

      <div class="emp-surface">
      <h2><span class="icon gold">💵</span>طلب سلفة</h2>
      <form method="POST" action="/advance-request" data-testid="advance-request-form" style="max-width:520px">
        <label>المبلغ المطلوب (ر.س)</label>
        <input type="number" name="amount" min="1" step="0.01" data-testid="advance-amount-input" required />
        <label>سبب طلب السلفة</label>
        <input type="text" name="reason" maxlength="300" data-testid="advance-reason-input" placeholder="مثال: ظرف طارئ، علاج..." />
        <button type="submit" data-testid="advance-submit-button">تقديم الطلب</button>
        <p style="color:#475569;font-size:12px;margin-top:6px">📌 عند موافقة المدير، ستُخصم قيمة السلفة من راتب الشهر الحالي.</p>
      </form>

      <table data-testid="my-advances-table" style="margin-top:10px">
        <tr><th>التاريخ</th><th>المصدر</th><th>المبلغ</th><th>شهر الخصم</th><th>السبب</th><th>الحالة</th></tr>
        ${
          myAdvances.length === 0
            ? "<tr><td colspan='6'>لا توجد سلف</td></tr>"
            : myAdvances
                .map((a) => {
                  const statusMap = {
                    pending: '<span style="color:#a16207;background:#fef3c7;padding:3px 10px;border-radius:4px">قيد المراجعة</span>',
                    approved: '<span style="color:#15803d;background:#dcfce7;padding:3px 10px;border-radius:4px">✓ موافق</span>',
                    rejected: '<span style="color:#b91c1c;background:#fee2e2;padding:3px 10px;border-radius:4px">✗ مرفوض</span>',
                  };
                  const typeLabel = a.type === "granted" ? "🎁 منحة من المدير" : "📝 طلب شخصي";
                  return `
                    <tr>
                      <td style="font-size:12px">${escapeHtml(a.created_at.slice(0, 10))}</td>
                      <td>${typeLabel}</td>
                      <td style="color:#b45309;font-weight:bold">${formatMoney(a.amount)}</td>
                      <td>${a.deduction_month || "—"}</td>
                      <td>${escapeHtml(a.reason || "-")}</td>
                      <td>${statusMap[a.status]}</td>
                    </tr>
                  `;
                })
                .join("")
        }
      </table>
      </div>

      <div class="emp-surface">
      <h2><span class="icon cyan">📝</span>إذن غياب / انصراف</h2>
      <form method="POST" action="/leave-request" data-testid="leave-request-form" style="max-width:520px">
        <label>نوع الإذن</label>
        <select name="type" data-testid="leave-type-select" required>
          <option value="full_day">إذن غياب يوم كامل</option>
          <option value="early_departure">إذن انصراف مبكر (اليوم)</option>
        </select>
        <label>تاريخ الإذن</label>
        <input type="date" name="date" data-testid="leave-date-input" required />
        <label>السبب (اختياري)</label>
        <input type="text" name="reason" maxlength="200" data-testid="leave-reason-input" placeholder="مثال: مراجعة طبية، ظرف عائلي..." />
        <button type="submit" data-testid="leave-submit-button">تقديم الطلب</button>
        <p style="color:#475569;font-size:12px;margin-top:6px">
          📌 إذن غياب: إذا وافق المدير يُحتسب اليوم حضورًا كاملًا.<br/>
          📌 إذن انصراف مبكر: يُقدَّم للانصراف قبل الدوام. إذا وافق المدير يُحتسب اليوم حضور بدون نقص. إذا رفض يُحتسب غياب حتى لو انصرفت متأخرًا.
        </p>
      </form>

      <table data-testid="my-leaves-table" style="margin-top:15px">
        <tr><th>التاريخ</th><th>النوع</th><th>السبب</th><th>الحالة</th><th>إجراء</th></tr>
        ${
          myLeaves.length === 0
            ? "<tr><td colspan='5'>لا توجد طلبات</td></tr>"
            : myLeaves
                .map((l) => {
                  const statusMap = {
                    pending: '<span style="color:#a16207;background:#fef3c7;padding:3px 10px;border-radius:4px">قيد المراجعة</span>',
                    approved: '<span style="color:#15803d;background:#dcfce7;padding:3px 10px;border-radius:4px">✓ موافق</span>',
                    rejected: '<span style="color:#b91c1c;background:#fee2e2;padding:3px 10px;border-radius:4px">✗ مرفوض</span>',
                  };
                  const typeLabel = l.type === "early_departure" ? "انصراف مبكر" : "يوم كامل";
                  return `
                    <tr>
                      <td>${escapeHtml(l.date)}</td>
                      <td>${typeLabel}</td>
                      <td>${escapeHtml(l.reason || "-")}</td>
                      <td>${statusMap[l.status]}</td>
                      <td>${
                        l.status === "pending"
                          ? `<form method="POST" action="/leave-request/cancel" style="margin:0" onsubmit="return confirm('إلغاء هذا الطلب؟');">
                              <input type="hidden" name="id" value="${l.id}" />
                              <button type="submit" data-testid="cancel-leave-btn-${l.id}" style="width:auto;padding:4px 10px;font-size:12px;background:#64748b;margin:0">إلغاء</button>
                            </form>`
                          : "—"
                      }</td>
                    </tr>
                  `;
                })
                .join("")
        }
      </table>
      </div>

      <div class="emp-surface">
      <h2><span class="icon navy">📅</span>سجل الحضور</h2>
      <div style="overflow-x:auto">
      <table data-testid="employee-records-table">
        <tr><th>التاريخ</th><th>الحضور</th><th>الانصراف</th><th>ساعات العمل</th><th>الإضافي</th><th>النقص</th></tr>
        ${rowsHtml || "<tr><td colspan='6'>لا توجد سجلات</td></tr>"}
      </table>
      </div>
      </div>
      `,
      req
    )
  );
});

app.get("/employee/reports", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.redirect("/admin");
  }

  const date = todayDate();
  const todayRow = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date = ?")
    .get(user.id, date);
  const todayCalc = calculateAttendance(todayRow);

  const userRow = db
    .prepare("SELECT salary, absence_start_date, absence_free_days FROM users WHERE id = ?")
    .get(user.id);
  const salary = userRow ? userRow.salary : 0;
  const payroll = calculateMonthlyPayroll(
    user.id,
    salary,
    currentMonth(),
    userRow ? userRow.absence_start_date : null,
    userRow ? userRow.absence_free_days : 0
  );

  const records = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? ORDER BY date DESC LIMIT 30")
    .all(user.id);

  const rowsHtml = records
    .map((row) => {
      const calc = calculateAttendance(row);
      return `
        <tr>
          <td>${escapeHtml(row.date)}</td>
          <td>${formatTime(row.check_in)}</td>
          <td>${formatTime(row.check_out)}</td>
          <td>${minutesToHoursText(calc.workMinutes)}</td>
          <td>${calc.overtimeMinutes} دقيقة</td>
          <td>${calc.shortfallMinutes} دقيقة</td>
        </tr>
      `;
    })
    .join("");

  res.send(
    layoutForUser(
      "تقارير الموظف",
      `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;flex-wrap:wrap">
        <h1 style="margin:0">📊 تقارير الموظف</h1>
        <a href="/employee" style="background:#06264a;color:white;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">← العودة للرئيسية</a>
      </div>

      <div class="card" id="employee-reports" style="margin-top:10px">
        <h2 style="margin-top:0">ملخّص اليوم والراتب</h2>
        <table>
          <tr><th>البند</th><th>القيمة</th></tr>
          <tr><td>الراتب الشهري</td><td>${formatMoney(payroll.salary || 0)}</td></tr>
          <tr><td>صافي الراتب المتوقع</td><td style="color:#15803d;font-weight:bold">${formatMoney(payroll.netSalary || 0)}</td></tr>
          <tr><td>خصم الغياب</td><td style="color:#b91c1c">${formatMoney(payroll.absenceDeduction || 0)}</td></tr>
          <tr><td>خصم التأخير / النقص</td><td style="color:#b91c1c">${formatMoney(payroll.shortfallDeduction || 0)}</td></tr>
          <tr><td>خصم السلفة</td><td style="color:#b91c1c">${formatMoney(payroll.advanceDeduction || 0)}</td></tr>
          <tr><td>وقت الحضور اليوم</td><td>${formatTime(todayRow ? todayRow.check_in : null) || "-"}</td></tr>
          <tr><td>وقت الانصراف اليوم</td><td>${formatTime(todayRow ? todayRow.check_out : null) || "-"}</td></tr>
          <tr><td>ساعات العمل اليوم</td><td>${minutesToHoursText(todayCalc.workMinutes || 0)}</td></tr>
          <tr><td>الإضافي اليوم</td><td>${todayCalc.overtimeMinutes || 0} دقيقة</td></tr>
          <tr><td>النقص اليوم</td><td>${todayCalc.shortfallMinutes || 0} دقيقة</td></tr>
        </table>
      </div>

      <div class="card" style="margin-top:14px">
        <h2 style="margin-top:0">آخر 30 سجل حضور</h2>
        <div class="table-wrap">
          <table data-testid="employee-records-table">
            <tr>
              <th>التاريخ</th>
              <th>الحضور</th>
              <th>الانصراف</th>
              <th>ساعات العمل</th>
              <th>الإضافي</th>
              <th>النقص</th>
            </tr>
            ${rowsHtml || "<tr><td colspan='6'>لا توجد سجلات</td></tr>"}
          </table>
        </div>
      </div>
      `,
      req
    )
  );
});

app.set("trust proxy", true);

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = forwarded ? forwarded.split(",")[0].trim() : req.ip || req.socket.remoteAddress || "";
  return ip.replace("::ffff:", "").trim();
}

app.get("/my-ip", (req, res) => {
  res.send(getClientIp(req));
});

const ALLOWED_ATTENDANCE_IPS = (process.env.ALLOWED_ATTENDANCE_IPS || "")
  .split(",")
  .map((ip) => ip.trim())
  .filter(Boolean);
const COMPANY_LAT = Number(process.env.COMPANY_LAT || "21.000000");
const COMPANY_LNG = Number(process.env.COMPANY_LNG || "39.000000");
const COMPANY_RADIUS_METERS = Number(process.env.COMPANY_RADIUS_METERS || "150");

function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (v) => (v * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);

  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isInsideCompanyLocation(req) {
  const lat = parseFloat(req.body.latitude || "");
  const lng = parseFloat(req.body.longitude || "");

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;

  const distance = distanceMeters(lat, lng, COMPANY_LAT, COMPANY_LNG);
  return distance <= COMPANY_RADIUS_METERS;
}

function requireWorkNetwork(req, res, next) {
  const clientIp = getClientIp(req);
  const allowedByIp = ALLOWED_ATTENDANCE_IPS.includes(clientIp);
  const allowedByLocation = isInsideCompanyLocation(req);

  if (!allowedByIp && !allowedByLocation) {
    return res.status(403).send(
      "لا يمكنك تسجيل الحضور أو الانصراف إلا من شبكة العمل أو من داخل موقع الشركة."
    );
  }

  next();
}

app.post("/check-in", requireLogin, requireWorkNetwork, async (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const { date, now } = getClientDateTime(req);
  try {
    assertMonthUnlocked(getMonthFromDateText(date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  const existing = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date = ?")
    .get(user.id, date);

  if (existing && existing.check_in) {
    return res.send("تم تسجيل الحضور مسبقًا لهذا اليوم");
  }

  db.prepare(`
    INSERT INTO attendance (user_id, date, check_in)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, date)
    DO UPDATE SET check_in = excluded.check_in
  `).run(user.id, date, now);

  const hh = parseInt(now.substring(11, 13), 10);
  const mm = parseInt(now.substring(14, 16), 10);
  const checkInMinutes = hh * 60 + mm;
  if (checkInMinutes >= 9 * 60 + 15) {
    const lateBy = checkInMinutes - 9 * 60;
    const userRow = db.prepare("SELECT email, name FROM users WHERE id = ?").get(user.id);
    const adminRow = db
      .prepare("SELECT email FROM users WHERE role = 'admin' AND email IS NOT NULL LIMIT 1")
      .get();
    const recipients = [];
    if (userRow && userRow.email) recipients.push(userRow.email);
    if (ADMIN_EMAIL) recipients.push(ADMIN_EMAIL);
    else if (adminRow && adminRow.email) recipients.push(adminRow.email);
    if (recipients.length > 0) {
      sendEmailAsync({
        to: recipients,
        subject: `⏰ تأخير في الدوام — ${userRow.name}`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fef3c7;padding:20px;border-radius:8px">
            <h2 style="color:#92400e">تنبيه تأخير عن الدوام الرسمي</h2>
            <p><b>الموظف:</b> ${escapeHtml(userRow.name)}</p>
            <p><b>التاريخ:</b> ${date}</p>
            <p><b>وقت الحضور:</b> ${formatTime(now)}</p>
            <p><b>مقدار التأخير:</b> ${lateBy} دقيقة</p>
            <p style="color:#78350f;font-size:13px">الدوام الرسمي يبدأ الساعة 9:00 صباحًا.</p>
            <hr/>
            <p style="font-size:12px;color:#7c5e3c">${COMPANY_NAME}</p>
          </div>
        `,
      });
    }
  }

  res.redirect("/employee");
});

app.post("/check-out", requireLogin, requireWorkNetwork, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const { date, now } = getClientDateTime(req);
  try {
    assertMonthUnlocked(getMonthFromDateText(date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  const existing = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date = ?")
    .get(user.id, date);

  if (!existing || !existing.check_in) {
    return res.send("يجب تسجيل الحضور أولًا");
  }
  if (existing.check_out) {
    return res.send("تم تسجيل الانصراف مسبقًا لهذا اليوم");
  }

  db.prepare(`
    UPDATE attendance
    SET check_out = ?
    WHERE user_id = ? AND date = ?
  `).run(now, user.id, date);

  res.redirect("/employee");
});

app.post("/admin/force-checkout", requireAdmin, async (req, res) => {
  const targetId = parseInt(req.body.user_id, 10);
  if (!targetId || Number.isNaN(targetId)) {
    return res.status(400).send("معرّف غير صالح");
  }
  const target = db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(targetId);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (target.role !== "employee") return res.status(400).send("هذا الإجراء للموظفين فقط");

  const date = todayLocalYMD();
  try {
    assertMonthUnlocked(getMonthFromDateText(date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  const row = db
    .prepare("SELECT * FROM attendance WHERE user_id = ? AND date = ?")
    .get(targetId, date);

  if (!row || !row.check_in) {
    return res.redirect("/admin?fc_err=no_checkin");
  }
  if (row.check_out) {
    return res.redirect("/admin?fc_err=already");
  }
 

 const checkoutTime = String(req.body.check_out || "").trim();

if (!/^\d{2}:\d{2}$/.test(checkoutTime)) {
  return res.status(400).send("وقت الانصراف غير صالح");
}
  db.prepare("UPDATE attendance SET check_out = ? WHERE user_id = ? AND date = ?")
   .run(checkoutTime, targetId, date);

  if (target.email && target.email.trim()) {
    sendEmailAsync({
      to: target.email.trim(),
      subject: `🔔 تم إنهاء دوامك بواسطة المدير — ${COMPANY_NAME}`,
      html: `
        <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif">
          <h2 style="color:#06264a">تم إنهاء الدوام</h2>
          <p>عزيزي ${escapeHtml(target.name)}،</p>
          <p>قام المدير بإنهاء دوامك لهذا اليوم في الساعة <b>${checkoutTime}</b> بتاريخ <b>${date}</b>.</p>
          <p>إذا كان لديك أي استفسار، يُرجى التواصل مع الإدارة.</p>
        </div>
      `,
    });
  }

  createNotification({
    userId: targetId,
    title: "تم إنهاء دوامك بواسطة المدير",
    content: `تاريخ: ${date} | وقت الانصراف: ${checkoutTime}`,
    type: "info",
    link: "/employee",
  });

  res.redirect("/admin?fc_ok=1");
});

app.post("/leave-request", requireLogin, async (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const date = (req.body.date || "").trim();
  const reason = (req.body.reason || "").trim().substring(0, 200);
  const type = req.body.type === "early_departure" ? "early_departure" : "full_day";

  if (!DATE_RE.test(date)) {
    return res.status(400).send("تاريخ غير صالح");
  }

  if (type === "early_departure" && date !== todayLocalYMD()) {
    return res.status(400).send("إذن الانصراف المبكر يجب أن يكون لتاريخ اليوم فقط");
  }

  try {
    assertMonthUnlocked(getMonthFromDateText(date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  try {
    db.prepare(`
      INSERT INTO leave_requests (user_id, date, reason, status, created_at, type)
      VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(user.id, date, reason, new Date().toISOString(), type);

    const userRow = db
      .prepare("SELECT email, name, username FROM users WHERE id = ?")
      .get(user.id);

    const employeeEmail =
      userRow && userRow.email && userRow.email.trim()
        ? userRow.email.trim()
        : userRow && userRow.username && userRow.username.includes("@")
          ? userRow.username.trim()
          : "";
    const managerEmail = (ADMIN_EMAIL || "").trim();

    if (managerEmail) {
      // الحصول على آخر معرّف مُدخل لإنشاء روابط الموافقة/الرفض المُوقَّعة
      const insertedRow = db
        .prepare(
          "SELECT id FROM leave_requests WHERE user_id = ? AND date = ? ORDER BY id DESC LIMIT 1"
        )
        .get(user.id, date);
      const leaveId = insertedRow ? insertedRow.id : 0;

      const approveToken = signLeaveAction(leaveId, "approve");
      const rejectToken = signLeaveAction(leaveId, "reject");
      const approveUrl = buildPublicUrl(req, `/leave-approve?id=${leaveId}&action=approve&token=${approveToken}`);
      const rejectUrl = buildPublicUrl(req, `/leave-approve?id=${leaveId}&action=reject&token=${rejectToken}`);

      await sendEmail({
        to: managerEmail,
        subject: "طلب إذن جديد من موظف",
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right">
            <h2 style="color:#06264a">طلب إذن جديد</h2>
            <p><strong>الموظف:</strong> ${escapeHtml(userRow && userRow.name ? userRow.name : user.name)}</p>
            <p><strong>النوع:</strong> ${type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"}</p>
            <p><strong>التاريخ:</strong> ${escapeHtml(date)}</p>
            <p><strong>السبب:</strong> ${escapeHtml(reason || "لم يتم ذكر سبب")}</p>
            <p style="margin-top:20px;font-size:14px;color:#475569">
              يمكنك البت في الطلب بنقرة واحدة من هنا:
            </p>
            <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
              <a href="${approveUrl}" style="background:#15803d;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">
                ✅ موافقة
              </a>
              <a href="${rejectUrl}" style="background:#b91c1c;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">
                ❌ رفض
              </a>
            </div>
            <p style="margin-top:18px;font-size:12px;color:#94a3b8">
              ملاحظة: الروابط مُوقَّعة وآمنة، ولا تحتاج تسجيل دخول.
            </p>
          </div>
        `,
      });
    }

    if (employeeEmail) {
      await sendEmail({
        to: employeeEmail,
        subject: "تم استلام طلب الإذن",
        html: `
          <h2>تم استلام طلبك ✅</h2>
          <p>تم إرسال طلبك إلى المدير للمراجعة.</p>
          <p><strong>النوع:</strong> ${type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"}</p>
          <p><strong>التاريخ:</strong> ${date}</p>
          <p><strong>السبب:</strong> ${reason || "لم يتم ذكر سبب"}</p>
        `,
      });
    } else {
      console.log(`[LEAVE EMAIL] No employee email saved for user_id=${user.id}`);
    }

    res.redirect("/employee");
  } catch (e) {
    return res.send("يوجد طلب إذن سابق لنفس التاريخ");
  }
});

app.post("/leave-request/cancel", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const id = parseInt(req.body.id, 10);
  if (!id) return res.status(400).send("معرّف غير صالح");

  const row = db
    .prepare("SELECT * FROM leave_requests WHERE id = ? AND user_id = ?")
    .get(id, user.id);
  if (!row) return res.status(404).send("الطلب غير موجود");
  if (row.status !== "pending") return res.status(400).send("لا يمكن إلغاء طلب تم البت فيه");

  try {
    assertMonthUnlocked(getMonthFromDateText(row.date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  db.prepare("DELETE FROM leave_requests WHERE id = ?").run(id);
  res.redirect("/employee");
});

app.get("/admin/employee-emails", requireAdmin, (req, res) => {
  const employees = db.prepare(`
    SELECT id, name, username, email
    FROM users
    WHERE role = 'employee'
    ORDER BY name
  `).all();

  const rows = employees
    .map(
      (emp) => `
      <tr>
        <td>${escapeHtml(emp.name || "")}</td>
        <td>${escapeHtml(emp.username || "")}</td>
        <td>
          <form method="POST" action="/admin/employee-email" style="display:flex; gap:8px;">
            <input type="hidden" name="id" value="${emp.id}">
            <input type="email" name="email" value="${escapeHtml(emp.email || "")}" placeholder="employee@example.com" style="flex:1; padding:8px;">
            <button type="submit">حفظ</button>
          </form>
        </td>
      </tr>
    `
    )
    .join("");

  res.send(`
    <!doctype html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>تعديل إيميلات الموظفين</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; background: #f7f2ea; }
        table { width: 100%; border-collapse: collapse; background: white; }
        th, td { border: 1px solid #ddd; padding: 10px; }
        th { background: #f1e6d8; }
        button { padding: 8px 14px; cursor: pointer; }
        a { display: inline-block; margin-bottom: 16px; }
      
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
    </head>
    <body>
    
    
      <a href="/admin">رجوع للوحة المدير</a>
      <h1>تعديل إيميلات الموظفين</h1>
      <table>
        <thead>
          <tr>
            <th>الموظف</th>
            <th>اسم المستخدم</th>
            <th>الإيميل</th>
          </tr>
        </thead>
        <tbody>
          ${rows || `<tr><td colspan="3">لا يوجد موظفين</td></tr>`}
        </tbody>
      </table>
    </body>
    </html>
  `);
});

app.post("/admin/employee-email", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  const email = (req.body.email || "").trim();
  if (!id) {
    return res.status(400).send("رقم الموظف غير صحيح");
  }

  db.prepare(`
    UPDATE users
    SET email = ?
    WHERE id = ? AND role = 'employee'
  `).run(email, id);

  res.redirect("/admin/employee-emails");
});

// رابط موافقة/رفض الإجازة بنقرة واحدة من إيميل المدير (مُوقَّع، بدون تسجيل دخول)
app.get("/leave-approve", async (req, res) => {
  const id = parseInt(req.query.id, 10);
  const action = String(req.query.action || "").trim();
  const token = String(req.query.token || "").trim();

  function htmlPage(title, body, color = "#06264a") {
    return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${escapeHtml(title)}</title>
      <style>
        body{font-family:"Tajawal","Segoe UI",Arial,sans-serif;background:linear-gradient(180deg,#f1f5f9,#dbe5ee);margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
        .card{background:#fff;padding:34px 28px;border-radius:16px;box-shadow:0 6px 24px rgba(6,38,74,0.18);max-width:520px;text-align:center;border-top:6px solid ${color}}
        h1{color:${color};margin:0 0 12px;font-size:22px}
        p{color:#334155;line-height:1.7;margin:6px 0}
        a{color:#0ea5a4;text-decoration:none;font-weight:bold}
      </style></head><body><div class="card">${body}</div></body></html>`;
  }

  if (!id || !["approve", "reject"].includes(action)) {
    return res.status(400).send(htmlPage("رابط غير صالح", "<h1>❌ رابط غير صالح</h1><p>الرابط الذي ضغطت عليه ناقص أو غير مكتمل.</p>", "#b91c1c"));
  }

  if (!verifyLeaveAction(id, action, token)) {
    return res.status(403).send(htmlPage("رابط غير موثوق", "<h1>⛔ رابط غير موثوق</h1><p>قد يكون الرابط منتهي الصلاحية أو معدّلاً. يرجى الدخول للنظام والبت في الطلب يدويًا.</p>", "#b91c1c"));
  }

  const row = db
    .prepare(`
      SELECT lr.*, u.email AS emp_email, u.name AS emp_name, u.username AS emp_username
      FROM leave_requests lr
      JOIN users u ON lr.user_id = u.id
      WHERE lr.id = ?
    `)
    .get(id);

  if (!row) {
    return res.status(404).send(htmlPage("الطلب غير موجود", "<h1>الطلب غير موجود</h1><p>قد يكون الطلب قد حُذف.</p>", "#b91c1c"));
  }

  if (row.status !== "pending") {
    const statusLabel = row.status === "approved" ? "تمت الموافقة" : "تم الرفض";
    return res.send(
      htmlPage(
        "تم البت في الطلب مسبقًا",
        `<h1>ℹ️ تم البت في الطلب مسبقًا</h1>
         <p><strong>الموظف:</strong> ${escapeHtml(row.emp_name || "")}</p>
         <p><strong>التاريخ:</strong> ${escapeHtml(row.date)}</p>
         <p><strong>الحالة الحالية:</strong> ${statusLabel}</p>`,
        "#0ea5a4"
      )
    );
  }

  try {
    assertMonthUnlocked(getMonthFromDateText(row.date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") {
      return res.status(403).send(htmlPage("الشهر مغلق", `<h1>الشهر مغلق</h1><p>${escapeHtml(err.message)}</p>`, "#b91c1c"));
    }
    throw err;
  }

  const newStatus = action === "approve" ? "approved" : "rejected";
  db.prepare(`
    UPDATE leave_requests
    SET status = ?, decided_at = ?
    WHERE id = ?
  `).run(newStatus, new Date().toISOString(), id);

  if (
    newStatus === "approved" &&
    row.type === "early_departure" &&
    row.date === todayLocalYMD()
  ) {
    const attendanceRow = db
      .prepare("SELECT check_in, check_out FROM attendance WHERE user_id = ? AND date = ?")
      .get(row.user_id, row.date);
    if (attendanceRow && attendanceRow.check_in && !attendanceRow.check_out) {
      db.prepare("UPDATE attendance SET check_out = ? WHERE user_id = ? AND date = ?").run(
        toWallDateTimeString(new Date()),
        row.user_id,
        row.date
      );
    }
  }

  const employeeEmail =
    row.emp_email && row.emp_email.trim()
      ? row.emp_email.trim()
      : row.emp_username && row.emp_username.includes("@")
        ? row.emp_username.trim()
        : "";

  if (employeeEmail) {
    sendEmailAsync({
      to: employeeEmail,
      subject: newStatus === "approved" ? "تمت الموافقة على طلب الإذن" : "تم رفض طلب الإذن",
      html: `
        <h2>${newStatus === "approved" ? "تمت الموافقة على طلبك ✅" : "تم رفض طلبك ❌"}</h2>
        <p><strong>الموظف:</strong> ${escapeHtml(row.emp_name || "")}</p>
        <p><strong>النوع:</strong> ${row.type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"}</p>
        <p><strong>التاريخ:</strong> ${escapeHtml(row.date)}</p>
        <p><strong>السبب:</strong> ${escapeHtml(row.reason || "لم يتم ذكر سبب")}</p>
      `,
    });
  }

  createNotification({
    userId: row.user_id,
    title: newStatus === "approved" ? "تمت الموافقة على طلب الإذن" : "تم رفض طلب الإذن",
    content: `النوع: ${row.type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"} | التاريخ: ${row.date}`,
    type: newStatus === "approved" ? "success" : "warning",
    link: "/employee",
  });

  const headColor = newStatus === "approved" ? "#15803d" : "#b91c1c";
  const headIcon = newStatus === "approved" ? "✅" : "❌";
  const headText = newStatus === "approved" ? "تمت الموافقة على الطلب" : "تم رفض الطلب";

  return res.send(
    htmlPage(
      headText,
      `<h1>${headIcon} ${headText}</h1>
       <p><strong>الموظف:</strong> ${escapeHtml(row.emp_name || "")}</p>
       <p><strong>النوع:</strong> ${row.type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"}</p>
       <p><strong>التاريخ:</strong> ${escapeHtml(row.date)}</p>
       <p style="margin-top:14px"><a href="/admin">العودة إلى لوحة الإدارة</a></p>`,
      headColor
    )
  );
});

app.post("/admin/leave-request/:action", requireAdmin, async (req, res) => {
  const action = req.params.action;
  if (!["approve", "reject", "delete"].includes(action)) {
    return res.status(400).send("إجراء غير معروف");
  }

  const id = parseInt(req.body.id, 10);
  if (!id) {
    return res.status(400).send("معرّف غير صالح");
  }

  const row = db
    .prepare(`
      SELECT lr.*, u.email AS emp_email, u.name AS emp_name, u.username AS emp_username
      FROM leave_requests lr
      JOIN users u ON lr.user_id = u.id
      WHERE lr.id = ?
    `)
    .get(id);
  if (!row) {
    return res.status(404).send("الطلب غير موجود");
  }

  if (action === "delete") {
    try {
      assertMonthUnlocked(getMonthFromDateText(row.date));
    } catch (err) {
      if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
      throw err;
    }
    db.prepare("DELETE FROM leave_requests WHERE id = ?").run(id);
    return res.redirect("/admin");
  }

  try {
    assertMonthUnlocked(getMonthFromDateText(row.date));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  const newStatus = action === "approve" ? "approved" : "rejected";
  db.prepare(`
    UPDATE leave_requests
    SET status = ?, decided_at = ?
    WHERE id = ?
  `).run(newStatus, new Date().toISOString(), id);

  // عند اعتماد الانصراف المبكر لليوم الحالي، ننهي الدوام تلقائيًا
  // حتى لا يبقى الموظف ظاهرًا ضمن "المداومين الآن".
  if (
    newStatus === "approved" &&
    row.type === "early_departure" &&
    row.date === todayLocalYMD()
  ) {
    const attendanceRow = db
      .prepare("SELECT check_in, check_out FROM attendance WHERE user_id = ? AND date = ?")
      .get(row.user_id, row.date);

    if (attendanceRow && attendanceRow.check_in && !attendanceRow.check_out) {
      db.prepare("UPDATE attendance SET check_out = ? WHERE user_id = ? AND date = ?").run(
        toWallDateTimeString(new Date()),
        row.user_id,
        row.date
      );
    }
  }

  const employeeEmail =
    row.emp_email && row.emp_email.trim()
      ? row.emp_email.trim()
      : row.emp_username && row.emp_username.includes("@")
        ? row.emp_username.trim()
        : "";

  if (employeeEmail) {
    await sendEmail({
      to: employeeEmail,
      subject: newStatus === "approved" ? "تمت الموافقة على طلب الإذن" : "تم رفض طلب الإذن",
      html: `
        <h2>${newStatus === "approved" ? "تمت الموافقة على طلبك ✅" : "تم رفض طلبك ❌"}</h2>
        <p><strong>الموظف:</strong> ${row.emp_name}</p>
        <p><strong>النوع:</strong> ${row.type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"}</p>
        <p><strong>التاريخ:</strong> ${row.date}</p>
        <p><strong>السبب:</strong> ${row.reason || "لم يتم ذكر سبب"}</p>
      `,
    });
  }

  createNotification({
    userId: row.user_id,
    title: newStatus === "approved" ? "تمت الموافقة على طلب الإذن" : "تم رفض طلب الإذن",
    content: `النوع: ${row.type === "early_departure" ? "انصراف مبكر" : "غياب يوم كامل"} | التاريخ: ${row.date}`,
    type: newStatus === "approved" ? "success" : "warning",
    link: "/employee",
  });

  return res.redirect("/admin");
});

app.post("/raise-request", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  const requested = parseFloat(req.body.requested_salary);
  const reason = (req.body.reason || "").trim().substring(0, 300);
  if (Number.isNaN(requested) || requested <= 0) {
    return res.status(400).send("الراتب المطلوب غير صالح");
  }

  const cur = db.prepare("SELECT salary, email, name FROM users WHERE id = ?").get(user.id);
  const currentSalary = cur ? cur.salary : 0;
  if (requested <= currentSalary) {
    return res.send("يجب أن يكون المطلوب أكبر من الراتب الحالي");
  }

  db.prepare(`
    INSERT INTO salary_raise_requests (user_id, current_salary, requested_salary, reason, status, created_at)
    VALUES (?, ?, ?, ?, 'pending', ?)
  `).run(user.id, currentSalary, requested, reason, new Date().toISOString());

  const empEmail = cur && cur.email ? cur.email : "";
  const empName = (cur && cur.name) || user.name;

  if (empEmail) {
    sendEmailAsync({
      to: empEmail,
      subject: `📩 تم استلام طلب زيادة الراتب`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f1f5f9;padding:20px;border-radius:8px">
          <h2 style="color:#06264a">تم استلام طلبك</h2>
          <p>مرحبًا ${escapeHtml(empName)},</p>
          <p>تم استلام طلب زيادة راتبك وهو الآن قيد المراجعة من قِبَل الإدارة.</p>
          <p><b>الراتب الحالي:</b> ${formatMoney(currentSalary)} ر.س</p>
          <p><b>الراتب المطلوب:</b> ${formatMoney(requested)} ر.س</p>
          <p><b>السبب:</b> ${escapeHtml(reason || "-")}</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  const adminRecipients = getAdminRecipients();
  if (adminRecipients.length > 0) {
    sendEmailAsync({
      to: adminRecipients,
      subject: `📥 طلب زيادة راتب جديد — ${empName}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fef3c7;padding:20px;border-radius:8px">
          <h2 style="color:#a16207">طلب زيادة راتب جديد</h2>
          <p>الموظف: <b>${escapeHtml(empName)}</b></p>
          <p><b>الراتب الحالي:</b> ${formatMoney(currentSalary)} ر.س</p>
          <p><b>الراتب المطلوب:</b> ${formatMoney(requested)} ر.س</p>
          <p><b>السبب:</b> ${escapeHtml(reason || "-")}</p>
          <p>الرجاء مراجعة الطلب من لوحة الإدارة.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  res.redirect("/employee");
});

app.post("/admin/raise-request/:action", requireAdmin, (req, res) => {
  const action = req.params.action;
  if (!["approve", "reject"].includes(action)) {
    return res.status(400).send("إجراء غير معروف");
  }

  const id = parseInt(req.body.id, 10);
  if (!id) return res.status(400).send("معرّف غير صالح");

  const row = db.prepare("SELECT * FROM salary_raise_requests WHERE id = ?").get(id);
  if (!row) return res.status(404).send("الطلب غير موجود");
  if (row.status !== "pending") return res.status(400).send("تم البت في هذا الطلب مسبقًا");

  const newStatus = action === "approve" ? "approved" : "rejected";
  const apply = db.transaction(() => {
    db.prepare(
      "UPDATE salary_raise_requests SET status = ?, decided_at = ? WHERE id = ?"
    ).run(newStatus, new Date().toISOString(), id);
    if (newStatus === "approved") {
      db.prepare("UPDATE users SET salary = ? WHERE id = ?").run(
        row.requested_salary,
        row.user_id
      );
    }
  });
  apply();

  const empRow = db.prepare("SELECT name, email FROM users WHERE id = ?").get(row.user_id);
  if (empRow && empRow.email) {
    if (newStatus === "approved") {
      sendEmailAsync({
        to: empRow.email,
        subject: `✅ تمت الموافقة على طلب زيادة الراتب`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dcfce7;padding:20px;border-radius:8px">
            <h2 style="color:#15803d">تمت الموافقة على طلبك</h2>
            <p>مرحبًا ${escapeHtml(empRow.name)},</p>
            <p>تمت الموافقة على طلب زيادة راتبك.</p>
            <p><b>الراتب الجديد:</b> ${formatMoney(row.requested_salary)} ر.س</p>
            <p><b>الراتب السابق:</b> ${formatMoney(row.current_salary)} ر.س</p>
            <p>سيُطبَّق الراتب الجديد اعتبارًا من الآن.</p>
            <hr/>
            <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
          </div>
        `,
      });
    } else {
      sendEmailAsync({
        to: empRow.email,
        subject: `❌ تم رفض طلب زيادة الراتب`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fee2e2;padding:20px;border-radius:8px">
            <h2 style="color:#b91c1c">تم رفض طلبك</h2>
            <p>مرحبًا ${escapeHtml(empRow.name)},</p>
            <p>نأسف لإبلاغك بأن طلب زيادة الراتب لم تتم الموافقة عليه في الوقت الحالي.</p>
            <p><b>الراتب الحالي:</b> ${formatMoney(row.current_salary)} ر.س</p>
            <p><b>الراتب المطلوب:</b> ${formatMoney(row.requested_salary)} ر.س</p>
            <p>يمكنك مراجعة الإدارة لمزيد من التفاصيل.</p>
            <hr/>
            <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
          </div>
        `,
      });
    }
  }

  createNotification({
    userId: row.user_id,
    title: newStatus === "approved" ? "تمت الموافقة على طلب زيادة الراتب" : "تم رفض طلب زيادة الراتب",
    content:
      newStatus === "approved"
        ? `الراتب الجديد: ${formatMoney(row.requested_salary)} ر.س`
        : `الراتب المطلوب: ${formatMoney(row.requested_salary)} ر.س`,
    type: newStatus === "approved" ? "success" : "warning",
    link: "/employee",
  });

  res.redirect("/admin");
});

app.post("/advance-request", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") {
    return res.status(403).send("هذه الصفحة للموظفين فقط");
  }

  try {
    assertMonthUnlocked(currentMonth());
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }

  const amount = parseFloat(req.body.amount);
  const reason = (req.body.reason || "").trim().substring(0, 300);
  if (Number.isNaN(amount) || amount <= 0) {
    return res.status(400).send("المبلغ غير صالح");
  }

  db.prepare(`
    INSERT INTO advances (user_id, amount, reason, type, status, created_at)
    VALUES (?, ?, ?, 'requested', 'pending', ?)
  `).run(user.id, amount, reason, new Date().toISOString());

  const empRow = db.prepare("SELECT name, email FROM users WHERE id = ?").get(user.id);
  const empName = (empRow && empRow.name) || user.name;

  if (empRow && empRow.email) {
    sendEmailAsync({
      to: empRow.email,
      subject: `📩 تم استلام طلب السلفة — ${formatMoney(amount)} ر.س`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f1f5f9;padding:20px;border-radius:8px">
          <h2 style="color:#06264a">تم استلام طلبك</h2>
          <p>مرحبًا ${escapeHtml(empName)},</p>
          <p>تم استلام طلب السلفة الخاص بك وهو الآن قيد المراجعة من قِبَل الإدارة.</p>
          <p><b>المبلغ المطلوب:</b> ${formatMoney(amount)} ر.س</p>
          <p><b>السبب:</b> ${escapeHtml(reason || "-")}</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  const adminRecipients = getAdminRecipients();
  if (adminRecipients.length > 0) {
    sendEmailAsync({
      to: adminRecipients,
      subject: `📥 طلب سلفة جديد — ${empName}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fef3c7;padding:20px;border-radius:8px">
          <h2 style="color:#a16207">طلب سلفة جديد</h2>
          <p>الموظف: <b>${escapeHtml(empName)}</b></p>
          <p><b>المبلغ المطلوب:</b> ${formatMoney(amount)} ر.س</p>
          <p><b>السبب:</b> ${escapeHtml(reason || "-")}</p>
          <p>الرجاء مراجعة الطلب من لوحة الإدارة.</p>
          <hr/>
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  res.redirect("/employee");
});

function addHoursToAttendanceTime(value, hoursToAdd, dateText) {
  if (!value) return value;
  const parsed = parseStoredDateTime(value, dateText);
  if (!parsed) return value;

  parsed.setHours(parsed.getHours() + hoursToAdd);
  return toWallDateTimeString(parsed);
}

app.get("/admin/set-real-attendance-times", requireAdmin, (req, res) => {
  const date = req.query.date || todayDate();
  try {
    assertMonthUnlocked(getMonthFromDateText(String(date)));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }
  const fixes = [
  { name: "محمد صادق", check_in: "09:13" },
  { name: "وائل", check_in: "09:14" },
  { name: "هشام", check_in: "09:44", check_out: "17:15" },
];

  let rowsHtml = "";

  for (const fix of fixes) {
    const user = db
      .prepare(`
        SELECT id, name, username
        FROM users
        WHERE name = ?
           OR username = ?
           OR name LIKE ?
           OR username LIKE ?
        ORDER BY
          CASE
            WHEN name = ? THEN 0
            WHEN username = ? THEN 1
            ELSE 2
          END
        LIMIT 1
      `)
      .get(
        fix.name,
        fix.name,
        `%${fix.name}%`,
        `%${fix.name}%`,
        fix.name,
        fix.name
      );

    if (!user) {
      rowsHtml += `
        <tr>
          <td>${fix.name}</td>
          <td colspan="3" style="color:#b91c1c">لم يتم العثور على الموظف</td>
        </tr>
      `;
      continue;
    }

    const oldRow = db
      .prepare("SELECT check_in, check_out FROM attendance WHERE user_id = ? AND date = ?")
      .get(user.id, date);

    if (!oldRow) {
      rowsHtml += `
        <tr>
          <td>${escapeHtml(user.name || fix.name)}</td>
          <td colspan="3" style="color:#b91c1c">لا توجد بصمة لهذا التاريخ</td>
        </tr>
      `;
      continue;
    }

    const normalizedCheckIn = normalizeStoredDateTime(fix.check_in, date);
const normalizedCheckOut = fix.check_out
  ? normalizeStoredDateTime(fix.check_out, date)
  : null;

if (fix.check_out) {
  db.prepare(`
    UPDATE attendance
    SET check_in = ?, check_out = ?
    WHERE user_id = ? AND date = ?
  `).run(normalizedCheckIn, normalizedCheckOut, user.id, date);
} else {
  db.prepare(`
    UPDATE attendance
    SET check_in = ?
    WHERE user_id = ? AND date = ?
  `).run(normalizedCheckIn, user.id, date);
}

    rowsHtml += `
      <tr>
        <td>${escapeHtml(user.name || fix.name)}</td>
        <td>${oldRow.check_in || "-"}</td>
        <td style="color:#15803d;font-weight:bold">${fix.check_in}</td>
        <td>${fix.check_out || oldRow.check_out || "-"}</td>
      </tr>
    `;
  }

  res.send(`
    <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>ضبط البصمات الفعلية</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 25px; background:#faf7f2; }
          .box { background:white; padding:20px; border-radius:12px; border:1px solid #e5d6c3; max-width:800px; margin:auto; }
          table { width:100%; border-collapse:collapse; margin-top:15px; }
          th, td { border:1px solid #e5d6c3; padding:10px; text-align:center; }
          a { color:#7c5e3c; font-weight:bold; }
        
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
      </head>
      <body>
    
    
        <div class="box">
          <h2>✅ تم ضبط البصمات الفعلية</h2>
          <p>التاريخ: <b>${date}</b></p>
          <table>
            <tr>
              <th>الموظف</th>
              <th>الحضور قبل التعديل</th>
              <th>الحضور بعد التعديل</th>
              <th>الانصراف الحالي</th>
            </tr>
            ${rowsHtml}
          </table>
          <br>
          <a href="/admin">الرجوع للوحة المدير</a>
        </div>
      </body>
    </html>
  `);
});

app.get("/admin/fix-old-attendance-times", requireAdmin, (req, res) => {
  const date = req.query.date || todayDate();
  try {
    assertMonthUnlocked(getMonthFromDateText(String(date)));
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }
  const apply = req.query.apply === "1";
  const hours = 3;

  const rows = db
    .prepare("SELECT id, user_id, date, check_in, check_out FROM attendance WHERE date = ?")
    .all(date);

  let previewRows = "";
  let updated = 0;

  for (const row of rows) {
    const newCheckIn = addHoursToAttendanceTime(row.check_in, hours, row.date);
    const newCheckOut = addHoursToAttendanceTime(row.check_out, hours, row.date);

    if (apply) {
      db.prepare(`
        UPDATE attendance
        SET check_in = ?, check_out = ?
        WHERE id = ?
      `).run(newCheckIn, newCheckOut, row.id);
      updated++;
    }

    previewRows += `
      <tr>
        <td>${row.id}</td>
        <td>${row.user_id}</td>
        <td>${row.check_in || "-"}</td>
        <td>${newCheckIn || "-"}</td>
        <td>${row.check_out || "-"}</td>
        <td>${newCheckOut || "-"}</td>
      </tr>
    `;
  }

  res.send(`
    <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>تعديل أوقات البصمات</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 20px; background:#faf7f2; }
          .box { background:white; padding:20px; border-radius:12px; border:1px solid #e5d6c3; max-width:1000px; margin:auto; }
          table { width:100%; border-collapse:collapse; margin-top:15px; }
          th, td { border:1px solid #e5d6c3; padding:8px; text-align:center; }
          a { color:#7c5e3c; font-weight:bold; display:inline-block; margin-top:15px; }
          .danger { color:#b91c1c; font-weight:bold; }
          .success { color:#15803d; font-weight:bold; }
        
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
      </head>
      <body>
    
    
        <div class="box">
          <h2>🕘 تعديل أوقات البصمات السابقة</h2>
          <p>التاريخ: <b>${date}</b></p>
          <p>الإضافة: <b>3 ساعات</b></p>
          <p class="${apply ? "success" : "danger"}">
            ${apply ? `تم تعديل ${updated} سجل.` : "هذه معاينة فقط، لم يتم التعديل بعد."}
          </p>
          <table>
            <tr>
              <th>ID</th>
              <th>الموظف</th>
              <th>الحضور القديم</th>
              <th>الحضور بعد التعديل</th>
              <th>الانصراف القديم</th>
              <th>الانصراف بعد التعديل</th>
            </tr>
            ${previewRows || `<tr><td colspan="6">لا توجد بصمات لهذا التاريخ</td></tr>`}
          </table>
          ${
            apply
              ? `<a href="/admin">الرجوع للوحة المدير</a>`
              : `<a href="/admin/fix-old-attendance-times?date=${date}&apply=1" onclick="return confirm('متأكد؟ لا تضغط الرابط أكثر من مرة لنفس التاريخ')">تنفيذ التعديل الآن</a>
                 <br><a href="/admin">الرجوع للوحة المدير</a>`
          }
        </div>
      </body>
    </html>
  `);
});
function trendyolAuthHeader() {
  const apiKey = process.env.TRENDYOL_API_KEY || "";
  const apiSecret = process.env.TRENDYOL_API_SECRET || "";

  return "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
}

async function fetchTrendyolOrders({ startDate, endDate, maxPages, pageSize } = {}) {
  const supplierId = process.env.TRENDYOL_SUPPLIER_ID;

  if (!supplierId || !process.env.TRENDYOL_API_KEY || !process.env.TRENDYOL_API_SECRET) {
    throw new Error("مفاتيح ترينديول غير مكتملة في Render Environment");
  }

  const size = Math.min(Math.max(parseInt(pageSize || process.env.TRENDYOL_PAGE_SIZE || "200", 10) || 200, 1), 200);
  const pagesLimit = Math.min(Math.max(parseInt(maxPages || process.env.TRENDYOL_MAX_PAGES || "25", 10) || 25, 1), 100);
  const allOrders = [];
  let lastPayload = null;
  let totalPages = null;

  for (let page = 0; page < pagesLimit; page++) {
    const params = new URLSearchParams({
      startDate: String(startDate.getTime()),
      endDate: String(endDate.getTime()),
      page: String(page),
      size: String(size),
      orderByField: "CreatedDate",
      orderByDirection: "DESC",
    });

    const url = `https://api.trendyol.com/sapigw/suppliers/${supplierId}/orders?${params.toString()}`;

    const response = await fetch(url, {
      headers: {
        Authorization: trendyolAuthHeader(),
        "User-Agent": `${supplierId} - sales-dashboard`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Trendyol API Error ${response.status}: ${text}`);
    }

    const payload = await response.json();
    lastPayload = payload;
    const pageOrders = Array.isArray(payload) ? payload : payload.content || [];
    allOrders.push(...pageOrders);

    totalPages = Number.isFinite(Number(payload.totalPages)) ? Number(payload.totalPages) : totalPages;
    if (pageOrders.length < size) break;
    if (totalPages !== null && page + 1 >= totalPages) break;
  }

  if (Array.isArray(lastPayload)) return allOrders;

  return {
    ...(lastPayload || {}),
    content: allOrders,
    syncedPages: totalPages === null ? Math.ceil(allOrders.length / size) : Math.min(totalPages, pagesLimit),
    syncedOrders: allOrders.length,
  };
}
let latestTrendyolNewOrdersCount = 0;
let latestTrendyolNewOrdersUpdatedAt = null;

function isTrendyolNewOrder(order) {
  const status = String(order.status || order.shipmentPackageStatus || "").toLowerCase();

  return status.includes("created") || status.includes("picking");
}

async function updateTrendyolNewOrdersCount() {
  try {
    const now = new Date();

    const start = new Date(now);
    start.setDate(start.getDate() - 7);
    start.setHours(0, 0, 0, 0);

    const end = new Date(now);
    end.setHours(23, 59, 59, 999);

    const data = await fetchTrendyolOrders({
      startDate: start,
      endDate: end,
    });

    const orders = Array.isArray(data) ? data : data.content || [];

    latestTrendyolNewOrdersCount = orders.filter(isTrendyolNewOrder).length;
    latestTrendyolNewOrdersUpdatedAt = new Date();

    console.log("[TRENDYOL NEW ORDERS COUNT]", latestTrendyolNewOrdersCount);
  } catch (err) {
    console.error("[TRENDYOL NEW ORDERS COUNT ERROR]", err.message);
  }
}

setTimeout(() => {
  updateTrendyolNewOrdersCount();
}, 10000);

setInterval(() => {
  updateTrendyolNewOrdersCount();
}, 2 * 60 * 1000);
app.get("/employee/trendyol-new-orders-count", requireLogin, (req, res) => {
  const user = req.session.user;

  if (!user || user.role !== "employee") {
    return res.status(403).json({ error: "forbidden" });
  }

  res.json({
    count: latestTrendyolNewOrdersCount || 0,
    updatedAt: latestTrendyolNewOrdersUpdatedAt
      ? latestTrendyolNewOrdersUpdatedAt.toISOString()
      : null,
  });
});
function trendyolProductKey(line) {
  return String(
    line.barcode ||
      line.productCode ||
      line.merchantSku ||
      line.stockCode ||
      line.productName ||
      ""
  ).trim();
}

function productCostsTableByStore(storeKey = "trendyol") {
  return normalizeStoreKey(storeKey) === "second"
    ? "second_store_product_costs"
    : "trendyol_product_costs";
}

function getStoreProductCostsMap(storeKey = "trendyol") {
  const tableName = productCostsTableByStore(storeKey);
  const rows = db.prepare(`SELECT product_key, product_name, cost FROM ${tableName}`).all();
  const map = new Map();

  for (const row of rows) {
    map.set(row.product_key, {
      product_name: row.product_name,
      cost: Number(row.cost || 0),
    });
  }

  return map;
}

function getTrendyolProductCostsMap() {
  return getStoreProductCostsMap("trendyol");
}

function calculateTrendyolProfitForLine(line, costsMap, orderShippingShare) {
  const key = trendyolProductKey(line);
  const qty = Number(line.quantity || 1);
  const unitSale = Number(line.price || line.amount || line.totalPrice || 0);
  const saleTotal = unitSale * qty;

  const tax = saleTotal * 0.15;
  const commission = saleTotal * 0.10;
  const savedCost = costsMap.get(key);
  const unitCost = Number(savedCost ? savedCost.cost : 0);
  const totalCost = unitCost * qty;

  const profit = saleTotal - tax - commission - orderShippingShare - totalCost;

  return {
    key,
    qty,
    unitSale,
    saleTotal,
    tax,
    commission,
    shipping: orderShippingShare,
    unitCost,
    totalCost,
    profit,
  };
}

function calculateTrendyolProfitForOrder(order, costsMap) {
  const lines = order.lines || [];
  const shippingTotal = 8;
  const shippingPerLine = lines.length ? shippingTotal / lines.length : shippingTotal;

  let saleTotal = 0;
  let taxTotal = 0;
  let commissionTotal = 0;
  let shipping = 0;
  let costTotal = 0;
  let profitTotal = 0;

  for (const line of lines) {
    const calc = calculateTrendyolProfitForLine(line, costsMap, shippingPerLine);

    saleTotal += calc.saleTotal;
    taxTotal += calc.tax;
    commissionTotal += calc.commission;
    shipping += calc.shipping;
    costTotal += calc.totalCost;
    profitTotal += calc.profit;
  }

  return {
    saleTotal,
    taxTotal,
    commissionTotal,
    shipping,
    costTotal,
    profitTotal,
  };
}

app.post("/admin/trendyol-product-costs", requireAdmin, (req, res) => {
  const storeKey = normalizeStoreKey(req.body.store);
  const keys = Array.isArray(req.body.product_key)
    ? req.body.product_key
    : [req.body.product_key];

  const names = Array.isArray(req.body.product_name)
    ? req.body.product_name
    : [req.body.product_name];

  const costs = Array.isArray(req.body.cost)
    ? req.body.cost
    : [req.body.cost];

  const back = req.body.back || storeMeta(storeKey).salesPath;
  const tableName = productCostsTableByStore(storeKey);

  const stmt = db.prepare(`
    INSERT INTO ${tableName} (product_key, product_name, cost, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(product_key) DO UPDATE SET
      product_name = excluded.product_name,
      cost = excluded.cost,
      updated_at = excluded.updated_at
  `);

  for (let i = 0; i < keys.length; i++) {
    const key = String(keys[i] || "").trim();
    if (!key) continue;

    const name = String(names[i] || key).trim();
    const cost = Number(costs[i] || 0);

    stmt.run(key, name, Number.isFinite(cost) ? cost : 0, new Date().toISOString());
  }

  res.redirect(back);
});

function saveStoreNotifySetting({
  settingKey,
  legacySettingKey = "",
  rawUserIds,
  backUrl,
  successQuery,
  errorQuery,
}) {
  const back = String(backUrl || "/admin/trendyol-sales");
  const values = Array.isArray(rawUserIds) ? rawUserIds : [rawUserIds];
  const userIds = [...new Set(
    values
      .map((value) => parseInt(String(value || "").trim(), 10))
      .filter((id) => id && !Number.isNaN(id))
  )];

  if (!userIds.length) {
    setAppSetting(settingKey, "");
    if (legacySettingKey) setAppSetting(legacySettingKey, "");
    return appendQueryFlag(back, successQuery, "1");
  }

  const placeholders = userIds.map(() => "?").join(",");
  const employees = db
    .prepare(`SELECT id, role, email, username FROM users WHERE id IN (${placeholders})`)
    .all(...userIds);
  const byId = new Map(employees.map((emp) => [emp.id, emp]));

  for (const userId of userIds) {
    const employee = byId.get(userId);
    if (!employee || employee.role !== "employee") {
      return appendQueryFlag(back, errorQuery, "not_found");
    }

    const email = alertEmailOf(employee);
    if (!email) {
      return appendQueryFlag(back, errorQuery, "no_email");
    }
  }

  setAppSetting(settingKey, userIds.join(","));
  if (legacySettingKey) setAppSetting(legacySettingKey, String(userIds[0] || ""));
  return appendQueryFlag(back, successQuery, "1");
}

app.post("/admin/trendyol-loss-recipient", requireAdmin, (req, res) => {
  const keys = getStoreNotifySettingKeys(req.body.store_key);
  const redirectUrl = saveStoreNotifySetting({
    settingKey: keys.loss,
    legacySettingKey: keys.lossLegacy,
    rawUserIds: req.body.user_ids,
    backUrl: req.body.back,
    successQuery: "loss_notify_saved",
    errorQuery: "loss_notify_error",
  });

  return res.redirect(redirectUrl);
});

app.post("/admin/trendyol-daily-recipient", requireAdmin, (req, res) => {
  const keys = getStoreNotifySettingKeys(req.body.store_key);
  const redirectUrl = saveStoreNotifySetting({
    settingKey: keys.daily,
    legacySettingKey: keys.dailyLegacy,
    rawUserIds: req.body.user_ids,
    backUrl: req.body.back,
    successQuery: "daily_notify_saved",
    errorQuery: "daily_notify_error",
  });

  return res.redirect(redirectUrl);
});

app.post("/admin/store-send-loss-alerts", requireAdmin, async (req, res) => {
  const storeKey = normalizeStoreKey(req.body.store_key);
  const back = String(req.body.back || storeMeta(storeKey).salesPath);
  const keys = getStoreNotifySettingKeys(storeKey);
  const savedUrl = saveStoreNotifySetting({
    settingKey: keys.loss,
    legacySettingKey: keys.lossLegacy,
    rawUserIds: req.body.user_ids,
    backUrl: back,
    successQuery: "loss_notify_saved",
    errorQuery: "loss_notify_error",
  });
  if (savedUrl.includes("loss_notify_error=")) {
    return res.redirect(savedUrl);
  }

  const result = await sendStoreLossOrderAlerts(storeKey, true);

  let redirectUrl = appendQueryFlag(savedUrl, "manual_loss_sent", String(result.sent || 0));
  redirectUrl = appendQueryFlag(redirectUrl, "manual_loss_skipped", String(result.skipped || 0));
  if (result.reason) {
    redirectUrl = appendQueryFlag(redirectUrl, "manual_loss_error", result.reason);
  }
  return res.redirect(redirectUrl);
});

app.post("/admin/store-send-daily-report", requireAdmin, async (req, res) => {
  const storeKey = normalizeStoreKey(req.body.store_key);
  const back = String(req.body.back || storeMeta(storeKey).salesPath);
  const keys = getStoreNotifySettingKeys(storeKey);
  const savedUrl = saveStoreNotifySetting({
    settingKey: keys.daily,
    legacySettingKey: keys.dailyLegacy,
    rawUserIds: req.body.user_ids,
    backUrl: back,
    successQuery: "daily_notify_saved",
    errorQuery: "daily_notify_error",
  });
  if (savedUrl.includes("daily_notify_error=")) {
    return res.redirect(savedUrl);
  }

  const result = await sendStoreDailySalesReportIfDue(storeKey, {
    force: true,
    reportMode: "today_live",
  });

  let redirectUrl = appendQueryFlag(savedUrl, "manual_daily_sent", result.sent ? "1" : "0");
  if (result.reportDate) {
    redirectUrl = appendQueryFlag(redirectUrl, "manual_daily_date", result.reportDate);
  }
  if (result.reason) {
    redirectUrl = appendQueryFlag(redirectUrl, "manual_daily_error", result.reason);
  }
  return res.redirect(redirectUrl);
});



function tyMoney(value) {
  return Number(value || 0).toLocaleString("ar-SA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function tyDateText(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function tyDateAt(dateText, timeText) {
  return new Date(`${dateText}T${timeText}+03:00`);
}

function tyAddDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function tyRange(query) {
  const today = tyDateText(new Date());
  const range = query.range || "today";

  if (query.from && query.to) {
    return {
      label: `${query.from} إلى ${query.to}`,
      range: "custom",
      startDate: tyDateAt(query.from, "00:00:00"),
      endDate: tyDateAt(query.to, "23:59:59"),
    };
  }

  if (range === "today") {
    return { label: "اليوم", range, startDate: tyDateAt(today, "00:00:00"), endDate: tyDateAt(today, "23:59:59") };
  }

  if (range === "yesterday") {
    const y = tyDateText(tyAddDays(tyDateAt(today, "12:00:00"), -1));
    return { label: "أمس", range, startDate: tyDateAt(y, "00:00:00"), endDate: tyDateAt(y, "23:59:59") };
  }

  if (range === "30days") {
    const end = tyDateAt(today, "23:59:59");
    const start = tyAddDays(end, -29);
    return { label: "آخر 30 يوم", range, startDate: tyDateAt(tyDateText(start), "00:00:00"), endDate: end };
  }

  if (range === "month") {
    const [y, m] = today.split("-").map(Number);
    const first = `${y}-${String(m).padStart(2, "0")}-01`;
    const nextMonth = new Date(Date.UTC(y, m, 1));
    const last = tyDateText(tyAddDays(nextMonth, -1));
    return { label: "هذا الشهر", range, startDate: tyDateAt(first, "00:00:00"), endDate: tyDateAt(last, "23:59:59") };
  }

  if (range === "prevMonth") {
    const [y, m] = today.split("-").map(Number);
    const firstThisMonth = new Date(Date.UTC(y, m - 1, 1));
    const lastPrev = tyAddDays(firstThisMonth, -1);
    const lastPrevText = tyDateText(lastPrev);
    const [py, pm] = lastPrevText.split("-").map(Number);
    const firstPrev = `${py}-${String(pm).padStart(2, "0")}-01`;
    return { label: "الشهر السابق", range, startDate: tyDateAt(firstPrev, "00:00:00"), endDate: tyDateAt(lastPrevText, "23:59:59") };
  }

  return { label: "اليوم", range: "today", startDate: tyDateAt(today, "00:00:00"), endDate: tyDateAt(today, "23:59:59") };
}

function tyOrderTime(order) {
  const raw = order.orderDate || order.createdDate || order.packageCreationDate || order.lastModifiedDate;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function tyOrderTotal(order) {
  return Number(order.totalPrice || order.totalAmount || order.grossAmount || order.amount || 0);
}

function tyStatus(order) {
  return String(order.status || order.shipmentPackageStatus || "غير معروف");
}

function tyStatusLabel(status) {
  const s = String(status || "").toLowerCase();
  if (s.includes("created")) return "جديد";
  if (s.includes("picking")) return "قيد التجهيز";
  if (s.includes("shipped")) return "تم الشحن";
  if (s.includes("delivered")) return "تم التسليم";
  if (s.includes("cancel")) return "ملغي";
  if (s.includes("return")) return "مرتجع";
  if (s.includes("invoiced")) return "تمت الفوترة";
  return status || "غير معروف";
}

function tyCustomer(order) {
  return `${order.customerFirstName || ""} ${order.customerLastName || ""}`.trim();
}

function tyProductsText(order) {
  return (order.lines || [])
    .map((line) => `${line.productName || "-"} × ${line.quantity || 1}`)
    .join(" | ");
}

function tyOrdersArray(data) {
  if (Array.isArray(data)) return data;
  return data.content || [];
}

function tyCsvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function tyFilterOrders(orders, req) {
  const q = String(req.query.q || "").trim().toLowerCase();
  const status = String(req.query.status || "all");

  return orders.filter((order) => {
    const orderStatus = tyStatus(order);
    if (status !== "all" && orderStatus !== status) return false;

    if (!q) return true;

    const text = [
      order.orderNumber,
      tyCustomer(order),
      tyStatusLabel(orderStatus),
      tyProductsText(order),
    ].join(" ").toLowerCase();

    return text.includes(q);
  });
}

async function fetchStoreOrders(storeKey, { startDate, endDate }) {
  const key = normalizeStoreKey(storeKey);
  if (key === "second") {
    const data = await fetchSecondStoreOrders({ startDate, endDate });
    return normalizeSecondStoreOrders(data);
  }
  const data = await fetchTrendyolOrders({ startDate, endDate });
  return tyOrdersArray(data);
}

function storeLossLogTable(storeKey = "trendyol") {
  return normalizeStoreKey(storeKey) === "second"
    ? "second_store_loss_email_logs"
    : "trendyol_loss_email_logs";
}

function storeDailyLogTable(storeKey = "trendyol") {
  return normalizeStoreKey(storeKey) === "second"
    ? "second_store_daily_sales_report_logs"
    : "trendyol_daily_sales_report_logs";
}

async function sendStoreLossOrderAlerts(storeKey = "trendyol", force = false) {
  const key = normalizeStoreKey(storeKey);
  const meta = storeMeta(key);

  try {
    const recipients = getStoreLossRecipients(key);
    if (!recipients.length) {
      return { sent: 0, skipped: 0, lossOrders: 0, reason: "no_recipients" };
    }

    const todayText = tyDateText(new Date());
    const startText = tyDateText(tyAddDays(tyDateAt(todayText, "12:00:00"), -3));
    const startDate = tyDateAt(startText, "00:00:00");
    const endDate = tyDateAt(todayText, "23:59:59");

    const orders = (await fetchStoreOrders(key, { startDate, endDate })).filter(isTrendyolNewOrder);
    const costsMap = getStoreProductCostsMap(key);
    const logTable = storeLossLogTable(key);

    let sent = 0;
    let skipped = 0;
    let lossOrders = 0;

    for (const order of orders) {
      const orderNumber = String(order.orderNumber || order.id || "").trim();
      if (!orderNumber) continue;

      const orderProfit = calculateTrendyolProfitForOrder(order, costsMap);
      if (orderProfit.profitTotal >= 0) continue;
      lossOrders++;

      if (!force) {
        const logged = db.prepare(`SELECT id FROM ${logTable} WHERE order_number = ?`).get(orderNumber);
        if (logged) {
          skipped++;
          continue;
        }
      }

      const orderDateText = tyOrderTime(order)
        ? new Date(tyOrderTime(order)).toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" })
        : "-";
      const expenses = orderProfit.taxTotal + orderProfit.commissionTotal + orderProfit.shipping + orderProfit.costTotal;

      const result = await sendEmail({
        to: recipients,
        subject: `⚠️ خسارة في طلب جديد — ${meta.title} #${orderNumber}`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fff7ed;padding:22px;border-radius:12px;border:1px solid #fdba74">
            <h2 style="margin-top:0;color:#b91c1c">تنبيه خسارة في طلب جديد</h2>
            <p><b>المتجر:</b> ${meta.emoji} ${meta.title}</p>
            <p><b>رقم الطلب:</b> ${escapeHtml(orderNumber)}</p>
            <p><b>الحالة:</b> ${escapeHtml(tyStatusLabel(tyStatus(order)))}</p>
            <p><b>التاريخ:</b> ${escapeHtml(orderDateText)}</p>
            <p><b>العميل:</b> ${escapeHtml(tyCustomer(order) || "-")}</p>
            <table style="width:100%;border-collapse:collapse;margin-top:12px">
              <tr><td style="border:1px solid #fed7aa;padding:8px">المبيعات</td><td style="border:1px solid #fed7aa;padding:8px">${tyMoney(orderProfit.saleTotal)} ر.س</td></tr>
              <tr><td style="border:1px solid #fed7aa;padding:8px">المصاريف</td><td style="border:1px solid #fed7aa;padding:8px">${tyMoney(expenses)} ر.س</td></tr>
              <tr><td style="border:1px solid #fed7aa;padding:8px">صافي الخسارة</td><td style="border:1px solid #fed7aa;padding:8px;color:#b91c1c;font-weight:bold">${tyMoney(orderProfit.profitTotal)} ر.س</td></tr>
            </table>
            <p style="margin-top:10px;color:#475569;font-size:13px">المنتجات: ${escapeHtml(tyProductsText(order) || "-")}</p>
            <hr style="border:none;border-top:1px solid #fed7aa;margin:14px 0">
            <p style="font-size:12px;color:#7c2d12">${COMPANY_NAME}</p>
          </div>
        `,
      });

      if (result.sent) {
        sent++;
        db.prepare(`
          INSERT INTO ${logTable} (order_number, order_date, loss_value, recipient_email, sent_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(order_number) DO UPDATE SET
            order_date = excluded.order_date,
            loss_value = excluded.loss_value,
            recipient_email = excluded.recipient_email,
            sent_at = excluded.sent_at
        `).run(
          orderNumber,
          tyOrderTime(order) ? new Date(tyOrderTime(order)).toISOString() : null,
          Number(orderProfit.profitTotal || 0),
          recipients.join(", "),
          new Date().toISOString()
        );
      } else {
        skipped++;
      }
    }

    return { sent, skipped, lossOrders, reason: "", scannedNewOrders: orders.length };
  } catch (err) {
    console.error(`[${meta.title} LOSS ALERT ERROR]`, err.message);
    return { sent: 0, skipped: 0, lossOrders: 0, reason: err.message };
  }
}

async function sendStoreDailySalesReportIfDue(storeKey = "trendyol", options = {}) {
  const key = normalizeStoreKey(storeKey);
  const meta = storeMeta(key);
  const opts = typeof options === "boolean" ? { force: options } : options || {};
  const force = !!opts.force;
  const reportMode = opts.reportMode || (force ? "today_live" : "closed_day");

  try {
    const nowKsa = ksaNowInfo();
    const dailyLogTable = storeDailyLogTable(key);
    const pad = (n) => String(n).padStart(2, "0");
    const nowKsaDate = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const nowTimeText = `${pad(nowKsaDate.getUTCHours())}:${pad(nowKsaDate.getUTCMinutes())}:59`;
    const todayKsaText = nowKsa.date;
    let reportDate = todayKsaText;
    let startDate = tyDateAt(todayKsaText, "00:00:00");
    let endDate = tyDateAt(todayKsaText, nowTimeText);
    let periodLabel = "اليوم حتى الآن";
    let reportTitle = "تقرير مبيعات اليوم حتى الآن";
    let reportFooter = `تم احتساب التقرير من بداية اليوم حتى الساعة ${nowTimeText} حسب توقيت الرياض.`;

    if (reportMode !== "today_live") {
      if (!force && nowKsa.minutes > 59) {
        return { sent: false, reason: "outside_midnight_window", reportDate: null };
      }

      reportDate = tyDateText(tyAddDays(tyDateAt(todayKsaText, "12:00:00"), -1));
      startDate = tyDateAt(reportDate, "00:00:00");
      endDate = tyDateAt(reportDate, "23:59:59");
      periodLabel = "اليوم المنتهي";
      reportTitle = "تقرير مبيعات اليوم المنتهي";
      reportFooter = `تم احتساب التقرير من طلبات يوم ${reportDate} فقط حسب توقيت الرياض.`;

      const alreadySent = db.prepare(`SELECT id FROM ${dailyLogTable} WHERE report_date = ?`).get(reportDate);
      if (alreadySent) {
        return { sent: false, reason: "already_sent", reportDate };
      }
    }

    const recipients = getStoreDailyReportRecipients(key);
    if (!recipients.length) {
      return { sent: false, reason: "no_recipients", reportDate };
    }

    const orders = (await fetchStoreOrders(key, { startDate, endDate })).filter((order) => {
      const t = tyOrderTime(order);
      return t >= startDate.getTime() && t <= endDate.getTime();
    });
    const costsMap = getStoreProductCostsMap(key);

    let totalSales = 0;
    let totalTax = 0;
    let totalCommission = 0;
    let totalShipping = 0;
    let totalCost = 0;
    let totalProfit = 0;

    for (const order of orders) {
      const p = calculateTrendyolProfitForOrder(order, costsMap);
      totalSales += p.saleTotal;
      totalTax += p.taxTotal;
      totalCommission += p.commissionTotal;
      totalShipping += p.shipping;
      totalCost += p.costTotal;
      totalProfit += p.profitTotal;
    }

    const newOrdersCount = orders.filter(isTrendyolNewOrder).length;
    const expenses = totalTax + totalCommission + totalShipping + totalCost;
    const supplierDiscount = totalCost * 0.15;
    const actualProfit = totalProfit + supplierDiscount;

    const result = await sendEmail({
      to: recipients,
      subject: `📊 ${reportTitle} — ${meta.title} — ${reportDate}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f8fafc;padding:22px;border-radius:12px;border:1px solid #cbd5e1">
          <h2 style="margin-top:0;color:#06264a">${reportTitle}</h2>
          <p><b>المتجر:</b> ${meta.emoji} ${meta.title}</p>
          <p><b>تاريخ التقرير:</b> ${reportDate}</p>
          <table style="width:100%;border-collapse:collapse;margin-top:12px">
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#fff">عدد الطلبات الجديدة فقط</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold">${newOrdersCount}</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#fff">إجمالي مبيعات ${periodLabel}</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold">${tyMoney(totalSales)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#fff">إجمالي مصاريف ${periodLabel}</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:#b45309">${tyMoney(expenses)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#fff">صافي الربح ${periodLabel}</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:${totalProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(totalProfit)} ر.س</td></tr>
            <tr style="background:#f0fdf4"><td style="border:1px solid #dbe5ee;padding:9px;background:#f0fdf4">خصم المورد المكتسب (15% من التكلفة)</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:#0f766e">${tyMoney(supplierDiscount)} ر.س</td></tr>
            <tr style="background:#ecfdf5"><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;background:#ecfdf5">الربح الفعلي (ربح + خصم المورد)</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;font-size:16px;color:${actualProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(actualProfit)} ر.س</td></tr>
          </table>
          <p style="font-size:12px;color:#475569;margin-top:12px">${reportFooter}</p>
          <hr style="border:none;border-top:1px solid #dbe5ee;margin:14px 0">
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });

    if (!result.sent) {
      return { sent: false, reason: result.reason || "send_failed", reportDate };
    }

    if (reportMode !== "today_live") {
      db.prepare(`
        INSERT INTO ${dailyLogTable} (report_date, sent_at, recipients)
        VALUES (?, ?, ?)
        ON CONFLICT(report_date) DO UPDATE SET
          sent_at = excluded.sent_at,
          recipients = excluded.recipients
      `).run(reportDate, new Date().toISOString(), recipients.join(", "));
    }

    return {
      sent: true,
      reason: "",
      reportDate,
      reportMode,
      orders: orders.length,
      newOrdersCount,
      totalSales,
      expenses,
      totalProfit,
      totalCost,
      supplierDiscount,
      actualProfit,
    };
  } catch (err) {
    console.error(`[${meta.title} DAILY REPORT ERROR]`, err.message);
    return { sent: false, reason: err.message, reportDate: null };
  }
}

async function sendTrendyolLossOrderAlerts(force = false) {
  return sendStoreLossOrderAlerts("trendyol", force);
}

async function sendTrendyolDailySalesReportIfDue(force = false) {
  return sendStoreDailySalesReportIfDue("trendyol", force);
}

// ============ تقرير يومي موحد للمتجرين مجتمعَين ============
async function sendCombinedDailyReportIfDue(options = {}) {
  const opts = typeof options === "boolean" ? { force: options } : options || {};
  const force = !!opts.force;
  const reportMode = opts.reportMode || (force ? "today_live" : "closed_day");

  try {
    const nowKsa = ksaNowInfo();
    const pad = (n) => String(n).padStart(2, "0");
    const nowKsaDate = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const nowTimeText = `${pad(nowKsaDate.getUTCHours())}:${pad(nowKsaDate.getUTCMinutes())}:59`;
    const todayKsaText = nowKsa.date;
    let reportDate = todayKsaText;
    let startDate = tyDateAt(todayKsaText, "00:00:00");
    let endDate = tyDateAt(todayKsaText, nowTimeText);
    let periodLabel = "اليوم حتى الآن";
    let reportTitle = "تقرير مبيعات اليوم الموحد — المتجرين";
    let reportFooter = `تم احتساب التقرير من بداية اليوم حتى الساعة ${nowTimeText} حسب توقيت الرياض.`;

    if (reportMode !== "today_live") {
      if (!force && nowKsa.minutes > 59) {
        return { sent: false, reason: "outside_midnight_window", reportDate: null };
      }
      reportDate = tyDateText(tyAddDays(tyDateAt(todayKsaText, "12:00:00"), -1));
      startDate = tyDateAt(reportDate, "00:00:00");
      endDate = tyDateAt(reportDate, "23:59:59");
      periodLabel = "اليوم المنتهي";
      reportTitle = "تقرير مبيعات اليوم الموحد — المتجرين";
      reportFooter = `تم احتساب التقرير من طلبات يوم ${reportDate} فقط حسب توقيت الرياض.`;

      const alreadySent = db.prepare(`SELECT id FROM combined_daily_report_logs WHERE report_date = ?`).get(reportDate);
      if (alreadySent) {
        return { sent: false, reason: "already_sent", reportDate };
      }
    }

    // جلب المستلمين من المتجرين (اتحاد المستلمين)
    const trRecipients = getStoreDailyReportRecipients("trendyol");
    const secRecipients = getStoreDailyReportRecipients("second");
    const adminRecipients = getAdminRecipients();
    const allRecipients = [...new Set([...trRecipients, ...secRecipients, ...adminRecipients])];
    if (!allRecipients.length) {
      return { sent: false, reason: "no_recipients", reportDate };
    }

    // جلب بيانات ترينديول
    const trOrders = (await fetchStoreOrders("trendyol", { startDate, endDate })).filter((o) => {
      const t = tyOrderTime(o); return t >= startDate.getTime() && t <= endDate.getTime();
    });
    const trCostsMap = getStoreProductCostsMap("trendyol");
    let trSales = 0, trCost = 0, trProfit = 0, trOrderCount = 0;
    for (const o of trOrders) {
      const p = calculateTrendyolProfitForOrder(o, trCostsMap);
      trSales += p.saleTotal; trCost += p.costTotal; trProfit += p.profitTotal; trOrderCount++;
    }

    // جلب بيانات المتجر الثاني
    const secOrders = (await fetchStoreOrders("second", { startDate, endDate })).filter((o) => {
      const t = tyOrderTime(o); return t >= startDate.getTime() && t <= endDate.getTime();
    });
    const secCostsMap = getStoreProductCostsMap("second");
    let secSales = 0, secCost = 0, secProfit = 0, secOrderCount = 0;
    for (const o of secOrders) {
      const p = calculateTrendyolProfitForOrder(o, secCostsMap);
      secSales += p.saleTotal; secCost += p.costTotal; secProfit += p.profitTotal; secOrderCount++;
    }

    // الإجماليات المجمّعة
    const totalSales = trSales + secSales;
    const totalCost = trCost + secCost;
    const totalProfit = trProfit + secProfit;
    const totalOrders = trOrderCount + secOrderCount;
    const supplierDiscount = totalCost * 0.15;
    const actualProfit = totalProfit + supplierDiscount;
    const trSupplierDiscount = trCost * 0.15;
    const secSupplierDiscount = secCost * 0.15;

    const result = await sendEmail({
      to: allRecipients,
      subject: `📊 ${reportTitle} — ${reportDate}`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#f8fafc;padding:22px;border-radius:12px;border:1px solid #cbd5e1">
          <h2 style="margin-top:0;color:#06264a">📊 ${reportTitle}</h2>
          <p><b>تاريخ التقرير:</b> ${reportDate}</p>

          <h3 style="color:#0f766e;margin-top:18px">🏪 الإجمالي الموحد للمتجرين</h3>
          <table style="width:100%;border-collapse:collapse;margin-top:8px">
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#f8fafc">إجمالي الطلبات</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold">${totalOrders} طلب</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#f8fafc">إجمالي المبيعات ${periodLabel}</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold">${tyMoney(totalSales)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#f8fafc">إجمالي التكلفة</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:#b45309">${tyMoney(totalCost)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:9px;background:#f8fafc">صافي الربح ${periodLabel}</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:${totalProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(totalProfit)} ر.س</td></tr>
            <tr style="background:#f0fdf4"><td style="border:1px solid #dbe5ee;padding:9px;background:#f0fdf4">خصم المورد المكتسب (15% من التكلفة)</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;color:#0f766e">${tyMoney(supplierDiscount)} ر.س</td></tr>
            <tr style="background:#ecfdf5"><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;font-size:15px;background:#ecfdf5">✅ الربح الفعلي (ربح + خصم المورد)</td><td style="border:1px solid #dbe5ee;padding:9px;font-weight:bold;font-size:17px;color:${actualProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(actualProfit)} ر.س</td></tr>
          </table>

          <h3 style="color:#06264a;margin-top:22px">🛒 ترينديول</h3>
          <table style="width:100%;border-collapse:collapse;margin-top:8px">
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">الطلبات</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold">${trOrderCount} طلب</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">المبيعات</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold">${tyMoney(trSales)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">صافي الربح</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold;color:${trProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(trProfit)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f0fdf4">خصم المورد المكتسب (15%)</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold;color:#0f766e">${tyMoney(trSupplierDiscount)} ر.س</td></tr>
          </table>

          <h3 style="color:#7c3aed;margin-top:22px">🏬 المتجر الثاني</h3>
          <table style="width:100%;border-collapse:collapse;margin-top:8px">
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">الطلبات</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold">${secOrderCount} طلب</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">المبيعات</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold">${tyMoney(secSales)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f8fafc">صافي الربح</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold;color:${secProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(secProfit)} ر.س</td></tr>
            <tr><td style="border:1px solid #dbe5ee;padding:8px;background:#f0fdf4">خصم المورد المكتسب (15%)</td><td style="border:1px solid #dbe5ee;padding:8px;font-weight:bold;color:#0f766e">${tyMoney(secSupplierDiscount)} ر.س</td></tr>
          </table>

          <p style="font-size:12px;color:#475569;margin-top:16px">${reportFooter}</p>
          <hr style="border:none;border-top:1px solid #dbe5ee;margin:14px 0">
          <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
        </div>
      `,
    });

    if (!result.sent) {
      return { sent: false, reason: result.reason || "send_failed", reportDate };
    }

    if (reportMode !== "today_live") {
      db.prepare(`
        INSERT INTO combined_daily_report_logs (report_date, sent_at, recipients)
        VALUES (?, ?, ?)
        ON CONFLICT(report_date) DO UPDATE SET
          sent_at = excluded.sent_at,
          recipients = excluded.recipients
      `).run(reportDate, new Date().toISOString(), allRecipients.join(", "));
    }

    return {
      sent: true,
      reason: "",
      reportDate,
      reportMode,
      totalOrders,
      totalSales,
      totalProfit,
      supplierDiscount,
      actualProfit,
    };
  } catch (err) {
    console.error("[COMBINED DAILY REPORT ERROR]", err.message);
    return { sent: false, reason: err.message, reportDate: null };
  }
}

app.get("/admin/trendyol-sync", requireReportAccess(REPORT_KEYS.TRENDYOL), async (req, res) => {
  try {
    const range = getStoreSyncRange("trendyol");
    await fetchTrendyolOrders({
      startDate: range.startDate,
      endDate: range.endDate,
    });
    saveStoreSyncCheckpoint("trendyol", range.endDate);
    await updateTrendyolNewOrdersCount();
    return res.redirect("/admin/trendyol-sales?sync=1&sync_full=1");
  } catch (err) {
    console.error("[TRENDYOL MANUAL SYNC ERROR]", err.message);
    return res.redirect("/admin/trendyol-sales?sync_error=1");
  }
});
app.get("/admin/second-store-sync", requireReportAccess(REPORT_KEYS.SECOND_STORE), async (req, res) => {
  try {
    const range = getStoreSyncRange("second");
    await fetchSecondStoreOrders({
      startDate: range.startDate,
      endDate: range.endDate,
    });
    saveStoreSyncCheckpoint("second", range.endDate);
    return res.redirect("/admin/second-store-sales?sync=1&sync_full=1");
  } catch (err) {
    console.error("[SECOND STORE MANUAL SYNC ERROR]", err.message);
    return res.redirect("/admin/second-store-sales?sync_error=1");
  }
});

app.get("/admin/trendyol-sales/export.csv", requireLogin, async (req, res) => {
  try {
    const key = normalizeStoreKey(req.query.store);
    const meta = storeMeta(key);
    if (
      req.session.user.role !== "admin" &&
      !canUserViewReport(req.session.user.id, meta.reportKey)
    ) {
      return res.status(403).send("غير مسموح لك الوصول لهذا التقرير");
    }

    const range = tyRange(req.query);
    const orders = tyFilterOrders(
      await fetchStoreOrders(key, { startDate: range.startDate, endDate: range.endDate }),
      req
    );
    const costsMap = getStoreProductCostsMap(key);

    const rows = [
      ["رقم الطلب", "التاريخ", "العميل", "الحالة", "المنتجات", "المبيعات", "الضريبة", "العمولة", "الشحن", "التكلفة", "الربح"],
    ];

    for (const order of orders) {
      const profit = calculateTrendyolProfitForOrder(order, costsMap);
      rows.push([
        order.orderNumber || "",
        new Date(tyOrderTime(order)).toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" }),
        tyCustomer(order),
        tyStatusLabel(tyStatus(order)),
        tyProductsText(order),
        profit.saleTotal,
        profit.taxTotal,
        profit.commissionTotal,
        profit.shipping,
        profit.costTotal,
        profit.profitTotal,
      ]);
    }

    const csv = rows.map((row) => row.map(tyCsvCell).join(",")).join("\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const filePrefix = key === "second" ? "second-store-sales" : "trendyol-sales";
    res.setHeader("Content-Disposition", `attachment; filename="${filePrefix}-${tyDateText(new Date())}.csv"`);
    res.send("\ufeff" + csv);
  } catch (err) {
    console.error("[TRENDYOL CSV ERROR]", err);
    const key = normalizeStoreKey(req.query.store);
    res.status(500).send(`تعذر تصدير تقرير ${storeMeta(key).title}: ` + err.message);
  }
});

app.get("/admin/second-store-sales/export.csv", requireReportAccess(REPORT_KEYS.SECOND_STORE), (req, res) => {
  const params = new URLSearchParams(req.query);
  params.set("store", "second");
  return res.redirect(`/admin/trendyol-sales/export.csv?${params.toString()}`);
});

app.get("/admin/trendyol-sales", requireLogin, async (req, res) => {
  try {
    const storeKey = normalizeStoreKey(req.query.store);
    const currentStore = storeMeta(storeKey);
    if (
      req.session.user.role !== "admin" &&
      !canUserViewReport(req.session.user.id, currentStore.reportKey)
    ) {
      return res.status(403).send("غير مسموح لك الوصول لهذا التقرير");
    }

    const range = tyRange(req.query);
    const apiOrders = await fetchStoreOrders(storeKey, {
      startDate: range.startDate,
      endDate: range.endDate,
    });

    const startMs = range.startDate.getTime();
    const endMs = range.endDate.getTime();

    const periodOrders = apiOrders.filter((order) => {
      const t = tyOrderTime(order);
      return t >= startMs && t <= endMs;
    });

    const allStatuses = Array.from(new Set(periodOrders.map((order) => tyStatus(order))));
    const orders = tyFilterOrders(periodOrders, req);
    const costsMap = getStoreProductCostsMap(storeKey);
    const trendyolEmployees = db
      .prepare("SELECT id, name, username, email FROM users WHERE role = 'employee' ORDER BY name ASC")
      .all();

    const notifyBackUrl = currentStore.salesPath;
    const selectedLossNotifyEmployees = getStoreLossNotifyEmployees(storeKey);
    const selectedDailyNotifyEmployees = getStoreDailyReportNotifyEmployees(storeKey);
    const selectedLossNotifyIds = new Set(selectedLossNotifyEmployees.map((emp) => emp.id));
    const selectedDailyNotifyIds = new Set(selectedDailyNotifyEmployees.map((emp) => emp.id));

    function buildNotifyOptions(selectedIds) {
      return trendyolEmployees
        .map((emp) => {
          const email = alertEmailOf(emp);
          return `<option value="${emp.id}" ${selectedIds.has(emp.id) ? "selected" : ""} ${
            email ? "" : "disabled"
          }>${escapeHtml(emp.name)} (${escapeHtml(emp.username)})${
            email ? ` — ${escapeHtml(email)}` : " — بدون إيميل"
          }</option>`;
        })
        .join("");
    }

    const lossNotifyOptionsHtml = buildNotifyOptions(selectedLossNotifyIds);
    const dailyNotifyOptionsHtml = buildNotifyOptions(selectedDailyNotifyIds);

    function renderNotifyAlert(successKey, errorKey) {
      if (req.query[successKey]) {
        return '<div style="margin-top:12px;background:#dcfce7;border:1px solid #86efac;color:#15803d;padding:10px 12px;border-radius:10px;font-weight:bold">✅ تم حفظ المستلمين بنجاح.</div>';
      }

      const err = req.query[errorKey];
      if (err === "no_email") {
        return '<div style="margin-top:12px;background:#fee2e2;border:1px solid #fca5a5;color:#b91c1c;padding:10px 12px;border-radius:10px;font-weight:bold">⚠️ الموظف المختار لا يملك بريدًا إلكترونيًا صالحًا.</div>';
      }
      if (err === "not_found") {
        return '<div style="margin-top:12px;background:#fee2e2;border:1px solid #fca5a5;color:#b91c1c;padding:10px 12px;border-radius:10px;font-weight:bold">⚠️ الموظف المحدد غير موجود.</div>';
      }
      if (err === "invalid") {
        return '<div style="margin-top:12px;background:#fee2e2;border:1px solid #fca5a5;color:#b91c1c;padding:10px 12px;border-radius:10px;font-weight:bold">⚠️ قيمة الموظف غير صحيحة.</div>';
      }

      return "";
    }

    const lossNotifyAlertHtml = renderNotifyAlert("loss_notify_saved", "loss_notify_error");
    const dailyNotifyAlertHtml = renderNotifyAlert("daily_notify_saved", "daily_notify_error");
    const lastDailyReport = db
      .prepare(`SELECT report_date, sent_at FROM ${storeDailyLogTable(storeKey)} ORDER BY id DESC LIMIT 1`)
      .get();

    function formatRecipientsText(employees) {
      if (!employees.length) return "غير محدد (سيتم الإرسال للمدير فقط)";
      return employees
        .map(
          (emp) =>
            `${escapeHtml(emp.name)} (${escapeHtml(emp.username)}) — ${escapeHtml(emp.email)}`
        )
        .join("<br />");
    }

    const selectedLossNotifyText = formatRecipientsText(selectedLossNotifyEmployees);
    const selectedDailyNotifyText = formatRecipientsText(selectedDailyNotifyEmployees);

    const manualLossSendText =
      req.query.manual_loss_sent || req.query.manual_loss_error
        ? `<div style="margin-top:12px;background:${req.query.manual_loss_error ? "#fee2e2" : "#ecfeff"};border:1px solid ${req.query.manual_loss_error ? "#fca5a5" : "#a5f3fc"};color:${req.query.manual_loss_error ? "#b91c1c" : "#0f766e"};padding:10px 12px;border-radius:10px;font-weight:bold">` +
          (req.query.manual_loss_error
            ? `⚠️ فشل إرسال تنبيهات الخسارة: ${escapeHtml(String(req.query.manual_loss_error))}`
            : `✅ تم تنفيذ الإرسال اليدوي: مرسل ${escapeHtml(String(req.query.manual_loss_sent || "0"))} | متخطى ${escapeHtml(String(req.query.manual_loss_skipped || "0"))}`) +
          `</div>`
        : "";

    const manualDailySendText =
      req.query.manual_daily_sent || req.query.manual_daily_error
        ? `<div style="margin-top:12px;background:${req.query.manual_daily_error ? "#fee2e2" : "#ecfeff"};border:1px solid ${req.query.manual_daily_error ? "#fca5a5" : "#a5f3fc"};color:${req.query.manual_daily_error ? "#b91c1c" : "#0f766e"};padding:10px 12px;border-radius:10px;font-weight:bold">` +
          (req.query.manual_daily_error
            ? `⚠️ فشل إرسال التقرير اليومي: ${escapeHtml(String(req.query.manual_daily_error))}`
            : `✅ تم إرسال التقرير اليومي يدويًا ${req.query.manual_daily_date ? `(${escapeHtml(String(req.query.manual_daily_date))})` : ""}`) +
          `</div>`
        : "";

    const lastDailyReportText = lastDailyReport
      ? `${escapeHtml(lastDailyReport.report_date)} — ${new Date(lastDailyReport.sent_at).toLocaleString("ar-SA", {
          timeZone: "Asia/Riyadh",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`
      : "لم يتم إرسال تقرير يومي حتى الآن";
    const canManageNotifySettings = req.session.user && req.session.user.role === "admin";

    let totalSales = 0;
    let totalTax = 0;
    let totalCommission = 0;
    let totalShipping = 0;
    let totalCost = 0;
    let totalProfit = 0;
    let totalItems = 0;
    let maxOrder = 0;
    let minOrder = orders.length ? Infinity : 0;

    const statusMap = new Map();
    const productMap = new Map();
    const dailyMap = new Map();

    for (const order of orders) {
      const orderProfit = calculateTrendyolProfitForOrder(order, costsMap);
      const orderTotal = orderProfit.saleTotal || tyOrderTotal(order);

      totalSales += orderProfit.saleTotal;
      totalTax += orderProfit.taxTotal;
      totalCommission += orderProfit.commissionTotal;
      totalShipping += orderProfit.shipping;
      totalCost += orderProfit.costTotal;
      totalProfit += orderProfit.profitTotal;

      maxOrder = Math.max(maxOrder, orderTotal);
      minOrder = Math.min(minOrder, orderTotal);

      const status = tyStatus(order);
      statusMap.set(status, (statusMap.get(status) || 0) + 1);

      const day = tyDateText(new Date(tyOrderTime(order)));
      const dayRow = dailyMap.get(day) || { date: day, orders: 0, sales: 0, profit: 0 };
      dayRow.orders += 1;
      dayRow.sales += orderProfit.saleTotal;
      dayRow.profit += orderProfit.profitTotal;
      dailyMap.set(day, dayRow);

      const lines = order.lines || [];
      const shippingPerLine = lines.length ? 8 / lines.length : 8;

      for (const line of lines) {
        const calc = calculateTrendyolProfitForLine(line, costsMap, shippingPerLine);
        totalItems += calc.qty;

        const key = calc.key || line.productName || "unknown";
        const item = productMap.get(key) || {
          key,
          name: line.productName || key,
          quantity: 0,
          sales: 0,
          tax: 0,
          commission: 0,
          shipping: 0,
          cost: 0,
          profit: 0,
          unitCost: calc.unitCost,
        };

        item.quantity += calc.qty;
        item.sales += calc.saleTotal;
        item.tax += calc.tax;
        item.commission += calc.commission;
        item.shipping += calc.shipping;
        item.cost += calc.totalCost;
        item.profit += calc.profit;
        item.unitCost = calc.unitCost;
        productMap.set(key, item);
      }
    }

    if (minOrder === Infinity) minOrder = 0;

    const avgOrder = orders.length ? totalSales / orders.length : 0;
const SUPPLIER_REBATE_RATE = 0.15;
const MONTHLY_FIXED_EXPENSES = 19300;
const BUSINESS_DAYS_IN_MONTH = 30;

const rebateProfit = totalCost * SUPPLIER_REBATE_RATE;
const currentNetProfit = totalProfit;
const actualNetProfit = rebateProfit + currentNetProfit;

const dailyFixedExpenses = MONTHLY_FIXED_EXPENSES / BUSINESS_DAYS_IN_MONTH;
const targetDailyCost = dailyFixedExpenses / SUPPLIER_REBATE_RATE;

const salesToCostRatio = totalCost > 0 ? totalSales / totalCost : 0;
const targetDailySales = salesToCostRatio > 0 ? salesToCostRatio * targetDailyCost : 0;

const remainingSalesToTarget = targetDailySales > 0
  ? Math.max(0, targetDailySales - totalSales)
  : 0;

const targetAchieved = targetDailySales > 0 && totalSales >= targetDailySales;

const targetDailySalesText = targetDailySales > 0
  ? tyMoney(targetDailySales)
  : "—";

const remainingSalesToTargetText = targetDailySales <= 0
  ? "أدخل تكاليف المنتجات أولًا"
  : targetAchieved
    ? "تم تحقيق الهدف!"
    : tyMoney(remainingSalesToTarget);
    const queryWithoutStatus = new URLSearchParams(req.query);
    queryWithoutStatus.delete("status");

    const statusButtonsHtml = [
      `<a href="${currentStore.salesPath}?${queryWithoutStatus.toString()}&status=all" class="filter-pill">الكل</a>`,
      ...allStatuses.map((status) => {
        const params = new URLSearchParams(req.query);
        params.set("status", status);
        return `<a href="${currentStore.salesPath}?${params.toString()}" class="filter-pill">${escapeHtml(tyStatusLabel(status))}</a>`;
      }),
    ].join("");

    const statusCardsHtml =
      Array.from(statusMap.entries())
        .map(([status, count]) => `
          <div class="trend-card small">
            <div class="trend-label">${escapeHtml(tyStatusLabel(status))}</div>
            <div class="trend-value">${count}</div>
          </div>
        `)
        .join("") || `<p>لا توجد حالات للطلبات.</p>`;

    const productCostsRowsHtml =
      Array.from(productMap.values())
        .sort((a, b) => b.quantity - a.quantity)
        .map((p) => `
          <tr>
            <td>
              ${escapeHtml(p.name)}
              <input type="hidden" name="product_key" value="${escapeHtml(p.key)}">
              <input type="hidden" name="product_name" value="${escapeHtml(p.name)}">
            </td>
            <td>${p.quantity}</td>
            <td>${tyMoney(p.sales)}</td>
            <td>
              <input type="number" step="0.01" name="cost" value="${p.unitCost || 0}" style="width:90px;text-align:center">
            </td>
            <td>${tyMoney(p.tax)}</td>
            <td>${tyMoney(p.commission)}</td>
            <td>${tyMoney(p.shipping)}</td>
            <td style="font-weight:bold;color:${p.profit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(p.profit)}</td>
          </tr>
        `)
        .join("") || `<tr><td colspan="8">لا توجد منتجات في الفترة المحددة</td></tr>`;

    const dailyRowsHtml =
      Array.from(dailyMap.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => `
          <tr>
            <td>${d.date}</td>
            <td>${d.orders}</td>
            <td>${tyMoney(d.sales)}</td>
            <td style="font-weight:bold;color:${d.profit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(d.profit)}</td>
          </tr>
        `)
        .join("") || `<tr><td colspan="4">لا توجد بيانات أيام</td></tr>`;

    const orderRowsHtml =
      orders
        .map((order) => {
          const orderProfit = calculateTrendyolProfitForOrder(order, costsMap);

          const orderDate = tyOrderTime(order)
            ? new Date(tyOrderTime(order)).toLocaleString("ar-SA", {
                timeZone: "Asia/Riyadh",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })
            : "-";

          const itemCount = (order.lines || []).reduce((sum, line) => sum + Number(line.quantity || 1), 0);

          const lines = order.lines || [];
          const shippingPerLine = lines.length ? 8 / lines.length : 8;

          const products = lines
            .map((line) => {
              const calc = calculateTrendyolProfitForLine(line, costsMap, shippingPerLine);

              return `
                <div style="border-bottom:1px dashed #dbe5ee;padding:6px 0">
                  <b>${escapeHtml(line.productName || "-")}</b> × ${calc.qty}<br>
                  بيع: ${tyMoney(calc.saleTotal)} |
                  تكلفة: ${tyMoney(calc.totalCost)} |
                  ربح: <b style="color:${calc.profit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(calc.profit)}</b>
                </div>
              `;
            })
            .join("");

          return `
            <tr>
              <td>
                <details>
                  <summary style="cursor:pointer;color:#14a39a;font-weight:bold">
                    ${escapeHtml(order.orderNumber || "-")}
                  </summary>
                  <div style="margin-top:10px;font-size:13px;line-height:1.8">
                    العميل: ${escapeHtml(tyCustomer(order) || "-")}<br>
                    الحالة: ${escapeHtml(tyStatusLabel(tyStatus(order)))}<br>
                    القطع: ${itemCount}<br>
                    ${products || "-"}
                  </div>
                </details>
              </td>
              <td>${orderDate}</td>
              <td>${escapeHtml(tyCustomer(order) || "-")}</td>
              <td>${escapeHtml(tyStatusLabel(tyStatus(order)))}</td>
              <td>${itemCount}</td>
              <td>${tyMoney(orderProfit.saleTotal)}</td>
              <td>${tyMoney(orderProfit.taxTotal)}</td>
              <td>${tyMoney(orderProfit.commissionTotal)}</td>
              <td>${tyMoney(orderProfit.shipping)}</td>
              <td>${tyMoney(orderProfit.costTotal)}</td>
              <td style="font-weight:bold;color:${orderProfit.profitTotal >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(orderProfit.profitTotal)}</td>
            </tr>
          `;
        })
        .join("") || `<tr><td colspan="11">لا توجد طلبات حسب الفلتر الحالي</td></tr>`;

    const mobileCardsHtml =
      orders
        .map((order) => {
          const p = calculateTrendyolProfitForOrder(order, costsMap);
          const orderDate = tyOrderTime(order)
            ? new Date(tyOrderTime(order)).toLocaleString("ar-SA", {
                timeZone: "Asia/Riyadh",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })
            : "-";

          return `
            <div class="mobile-order-card">
              <div style="display:flex;justify-content:space-between;gap:8px">
                <b style="color:#14a39a">${escapeHtml(order.orderNumber || "-")}</b>
                <b>${tyMoney(p.saleTotal)}</b>
              </div>
              <p><b>التاريخ:</b> ${orderDate}</p>
              <p><b>العميل:</b> ${escapeHtml(tyCustomer(order) || "-")}</p>
              <p><b>الحالة:</b> ${escapeHtml(tyStatusLabel(tyStatus(order)))}</p>
              <p><b>الضريبة:</b> ${tyMoney(p.taxTotal)} | <b>العمولة:</b> ${tyMoney(p.commissionTotal)}</p>
              <p><b>الشحن:</b> ${tyMoney(p.shipping)} | <b>التكلفة:</b> ${tyMoney(p.costTotal)}</p>
              <p><b>الربح:</b> <span style="color:${p.profitTotal >= 0 ? "#15803d" : "#b91c1c"};font-weight:bold">${tyMoney(p.profitTotal)}</span></p>
              <details>
                <summary>عرض الأصناف</summary>
                <div style="margin-top:8px">${tyProductsText(order) || "-"}</div>
              </details>
            </div>
          `;
        })
        .join("") || `<p>لا توجد طلبات حسب الفلتر الحالي</p>`;

    const csvParams = new URLSearchParams(req.query).toString();

    res.send(
      layoutForUser(
        `مبيعات ${currentStore.title}`,
        `
          <style>
            .trend-grid {
              display:grid;
              grid-template-columns:repeat(auto-fit,minmax(150px,1fr));
              gap:12px;
              margin:15px 0;
            }
            .trend-card {
              background:#f8fafc;
              border:1px solid #dbe5ee;
              border-radius:14px;
              padding:14px;
              text-align:center;
            }
            .trend-card.small { padding:10px; }
            .trend-label {
              color:#475569;
              font-size:13px;
              margin-bottom:8px;
            }
            .trend-value {
              color:#06264a;
              font-weight:900;
              font-size:24px;
            }
            .filter-row {
              display:flex;
              gap:8px;
              flex-wrap:wrap;
              align-items:end;
            }
            .filter-row input,
            .filter-row select {
              padding:10px;
              border:1px solid #e5d6c3;
              border-radius:10px;
            }
            .filter-pill {
              display:inline-block;
              margin:4px;
              padding:8px 12px;
              border-radius:999px;
              background:#eef6f6;
              color:#0f766e;
              text-decoration:none;
              font-weight:bold;
              border:1px solid #bde7e3;
            }
            .mobile-orders { display:none; }
            .mobile-order-card {
              border:1px solid #dbe5ee;
              border-radius:14px;
              padding:12px;
              margin:10px 0;
              background:white;
              box-shadow:0 4px 14px rgba(0,0,0,0.06);
            }
            .wide-scroll { overflow-x:auto; }
            .trendyol-hero {
              background: linear-gradient(135deg, #06264a 0%, #0f766e 100%);
              border-radius: 20px;
              padding: 18px;
              color: white;
              display: grid;
              grid-template-columns: 1fr auto;
              gap: 14px;
              align-items: center;
            }
            .trendyol-hero h1 {
              margin: 0;
              font-size: 28px;
              color: white;
            }
            .trendyol-hero p {
              margin: 6px 0 0;
              color: #c7f9f1;
              font-size: 14px;
            }
            .hero-actions {
              display: flex;
              gap: 10px;
              flex-wrap: wrap;
            }
            .hero-actions a {
              display: inline-flex;
              align-items: center;
              justify-content: center;
              min-height: 40px;
              padding: 0 14px;
              border-radius: 10px;
              text-decoration: none;
              font-weight: bold;
              border: 1px solid rgba(255,255,255,0.25);
              color: white;
              background: rgba(255,255,255,0.12);
            }
            .control-card {
              background: #f8fafc;
              border: 1px solid #dbe5ee;
              border-radius: 16px;
              padding: 14px;
              margin-top: 14px;
            }
            .control-grid {
              display: grid;
              grid-template-columns: minmax(0,1fr) auto;
              gap: 10px;
              align-items: end;
            }
            .notify-current {
              background: #ecfeff;
              border: 1px solid #a5f3fc;
              color: #0f766e;
              border-radius: 10px;
              padding: 10px 12px;
              font-size: 13px;
              margin-bottom: 10px;
              line-height: 1.8;
            }
            .status-note {
              color: #64748b;
              font-size: 13px;
              margin-top: 8px;
            }
            @media (max-width: 700px) {
              .trendyol-hero {
                grid-template-columns: 1fr;
              }
              .hero-actions {
                width: 100%;
              }
              .hero-actions a {
                flex: 1 1 auto;
              }
              .control-grid {
                grid-template-columns: 1fr;
              }
              .filter-row > div {
                width: 100%;
              }
              .filter-row button,
              .filter-row a {
                width: 100%;
                text-align: center;
              }
              .desktop-orders { display:none; }
              .mobile-orders { display:block; }
            }
          
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>

          <div class="trendyol-hero">
            <div>
              <h1>${currentStore.emoji} مبيعات ${currentStore.title}</h1>
              <p>لوحة متابعة المبيعات والأرباح والتنبيهات بشكل يومي ومباشر.</p>
            </div>
            <div class="hero-actions">
              <a href="/admin">الرجوع للوحة المدير</a>
              <a href="${currentStore.exportPath}?${csvParams}">⬇️ تصدير CSV</a>
              <a href="${currentStore.syncPath}">🔄 مزامنة الآن</a>
            </div>
          </div>

          <div class="control-card">
            <h2 style="margin:0 0 10px">⚙️ إعدادات إشعارات ${currentStore.title}</h2>
            <div class="notify-current">
              <b>مستلم تنبيهات الخسارة:</b>
              ${selectedLossNotifyText}
              <br />
              <b>مستلم التقرير الصباحي:</b>
              ${selectedDailyNotifyText}
              <br />
              <b>آخر تقرير يومي مرسل:</b> ${lastDailyReportText}
            </div>

            ${
              canManageNotifySettings
                ? `
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">
                    <form method="POST" action="/admin/trendyol-loss-recipient">
                      <input type="hidden" name="back" value="${escapeHtml(notifyBackUrl)}" />
                      <input type="hidden" name="store_key" value="${storeKey}" />
                      <label>مستلم تنبيهات الخسارة</label>
                      <select name="user_ids" multiple size="8">
                        ${lossNotifyOptionsHtml}
                      </select>
                      <div class="status-note">يمكنك اختيار أكثر من موظف بالضغط المطوّل أو Ctrl.</div>
                      <button type="submit" style="margin-top:10px">حفظ مستلم الخسارة</button>
                      <button type="submit" formaction="/admin/store-send-loss-alerts" style="margin-top:8px;background:#0f766e">إرسال تنبيهات الخسارة الآن</button>
                      ${lossNotifyAlertHtml}
                      ${manualLossSendText}
                    </form>

                    <form method="POST" action="/admin/trendyol-daily-recipient">
                      <input type="hidden" name="back" value="${escapeHtml(notifyBackUrl)}" />
                      <input type="hidden" name="store_key" value="${storeKey}" />
                      <label>مستلم التقرير الصباحي</label>
                      <select name="user_ids" multiple size="8">
                        ${dailyNotifyOptionsHtml}
                      </select>
                      <div class="status-note">يمكنك اختيار أكثر من موظف بالضغط المطوّل أو Ctrl.</div>
                      <button type="submit" style="margin-top:10px">حفظ مستلم التقرير</button>
                      <button type="submit" formaction="/admin/store-send-daily-report" style="margin-top:8px;background:#0f766e">إرسال التقرير الآن</button>
                      ${dailyNotifyAlertHtml}
                      ${manualDailySendText}
                    </form>
                  </div>
                `
                : '<p class="status-note">هذه الإعدادات متاحة للمدير فقط.</p>'
            }
            <p class="status-note">يُرسل تقرير الليلة الماضية تلقائيًا كل صباح، وتنبيه الخسارة يُرسل آليًا عند رصد طلب بخسارة.</p>
          </div>

          <div class="card">
            <h2 style="margin-top:0">فلاتر المبيعات</h2>

            <form method="GET" action="${currentStore.salesPath}" class="filter-row">
              ${
                storeKey === "second"
                  ? `<input type="hidden" name="store" value="second" />`
                  : ""
              }
              <div>
                <label>الفترة</label><br>
                <select name="range">
                  <option value="today" ${range.range === "today" ? "selected" : ""}>اليوم</option>
                  <option value="yesterday" ${range.range === "yesterday" ? "selected" : ""}>أمس</option>
                  <option value="7days" ${range.range === "7days" ? "selected" : ""}>آخر 7 أيام</option>
                  <option value="30days" ${range.range === "30days" ? "selected" : ""}>آخر 30 يوم</option>
                  <option value="month" ${range.range === "month" ? "selected" : ""}>هذا الشهر</option>
                  <option value="prevMonth" ${range.range === "prevMonth" ? "selected" : ""}>الشهر السابق</option>
                  <option value="custom" ${range.range === "custom" ? "selected" : ""}>تاريخ مخصص</option>
                </select>
              </div>

              <div>
                <label>من</label><br>
                <input type="date" name="from" value="${escapeHtml(req.query.from || "")}">
              </div>

              <div>
                <label>إلى</label><br>
                <input type="date" name="to" value="${escapeHtml(req.query.to || "")}">
              </div>

              <div style="flex:1">
                <label>بحث</label><br>
                <input style="width:100%" name="q" placeholder="رقم الطلب / العميل / المنتج" value="${escapeHtml(req.query.q || "")}">
              </div>

              <button type="submit">تطبيق</button>
              <a href="${currentStore.exportPath}?${csvParams}" style="font-weight:bold;color:#0f766e;background:#ecfeff;border:1px solid #a5f3fc;padding:10px 12px;border-radius:10px">⬇️ تصدير CSV</a>
            </form>

            <div style="margin-top:12px">
              ${statusButtonsHtml}
            </div>
          </div>

          <div class="card" style="margin-top:15px">
            <h2 style="margin-top:0">ملخص ${escapeHtml(range.label)}</h2>

            <div class="trend-grid">
              <div class="trend-card"><div class="trend-label">عدد الطلبات</div><div class="trend-value">${orders.length}</div></div>
              <div class="trend-card"><div class="trend-label">إجمالي المبيعات</div><div class="trend-value">${tyMoney(totalSales)}</div></div>
              <div class="trend-card"><div class="trend-label">متوسط الطلب</div><div class="trend-value">${tyMoney(avgOrder)}</div></div>
              <div class="trend-card"><div class="trend-label">عدد المنتجات</div><div class="trend-value">${totalItems}</div></div>
              <div class="trend-card"><div class="trend-label">الضريبة 15%</div><div class="trend-value">${tyMoney(totalTax)}</div></div>
              <div class="trend-card"><div class="trend-label">العمولة 10%</div><div class="trend-value">${tyMoney(totalCommission)}</div></div>
              <div class="trend-card"><div class="trend-label">الشحن</div><div class="trend-value">${tyMoney(totalShipping)}</div></div>
              <div class="trend-card"><div class="trend-label">التكلفة</div><div class="trend-value">${tyMoney(totalCost)}</div></div>
              <div class="trend-card"><div class="trend-label">صافي الربح</div><div class="trend-value" style="color:${totalProfit >= 0 ? "#15803d" : "#b91c1c"}">${tyMoney(totalProfit)}</div></div>
              <div class="trend-card"><div class="trend-label">أعلى طلب</div><div class="trend-value">${tyMoney(maxOrder)}</div></div>
              <div class="trend-card"><div class="trend-label">أقل طلب</div><div class="trend-value">${tyMoney(minOrder)}</div></div>
            </div>
          </div>

          <div class="card" style="margin-top:15px">
            <div class="card" style="margin-top:15px;border:2px solid #14b8a6;background:#f8fffe">
  <h2 style="margin-top:0">📊 التحليل المالي اليومي وهدف خصم المورد</h2>

  <p style="color:#475569;line-height:1.8;margin-top:0">
    يتم احتساب خصم المورد بنسبة <b>15%</b> من إجمالي تكلفة المنتجات المباعة.
    المصاريف الثابتة الشهرية: <b>${tyMoney(MONTHLY_FIXED_EXPENSES)} ر.س</b> /
    ${BUSINESS_DAYS_IN_MONTH} يوم.
  </p>

  <div class="trend-grid">
    <div class="trend-card">
      <div class="trend-label">إجمالي المبيعات</div>
      <div class="trend-value">${tyMoney(totalSales)}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">إجمالي التكلفة</div>
      <div class="trend-value">${tyMoney(totalCost)}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">صافي الربح التشغيلي الحالي</div>
      <div class="trend-value" style="color:${currentNetProfit >= 0 ? "#15803d" : "#b91c1c"}">
        ${tyMoney(currentNetProfit)}
      </div>
    </div>

    <div class="trend-card">
      <div class="trend-label">خصم المورد المكتسب اليوم 15%</div>
      <div class="trend-value" style="color:#0f766e">${tyMoney(rebateProfit)}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">الربح الصافي الفعلي</div>
      <div class="trend-value" style="color:${actualNetProfit >= 0 ? "#15803d" : "#b91c1c"}">
        ${tyMoney(actualNetProfit)}
      </div>
    </div>

    <div class="trend-card">
      <div class="trend-label">المصاريف الثابتة اليومية</div>
      <div class="trend-value">${tyMoney(dailyFixedExpenses)}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">التكلفة اليومية المستهدفة</div>
      <div class="trend-value">${tyMoney(targetDailyCost)}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">المبيعات اليومية المستهدفة</div>
      <div class="trend-value">${targetDailySalesText}</div>
    </div>

    <div class="trend-card">
      <div class="trend-label">المتبقي لتحقيق الهدف البيعي</div>
      <div class="trend-value" style="color:${targetAchieved ? "#15803d" : "#b91c1c"}">
        ${remainingSalesToTargetText}
      </div>
    </div>
  </div>

  <div style="margin-top:12px;background:${targetAchieved ? "#dcfce7" : "#fff7ed"};color:${targetAchieved ? "#15803d" : "#9a3412"};border:1px solid ${targetAchieved ? "#86efac" : "#fed7aa"};padding:12px;border-radius:12px;font-weight:bold">
    ${
      targetAchieved
        ? "✅ تم تحقيق الهدف اليومي حسب نموذج خصم المورد."
        : "⚠️ لم يتم تحقيق الهدف اليومي بعد حسب نموذج خصم المورد."
    }
  </div>
</div>
            <h2 style="margin-top:0">حالات الطلبات</h2>
            <div class="trend-grid">
              ${statusCardsHtml}
            </div>
          </div>

          <div class="card" style="margin-top:15px">
            <h2 style="margin-top:0">تكلفة الأصناف والربح</h2>
            <p style="color:#64748b">
              الضريبة ثابتة 15% من البيع، العمولة 10% من البيع، والشحن 8 ريال لكل طلب. أدخل تكلفة الصنف ثم اضغط حفظ.
            </p>

            <form method="POST" action="/admin/trendyol-product-costs">
              <input type="hidden" name="back" value="${escapeHtml(req.originalUrl)}">
              <input type="hidden" name="store" value="${storeKey}">

              <div class="wide-scroll">
                <table>
                  <tr>
                    <th>الصنف</th>
                    <th>الكمية</th>
                    <th>المبيعات</th>
                    <th>تكلفة الوحدة</th>
                    <th>الضريبة</th>
                    <th>العمولة</th>
                    <th>الشحن</th>
                    <th>الربح</th>
                  </tr>
                  ${productCostsRowsHtml}
                </table>
              </div>

              <button type="submit" style="margin-top:12px">💾 حفظ تكاليف الأصناف</button>
            </form>
          </div>

          <div class="card" style="margin-top:15px">
            <h2 style="margin-top:0">مقارنة الأيام</h2>
            <div class="wide-scroll">
              <table>
                <tr>
                  <th>اليوم</th>
                  <th>عدد الطلبات</th>
                  <th>المبيعات</th>
                  <th>الربح</th>
                </tr>
                ${dailyRowsHtml}
              </table>
            </div>
          </div>

          <div class="card desktop-orders" style="margin-top:15px">
            <h2 style="margin-top:0">الطلبات</h2>
            <div class="wide-scroll">
              <table>
                <tr>
                  <th>رقم الطلب</th>
                  <th>التاريخ</th>
                  <th>العميل</th>
                  <th>الحالة</th>
                  <th>القطع</th>
                  <th>المبيعات</th>
                  <th>الضريبة</th>
                  <th>العمولة</th>
                  <th>الشحن</th>
                  <th>التكلفة</th>
                  <th>الربح</th>
                </tr>
                ${orderRowsHtml}
              </table>
            </div>
          </div>

          <div class="card mobile-orders" style="margin-top:15px">
            <h2 style="margin-top:0">الطلبات</h2>
            ${mobileCardsHtml}
          </div>
        `,
        req
      )
    );
  } catch (err) {
    console.error("[TRENDYOL SALES ERROR]", err);

    res.status(500).send(`
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />
          <title>خطأ ${currentStore.title}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 25px; background:#faf7f2; }
            .box { background:white; padding:20px; border-radius:12px; border:1px solid #e5d6c3; max-width:800px; margin:auto; }
            pre { white-space:pre-wrap; background:#f8f1e8; padding:12px; border-radius:10px; direction:ltr; text-align:left; }
            a { color:#7c5e3c; font-weight:bold; }
          
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
        </head>
        <body>
    
    
          <div class="box">
            <h2>تعذر جلب مبيعات ${currentStore.title}</h2>
            <p>راجع مفاتيح API في Render أو صلاحيات التكامل.</p>
            <pre>${escapeHtml(err.message)}</pre>
            <a href="/admin">الرجوع للوحة المدير</a>
          </div>
        </body>
      </html>
    `);
  }
});
function trendyol2AuthHeader() {
  const apiKey = process.env.TRENDYOL2_API_KEY || "";
  const apiSecret = process.env.TRENDYOL2_API_SECRET || "";

  return "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
}

function trendyol2ConfigStatus() {
  const supplierId = process.env.TRENDYOL2_SUPPLIER_ID;
  const apiKey = process.env.TRENDYOL2_API_KEY;
  const apiSecret = process.env.TRENDYOL2_API_SECRET;

  return {
    ready: Boolean(supplierId && apiKey && apiSecret),
    missing: [
      !supplierId ? "TRENDYOL2_SUPPLIER_ID" : "",
      !apiKey ? "TRENDYOL2_API_KEY" : "",
      !apiSecret ? "TRENDYOL2_API_SECRET" : "",
    ].filter(Boolean),
  };
}

async function fetchSecondStoreOrders({ startDate, endDate }) {
  const supplierId = process.env.TRENDYOL2_SUPPLIER_ID;

  if (!supplierId || !process.env.TRENDYOL2_API_KEY || !process.env.TRENDYOL2_API_SECRET) {
    throw new Error("مفاتيح المتجر الثاني غير مكتملة في Render");
  }

  const size = Math.min(
    Math.max(parseInt(process.env.TRENDYOL2_PAGE_SIZE || "200", 10) || 200, 1),
    200
  );
  const pagesLimit = Math.min(
    Math.max(parseInt(process.env.TRENDYOL2_MAX_PAGES || "50", 10) || 50, 1),
    200
  );

  const allOrders = [];
  let lastPayload = null;
  let totalPages = null;

  for (let page = 0; page < pagesLimit; page++) {
    const params = new URLSearchParams({
      startDate: String(startDate.getTime()),
      endDate: String(endDate.getTime()),
      page: String(page),
      size: String(size),
      orderByField: "CreatedDate",
      orderByDirection: "DESC",
    });

    const url = `https://api.trendyol.com/sapigw/suppliers/${supplierId}/orders?${params.toString()}`;
    const response = await fetch(url, {
      headers: {
        Authorization: trendyol2AuthHeader(),
        "User-Agent": `${supplierId} - second-store-dashboard`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Trendyol2 API Error ${response.status}: ${text}`);
    }

    const payload = await response.json();
    lastPayload = payload;
    const pageOrders = Array.isArray(payload) ? payload : payload.content || [];
    allOrders.push(...pageOrders);

    totalPages = Number.isFinite(Number(payload.totalPages)) ? Number(payload.totalPages) : totalPages;
    if (pageOrders.length < size) break;
    if (totalPages !== null && page + 1 >= totalPages) break;
  }

  if (Array.isArray(lastPayload)) return allOrders;

  return {
    ...(lastPayload || {}),
    content: allOrders,
    syncedPages: totalPages === null ? Math.ceil(allOrders.length / size) : Math.min(totalPages, pagesLimit),
    syncedOrders: allOrders.length,
  };
}
function normalizeSecondStoreOrders(data) {
  if (Array.isArray(data)) return data;
  return data.content || data.orders || data.data || [];
}

app.get("/admin/second-store-sales", requireReportAccess(REPORT_KEYS.SECOND_STORE), (req, res) => {
  const params = new URLSearchParams(req.query);
  params.set("store", "second");
  return res.redirect(`/admin/trendyol-sales?${params.toString()}`);
});
app.get("/admin/download-db-backup", requireAdmin, async (req, res) => {
  try {
    const now = new Date();
    const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const backupPath = `/tmp/attendance-backup-${stamp}.db`;

    // يعمل نسخة آمنة من قاعدة البيانات الحالية
    await db.backup(backupPath);

    res.download(backupPath, `attendance-backup-${stamp}.db`, (err) => {
      try {
        if (fs.existsSync(backupPath)) {
          fs.unlinkSync(backupPath);
        }
      } catch (e) {}

      if (err) {
        console.error("[DB BACKUP DOWNLOAD ERROR]", err.message);
      }
    });
  } catch (err) {
    console.error("[DB BACKUP ERROR]", err);
    res.status(500).send("فشل تحميل النسخة الاحتياطية: " + err.message);
  }
});

app.post("/admin/run-backup", requireAdmin, async (req, res) => {
  try {
    const backup = await runDbBackupIfDue(true);
    return res.redirect("/admin?backup_ok=1");
  } catch (err) {
    console.error("[MANUAL BACKUP ERROR]", err.message);
    return res.redirect("/admin?backup_err=1");
  }
});

app.post("/admin/advance/:action", requireAdmin, (req, res) => {
  const action = req.params.action;
  if (!["approve", "reject"].includes(action)) {
    return res.status(400).send("إجراء غير معروف");
  }

  const id = parseInt(req.body.id, 10);
  if (!id) return res.status(400).send("معرّف غير صالح");

  const row = db.prepare("SELECT * FROM advances WHERE id = ?").get(id);
  if (!row) return res.status(404).send("الطلب غير موجود");
  if (row.status !== "pending") return res.status(400).send("تم البت في هذا الطلب مسبقًا");

  const newStatus = action === "approve" ? "approved" : "rejected";
  const month = currentMonth();
  try {
    assertMonthUnlocked(month);
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }
  db.prepare(
    "UPDATE advances SET status = ?, decided_at = ?, deduction_month = ? WHERE id = ?"
  ).run(newStatus, new Date().toISOString(), newStatus === "approved" ? month : null, id);

  const empRow = db.prepare("SELECT email, name FROM users WHERE id = ?").get(row.user_id);
  if (empRow && empRow.email) {
    if (newStatus === "approved") {
      sendEmailAsync({
        to: empRow.email,
        subject: `✅ تمت الموافقة على طلب السلفة — ${formatMoney(row.amount)} ر.س`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dcfce7;padding:20px;border-radius:8px">
            <h2 style="color:#15803d">تمت الموافقة على سلفتك</h2>
            <p>مرحبًا ${escapeHtml(empRow.name)},</p>
            <p>تمت الموافقة على طلب السلفة بقيمة <b>${formatMoney(row.amount)} ر.س</b>.</p>
            <p>سيتم خصمها من راتب شهر <b>${month}</b>.</p>
            <p style="color:#475569;font-size:13px">السبب: ${escapeHtml(row.reason || "-")}</p>
            <hr/>
            <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
          </div>
        `,
      });
    } else {
      sendEmailAsync({
        to: empRow.email,
        subject: `❌ تم رفض طلب السلفة — ${formatMoney(row.amount)} ر.س`,
        html: `
          <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#fee2e2;padding:20px;border-radius:8px">
            <h2 style="color:#b91c1c">تم رفض طلبك</h2>
            <p>مرحبًا ${escapeHtml(empRow.name)},</p>
            <p>نأسف لإبلاغك بأن طلب السلفة بقيمة <b>${formatMoney(row.amount)} ر.س</b> لم تتم الموافقة عليه في الوقت الحالي.</p>
            <p style="color:#475569;font-size:13px">السبب: ${escapeHtml(row.reason || "-")}</p>
            <p>يمكنك مراجعة الإدارة لمزيد من التفاصيل.</p>
            <hr/>
            <p style="font-size:12px;color:#06264a">${COMPANY_NAME}</p>
          </div>
        `,
      });
    }
  }

  createNotification({
    userId: row.user_id,
    title: newStatus === "approved" ? "تمت الموافقة على طلب السلفة" : "تم رفض طلب السلفة",
    content: `المبلغ: ${formatMoney(row.amount)} ر.س`,
    type: newStatus === "approved" ? "success" : "warning",
    link: "/employee",
  });

  res.redirect("/admin");
});

app.get("/admin/test-no-checkin-emails", requireAdmin, async (req, res) => {
  try {
    const result = await sendNoCheckInEmailsIfDue(true, true);

    res.send(`
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />
          <title>تجربة تنبيه عدم الحضور</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 30px; background:#faf7f2; }
            .box { background:white; padding:20px; border-radius:12px; border:1px solid #e5d6c3; max-width:600px; margin:auto; }
            a { display:inline-block; margin-top:15px; color:#7c5e3c; font-weight:bold; }
          
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
        </head>
        <body>
    
    
          <div class="box">
            <h2>⚠️ تجربة تنبيه عدم تسجيل الحضور</h2>
            <p>تم إرسال التجربة إلى: <b>${result.sent}</b> موظف.</p>
            <p>تم تخطي: <b>${result.skipped}</b> موظف.</p>
            <p>التاريخ: <b>${result.date}</b></p>
            <a href="/admin">الرجوع للوحة المدير</a>
          </div>
        </body>
      </html>
    `);
  } catch (err) {
    res.status(500).send("فشل إرسال تجربة عدم الحضور: " + err.message);
  }
});

app.post("/admin/grant-advance", requireAdmin, (req, res) => {
  const userId = parseInt(req.body.user_id, 10);
  const amount = parseFloat(req.body.amount);
  const reason = (req.body.reason || "").trim().substring(0, 300);
  if (!userId) return res.status(400).send("الموظف مطلوب");
  if (Number.isNaN(amount) || amount <= 0) return res.status(400).send("المبلغ غير صالح");

  const emp = db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(userId);
  if (!emp || emp.role !== "employee") return res.status(404).send("موظف غير موجود");

  const now = new Date().toISOString();
  const month = currentMonth();
  try {
    assertMonthUnlocked(month);
  } catch (err) {
    if (err.code === "MONTH_LOCKED") return res.status(403).send(err.message);
    throw err;
  }
  db.prepare(`
    INSERT INTO advances (user_id, amount, reason, type, status, created_at, decided_at, deduction_month)
    VALUES (?, ?, ?, 'granted', 'approved', ?, ?, ?)
  `).run(userId, amount, reason, now, now, month);

  if (emp.email) {
    sendEmailAsync({
      to: emp.email,
      subject: `💰 تم منحك سلفة — ${formatMoney(amount)} ر.س`,
      html: `
        <div style="font-family:Arial,sans-serif;direction:rtl;text-align:right;background:#dbeafe;padding:20px;border-radius:8px">
          <h2 style="color:#1e40af">تم منحك سلفة من الإدارة</h2>
          <p>مرحبًا ${escapeHtml(emp.name)},</p>
          <p>تم منحك سلفة بقيمة <b>${formatMoney(amount)} ر.س</b> من الإدارة.</p>
          <p>سيتم خصمها من راتب شهر <b>${month}</b>.</p>
          <p style="color:#475569;font-size:13px">السبب: ${escapeHtml(reason || "-")}</p>
          <hr/>
          <p style="font-size:12px;color:#7c5e3c">${COMPANY_NAME}</p>
        </div>
      `,
    });
  }

  createNotification({
    userId,
    title: "تم منحك سلفة من الإدارة",
    content: `المبلغ: ${formatMoney(amount)} ر.س | شهر الخصم: ${month}`,
    type: "success",
    link: "/employee",
  });

  res.redirect("/admin");
});

app.post("/admin/toggle-role", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  if (!id) return res.status(400).send("معرّف غير صالح");

  const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(id);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (id === req.session.user.id) {
    return res.status(400).send("لا يمكنك تغيير صلاحية حسابك الحالي");
  }
  if (target.role === "admin") {
    const adminsCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get();
    if ((adminsCount && adminsCount.c) <= 1) {
      return res.status(400).send("لا يمكن تخفيض آخر حساب مدير في النظام");
    }
  }

  const newRole = target.role === "admin" ? "employee" : "admin";
  db.prepare("UPDATE users SET role = ? WHERE id = ?").run(newRole, id);
  res.redirect("/admin");
});

// تعيين دور محدد (admin/manager/accountant/employee) من قبل المدير العام فقط
app.post("/admin/set-role", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  const newRole = String(req.body.role || "").trim();
  if (!id) return res.status(400).send("معرّف غير صالح");
  if (!ALL_ROLES.includes(newRole)) {
    return res.status(400).send("الدور المطلوب غير صالح");
  }

  const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(id);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (id === req.session.user.id) {
    return res.status(400).send("لا يمكنك تغيير صلاحية حسابك الحالي");
  }

  if (target.role === "admin" && newRole !== "admin") {
    const adminsCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get();
    if ((adminsCount && adminsCount.c) <= 1) {
      return res.status(400).send("لا يمكن تخفيض آخر حساب مدير في النظام");
    }
  }

  db.prepare("UPDATE users SET role = ? WHERE id = ?").run(newRole, id);
  res.redirect("/admin?role_saved=1");
});


app.post("/admin/report-permissions", requireAdmin, (req, res) => {
  const userId = parseInt(req.body.user_id, 10);
  if (!userId || Number.isNaN(userId)) {
    return res.status(400).send("معرّف الموظف غير صالح");
  }

  const employee = db.prepare("SELECT id, role FROM users WHERE id = ?").get(userId);
  if (!employee || employee.role !== "employee") {
    return res.status(404).send("الموظف غير موجود");
  }

  const now = new Date().toISOString();
  const upsert = db.prepare(`
    INSERT INTO report_permissions (user_id, report_key, can_view, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, report_key)
    DO UPDATE SET
      can_view = excluded.can_view,
      updated_at = excluded.updated_at
  `);

  const save = db.transaction(() => {
    for (const def of REPORT_DEFINITIONS) {
      const allowed = req.body[`perm_${def.key}`] ? 1 : 0;
      upsert.run(userId, def.key, allowed, now);
    }
  });

  save();
  res.redirect("/admin?perm_saved=1");
});
app.get("/messages", requireLogin, (req, res) => {
  const user = req.session.user;
  if (user.role !== "employee") return res.redirect("/admin/messages");

  const admin = db.prepare("SELECT id, name FROM users WHERE role = 'admin' LIMIT 1").get();
  if (!admin) {
    return res.send(layoutForUser("المراسلات", "<p>لا يوجد مدير في النظام</p>", req));
  }

  const msgs = db
    .prepare(`
      SELECT * FROM messages
      WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)
      ORDER BY created_at ASC
    `)
    .all(user.id, admin.id, admin.id, user.id);

  db.prepare(
    "UPDATE messages SET is_read = 1 WHERE to_user_id = ? AND from_user_id = ?"
  ).run(user.id, admin.id);

  res.send(
    layoutForUser(
      "مراسلة المدير",
      renderChatPage({
        title: `محادثة مع ${escapeHtml(admin.name)}`,
        messages: msgs,
        meId: user.id,
        postUrl: "/messages/send",
        otherUserId: admin.id,
      }),
      req
    )
  );
});

app.get("/messages/poll", requireLogin, (req, res) => {
  const user = req.session.user;
  const otherId = parseInt(req.query.other_id, 10);
  if (!otherId) return res.json({ messages: [] });

  const msgs = db
    .prepare(`
      SELECT * FROM messages
      WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)
      ORDER BY created_at ASC
    `)
    .all(user.id, otherId, otherId, user.id);

  db.prepare(
    "UPDATE messages SET is_read = 1 WHERE to_user_id = ? AND from_user_id = ?"
  ).run(user.id, otherId);

  res.json({ messages: msgs, meId: user.id });
});

app.get("/admin/test-salary-emails", requireAdmin, async (req, res) => {
  try {
    const result = await sendSalaryEmailsIfDue(true, true);

    res.send(`
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="UTF-8" />
          <title>تجربة إرسال الراتب</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 30px; background:#faf7f2; }
            .box { background:white; padding:20px; border-radius:12px; border:1px solid #e5d6c3; max-width:600px; margin:auto; }
            a { display:inline-block; margin-top:15px; color:#7c5e3c; font-weight:bold; }
          
      /* ===== Premium Global Refresh ===== */
      :root {
        --brand-950: #031325;
        --brand-900: #06264a;
        --brand-700: #0f4c81;
        --accent-500: #14b8a6;
        --accent-400: #2dd4bf;
        --ink-900: #0f172a;
        --ink-700: #334155;
        --surface-1: #ffffff;
        --surface-2: #f8fafc;
        --stroke: #dbe5ee;
        --danger: #b91c1c;
        --success: #15803d;
        --radius-xl: 18px;
        --radius-lg: 14px;
        --shadow-lg: 0 14px 30px rgba(2, 26, 50, 0.18);
        --shadow-md: 0 8px 20px rgba(2, 26, 50, 0.12);
      }

      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif;
        background:
          radial-gradient(1100px 420px at 10% -10%, rgba(20,184,166,0.15), transparent 60%),
          radial-gradient(900px 360px at 100% 0%, rgba(6,38,74,0.18), transparent 55%),
          linear-gradient(180deg, #eef4fa 0%, #dce7f1 100%);
        color: var(--ink-900);
      }

      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #111827;
        color: #fff;
        padding: 8px 12px;
        border-radius: 10px;
        z-index: 9999;
        text-decoration: none;
      }
      .skip-link:focus {
        top: 12px;
      }

      .page-header {
        position: sticky;
        top: 0;
        z-index: 1000;
        border-bottom: 1px solid rgba(45,212,191,0.4);
        background: linear-gradient(180deg, rgba(6,38,74,0.95), rgba(3,27,53,0.92));
        backdrop-filter: blur(10px);
      }

      .container {
        max-width: 1280px;
        border: 1px solid rgba(255,255,255,0.7);
        border-radius: 20px;
        box-shadow: var(--shadow-lg);
      }

      .surface,
      .card,
      .report-sheet,
      .stat-card,
      .quick-link {
        border-radius: var(--radius-xl) !important;
        box-shadow: var(--shadow-md);
      }

      .quick-link {
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 24px rgba(2,26,50,0.16);
        text-decoration: none;
      }

      button,
      input,
      select,
      textarea {
        border-radius: 12px;
      }

      button {
        background: linear-gradient(90deg, #06264a, #0b3d73);
        transition: transform .15s ease, box-shadow .2s ease, filter .2s ease;
      }
      button:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 20px rgba(6,38,74,0.2);
      }

      button.success {
        background: linear-gradient(90deg, #14b8a6, #0ea5a4);
      }
      button.danger {
        background: linear-gradient(90deg, #dc2626, #991b1b);
      }

      a {
        transition: color .15s ease;
      }

      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 3px solid rgba(20,184,166,0.28);
        outline-offset: 1px;
      }

      .table-wrap,
      .report-table-wrap {
        border-radius: 14px;
      }

      table th {
        position: sticky;
        top: 0;
        z-index: 1;
      }

      table tbody tr:nth-child(even) td {
        background: #f8fbff;
      }

      .msg-badge {
        box-shadow: 0 6px 14px rgba(220,38,38,.35);
      }

      @media (max-width: 720px) {
        .container {
          border-radius: 14px;
        }
        .page-header {
          position: static;
        }
      }
    
      /* ===== Executive Product UI Refresh ===== */
      html { scroll-behavior: smooth; }
      body {
        font-family: "Cairo", "Tajawal", "Segoe UI", Arial, sans-serif !important;
        background:
          linear-gradient(180deg, rgba(248,250,252,0.96), rgba(226,232,240,0.96)),
          repeating-linear-gradient(90deg, rgba(15,23,42,0.035) 0, rgba(15,23,42,0.035) 1px, transparent 1px, transparent 56px) !important;
        color: #0f172a !important;
      }
      .page-header {
        position: sticky !important;
        top: 0 !important;
        z-index: 1000 !important;
        background: rgba(8, 29, 54, 0.94) !important;
        backdrop-filter: blur(14px) !important;
        border-bottom: 1px solid rgba(45,212,191,0.38) !important;
        box-shadow: 0 10px 28px rgba(2, 6, 23, 0.18) !important;
      }
      .container {
        max-width: 1280px !important;
        border-radius: 10px !important;
        border: 1px solid rgba(203,213,225,0.9) !important;
        box-shadow: 0 18px 44px rgba(15,23,42,0.10) !important;
      }
      h1, h2, h3 { letter-spacing: 0 !important; }
      h1 { font-size: clamp(24px, 2.2vw, 34px) !important; }
      h2 { border-bottom-color: #e2e8f0 !important; }
      .surface, .card, .report-sheet, .stat-card, .quick-link, .report-meta-item {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
        box-shadow: 0 8px 22px rgba(15,23,42,0.07) !important;
      }
      .dashboard-shell, .stack-layout, .report-shell { gap: 16px !important; }
      .quick-link, .stat-card { background: #ffffff !important; }
      .quick-link:hover {
        transform: translateY(-2px);
        box-shadow: 0 14px 28px rgba(15,23,42,0.12) !important;
        text-decoration: none !important;
      }
      input, select, textarea {
        background: #ffffff !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 8px !important;
      }
      button {
        border-radius: 8px !important;
        background: #0f766e !important;
        box-shadow: 0 8px 18px rgba(15,118,110,0.18) !important;
      }
      button:hover { filter: brightness(0.96); }
      button.danger { background: #b91c1c !important; }
      button.success { background: #15803d !important; }
      .table-wrap, .report-table-wrap {
        border-radius: 8px !important;
        border: 1px solid #dbe5ee !important;
      }
      table { background: #ffffff !important; }
      th {
        background: #eef2f7 !important;
        color: #0f172a !important;
        font-weight: 800 !important;
      }
      td { color: #1e293b; }
      tr:hover td { background: #f8fafc !important; }
      .pill { border-radius: 999px !important; }
      .skip-link {
        position: absolute;
        right: 12px;
        top: -100px;
        background: #0f172a;
        color: #ffffff;
        padding: 8px 12px;
        border-radius: 8px;
        z-index: 9999;
      }
      .skip-link:focus { top: 12px; }
      @media (max-width: 720px) {
        .page-header { position: static !important; }
        .container { padding: 12px !important; }
        .surface, .card, .report-sheet { padding: 14px !important; }
      }
    </style>
        </head>
        <body>
    
    
          <div class="box">
            <h2>📧 تجربة إرسال ملخص الراتب</h2>
            <p>تم إرسال التجربة إلى: <b>${result.sent}</b> موظف.</p>
            <p>تم تخطي: <b>${result.skipped}</b> موظف.</p>
            <p>الشهر: <b>${result.month}</b></p>
            <a href="/admin">الرجوع للوحة المدير</a>
          </div>
        </body>
      </html>
    `);
  } catch (err) {
    res.status(500).send("فشل إرسال تجربة الراتب: " + err.message);
  }
});

app.post("/messages/send", requireLogin, (req, res) => {
  const user = req.session.user;
  const content = (req.body.content || "").trim();
  if (!content) return res.redirect(user.role === "admin" ? "/admin/messages" : "/messages");

  let toId;
  if (user.role === "employee") {
    const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
    if (!admin) return res.status(400).send("لا يوجد مدير");
    toId = admin.id;
  } else {
    toId = parseInt(req.body.to_user_id, 10);
    if (!toId) return res.status(400).send("معرّف المستلم مطلوب");
  }

  db.prepare(`
    INSERT INTO messages (from_user_id, to_user_id, content, created_at)
    VALUES (?, ?, ?, ?)
  `).run(user.id, toId, content.substring(0, 1000), new Date().toISOString());

  createNotification({
    userId: toId,
    title: "رسالة جديدة",
    content: content.substring(0, 120),
    type: "info",
    link: user.role === "admin" ? `/messages` : `/admin/messages?with=${user.id}`,
  });

  const isXhr = req.get("X-Requested-With") === "XMLHttpRequest";
  if (isXhr) return res.json({ ok: true });
  res.redirect(user.role === "admin" ? "/admin/messages?with=" + toId : "/messages");
});

app.get("/admin/messages", requireAdmin, (req, res) => {
  const employees = db
    .prepare("SELECT * FROM users WHERE role = 'employee' ORDER BY name ASC")
    .all();

  const unreadByUser = new Map();
  for (const e of employees) {
    const r = db
      .prepare(
        "SELECT COUNT(*) AS c FROM messages WHERE from_user_id = ? AND to_user_id = ? AND is_read = 0"
      )
      .get(e.id, req.session.user.id);
    unreadByUser.set(e.id, r.c);
  }

  const withId = req.query.with ? parseInt(req.query.with, 10) : null;
  const selectedEmp = withId ? employees.find((e) => e.id === withId) : null;

  let chatHtml = `<p style="color:#64748b">اختر موظفًا من القائمة لبدء المحادثة</p>`;
  if (selectedEmp) {
    const msgs = db
      .prepare(`
        SELECT * FROM messages
        WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)
        ORDER BY created_at ASC
      `)
      .all(req.session.user.id, selectedEmp.id, selectedEmp.id, req.session.user.id);

    db.prepare(
      "UPDATE messages SET is_read = 1 WHERE to_user_id = ? AND from_user_id = ?"
    ).run(req.session.user.id, selectedEmp.id);

    chatHtml = renderChatPage({
      title: `محادثة مع ${escapeHtml(selectedEmp.name)}`,
      messages: msgs,
      meId: req.session.user.id,
      postUrl: "/messages/send",
      otherUserId: selectedEmp.id,
      extraFields: `<input type="hidden" name="to_user_id" value="${selectedEmp.id}" />`,
    });
  }

  const empListHtml = employees
    .map((e) => {
      const unread = unreadByUser.get(e.id) || 0;
      const active = withId === e.id ? "background:#f4e9da;font-weight:bold" : "";
      return `<a href="/admin/messages?with=${e.id}" data-testid="chat-emp-${e.id}" style="display:flex;justify-content:space-between;padding:10px;border-bottom:1px solid #ecdcc7;${active}">
        <span>${escapeHtml(e.name)}</span>
        ${unread > 0 ? `<span style="background:#dc2626;color:white;padding:2px 8px;border-radius:10px;font-size:12px">${unread}</span>` : ""}
      </a>`;
    })
    .join("");

  res.send(
    layoutForUser(
      "مراسلات المدير",
      `
      <div class="top">
        <h1 data-testid="admin-messages-title">💬 مراسلات الموظفين</h1>
        <a href="/admin">← لوحة المدير</a>
      </div>

      <div style="display:grid;grid-template-columns:280px 1fr;gap:15px;margin-top:15px;min-height:500px">
        <div data-testid="emp-list" style="border:1px solid #ecdcc7;border-radius:8px;overflow:hidden;background:#fbf5ec">
          <div style="padding:10px;border-bottom:2px solid #d4a574;background:white;font-weight:bold">الموظفون</div>
          ${empListHtml || '<p style="padding:10px">لا يوجد موظفون</p>'}
        </div>
        <div style="border:1px solid #ecdcc7;border-radius:8px;padding:15px;background:white">
          ${chatHtml}
        </div>
      </div>
      `,
      req
    )
  );
});

function renderChatPage({ title, messages, meId, postUrl, otherUserId, extraFields = "" }) {
  const msgsHtml = messages
    .map((m) => {
      const mine = m.from_user_id === meId;
      const align = mine ? "flex-end" : "flex-start";
      const bg = mine ? "#7c5e3c" : "#f4e9da";
      const color = mine ? "white" : "#4a3625";
      return `<div style="display:flex;justify-content:${align};margin:6px 0">
        <div style="background:${bg};color:${color};padding:8px 14px;border-radius:14px;max-width:70%">
          <div>${escapeHtml(m.content)}</div>
          <div style="font-size:11px;opacity:0.75;margin-top:3px">${escapeHtml(m.created_at.slice(11, 16))}</div>
        </div>
      </div>`;
    })
    .join("");

  return `
    <h3 style="margin-top:0;color:#7c5e3c">${title}</h3>
    <div id="chat-box" data-testid="chat-messages" style="height:420px;overflow-y:auto;border:1px solid #ecdcc7;padding:10px;border-radius:8px;background:#fafaf7;margin-bottom:10px">
      ${msgsHtml || '<p style="text-align:center;color:#94a3b8">لا توجد رسائل بعد</p>'}
    </div>
    <form method="POST" action="${postUrl}" data-testid="send-msg-form" style="display:flex;gap:8px">
      ${extraFields}
      <input name="content" data-testid="msg-input" placeholder="اكتب رسالتك..." required style="flex:1" />
      <button type="submit" data-testid="send-msg-btn" style="width:auto;padding:10px 20px">إرسال</button>
    </form>
    <script>
      (function(){
        var box = document.getElementById('chat-box');
        if (box) box.scrollTop = box.scrollHeight;
        var me = ${meId};
        var otherId = ${otherUserId};
        function fmt(iso){ return iso.slice(11,16); }
        function esc(s){ var d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
        function render(list){
          box.innerHTML = list.length ? list.map(function(m){
            var mine = m.from_user_id === me;
            var align = mine ? 'flex-end' : 'flex-start';
            var bg = mine ? '#7c5e3c' : '#f4e9da';
            var color = mine ? 'white' : '#4a3625';
            return '<div style="display:flex;justify-content:'+align+';margin:6px 0"><div style="background:'+bg+';color:'+color+';padding:8px 14px;border-radius:14px;max-width:70%"><div>'+esc(m.content)+'</div><div style="font-size:11px;opacity:0.75;margin-top:3px">'+fmt(m.created_at)+'</div></div></div>';
          }).join('') : '<p style="text-align:center;color:#94a3b8">لا توجد رسائل بعد</p>';
          box.scrollTop = box.scrollHeight;
        }
        var lastLen = ${messages.length};
        setInterval(function(){
          fetch('/messages/poll?other_id=' + otherId).then(function(r){ return r.json(); }).then(function(data){
            if (data.messages && data.messages.length !== lastLen) {
              lastLen = data.messages.length;
              render(data.messages);
            }
          }).catch(function(){});
        }, 4000);
      })();
    </script>
  `;
}

app.get("/admin", requireAdmin, (req, res) => {
  const users = db.prepare("SELECT * FROM users ORDER BY id ASC").all();
  const attendance = db
    .prepare(`
      SELECT attendance.*, users.name, users.username
      FROM attendance
      JOIN users ON attendance.user_id = users.id
      ORDER BY attendance.date DESC, users.name ASC
    `)
    .all();

  const pendingLeaves = db
    .prepare(`
      SELECT lr.*, u.name AS emp_name, u.username AS emp_username
      FROM leave_requests lr
      JOIN users u ON lr.user_id = u.id
      WHERE lr.status = 'pending'
      ORDER BY lr.created_at DESC
    `)
    .all();

  const pendingAdvances = db
    .prepare(`
      SELECT a.*, u.name AS emp_name, u.username AS emp_username
      FROM advances a
      JOIN users u ON a.user_id = u.id
      WHERE a.status = 'pending'
      ORDER BY a.created_at DESC
    `)
    .all();

  const recentAdvances = db
    .prepare(`
      SELECT a.*, u.name AS emp_name
      FROM advances a
      JOIN users u ON a.user_id = u.id
      WHERE a.status = 'approved'
      ORDER BY a.created_at DESC
      LIMIT 10
    `)
    .all();

  const pendingRaises = db
    .prepare(`
      SELECT rr.*, u.name AS emp_name, u.username AS emp_username
      FROM salary_raise_requests rr
      JOIN users u ON rr.user_id = u.id
      WHERE rr.status = 'pending'
      ORDER BY rr.created_at DESC
    `)
    .all();

  const employeesList = users.filter((u) => u.role === "employee");
  const adminCount = users.filter((u) => u.role === "admin").length;
  const currentMonthLabel = currentMonth();
  const currentMonthLocked = isMonthLocked(currentMonthLabel);
  const today = todayLocalYMD();
  const todayAttendance = attendance.filter((row) => row.date === today);
  const approvedEarlyDepartureToday = new Set(
    db
      .prepare(
        "SELECT user_id FROM leave_requests WHERE date = ? AND status = 'approved' AND type = 'early_departure'"
      )
      .all(today)
      .map((row) => row.user_id)
  );
  const checkedInToday = todayAttendance.filter((row) => row.check_in).length;
  const checkedOutToday = todayAttendance.filter((row) => row.check_out).length;
  const activeNow = todayAttendance.filter(
    (row) =>
      row.check_in &&
      !row.check_out &&
      !approvedEarlyDepartureToday.has(row.user_id)
  );

  const activeNowHtml = activeNow.length === 0
    ? `<div style="text-align:center;padding:18px;color:#64748b;background:white;border:1px dashed #cdd9e6;border-radius:12px">
         لا يوجد موظفون داخل الدوام الآن
       </div>`
    : `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px">
         ${activeNow.map((row) => {
           const calc = calculateAttendance(row);
           return `
             <div style="background:white;border:1px solid #cdd9e6;border-radius:14px;padding:14px;box-shadow:0 4px 12px rgba(6,38,74,0.06)">
               <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
                 <div style="width:42px;height:42px;border-radius:50%;background:linear-gradient(135deg,#14b8a6,#0ea5a4);color:white;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:18px">
                   ${escapeHtml((row.name || "?").trim().charAt(0))}
                 </div>
                 <div style="flex:1;min-width:0">
                   <div style="font-weight:bold;color:#092442;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(row.name)}</div>
                   <div style="font-size:12px;color:#64748b">@${escapeHtml(row.username)}</div>
                 </div>
                 <span style="background:#dcfce7;color:#15803d;font-size:11px;font-weight:bold;padding:3px 8px;border-radius:999px">● داخل الدوام</span>
               </div>
               <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:12px;color:#475569;margin-bottom:10px">
                 <div>🕐 الحضور: <b style="color:#092442">${formatTime(row.check_in)}</b></div>
                 <div>⏱️ العمل: <b style="color:#092442">${minutesToHoursText(calc.workMinutes)}</b></div>
               </div>
               <form method="POST" action="/admin/force-checkout" style="margin:0" onsubmit="return confirm('إنهاء دوام ${escapeHtml(row.name)} الآن؟ سيتم تسجيل وقت الانصراف بوقت اللحظة.');">
                 <input type="hidden" name="user_id" value="${row.user_id}" />
                 <input type="time" name="check_out" required style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:6px;" />
                 <button type="submit" data-testid="force-checkout-btn-${row.user_id}" style="width:100%;padding:10px;border:none;border-radius:10px;background:linear-gradient(90deg,#b91c1c,#7f1d1d);color:white;font-weight:bold;cursor:pointer;font-size:14px;box-shadow:0 4px 10px rgba(185,28,28,0.25)">
                   🔚 إنهاء الدوام
                 </button>
               </form>
             </div>
           `;
         }).join("")}
       </div>`;

  let fcAlertHtml = "";
  if (req.query.fc_ok) {
    fcAlertHtml = `<div class="surface" style="background:#dcfce7;border-color:#86efac;color:#15803d;font-weight:bold;text-align:center;padding:14px">✅ تم إنهاء الدوام وإرسال إشعار للموظف</div>`;
  } else if (req.query.fc_err === "no_checkin") {
    fcAlertHtml = `<div class="surface" style="background:#fee2e2;border-color:#fca5a5;color:#b91c1c;font-weight:bold;text-align:center;padding:14px">⚠️ هذا الموظف لم يسجل حضوره اليوم</div>`;
  } else if (req.query.fc_err === "already") {
    fcAlertHtml = `<div class="surface" style="background:#fef3c7;border-color:#fcd34d;color:#92400e;font-weight:bold;text-align:center;padding:14px">ℹ️ هذا الموظف انصرف بالفعل</div>`;
  }

  const reportPermissionsByEmployee = new Map();
for (const emp of employeesList) {
  reportPermissionsByEmployee.set(emp.id, getUserReportPermissions(emp.id));
}

const permAlertHtml = req.query.perm_saved
  ? `<div class="surface" style="background:#dcfce7;border-color:#86efac;color:#15803d;font-weight:bold;text-align:center;padding:14px">✅ تم حفظ صلاحيات التقارير للموظف</div>`
  : "";

const monthLockAlertHtml = req.query.month_locked
  ? `<div class="surface" style="background:#dcfce7;border-color:#86efac;color:#15803d;font-weight:bold;text-align:center;padding:14px">✅ تم إقفال الشهر بنجاح</div>`
  : req.query.month_unlocked
    ? `<div class="surface" style="background:#fef3c7;border-color:#fcd34d;color:#92400e;font-weight:bold;text-align:center;padding:14px">ℹ️ تم فتح قفل الشهر</div>`
    : "";

const backupAlertHtml = req.query.backup_ok
  ? `<div class="surface" style="background:#dcfce7;border-color:#86efac;color:#15803d;font-weight:bold;text-align:center;padding:14px">✅ تم إنشاء نسخة احتياطية بنجاح</div>`
  : req.query.backup_err
    ? `<div class="surface" style="background:#fee2e2;border-color:#fca5a5;color:#b91c1c;font-weight:bold;text-align:center;padding:14px">⚠️ فشل إنشاء النسخة الاحتياطية</div>`
    : "";

const otpFallbackAlertHtml = req.query.otp_fallback
  ? `<div class="surface" style="background:#fef3c7;border-color:#fcd34d;color:#92400e;font-weight:bold;text-align:center;padding:14px">⚠️ تعذر إرسال رمز التحقق عبر البريد، تم الدخول بكلمة المرور فقط. راجع إعدادات SMTP فورًا.</div>`
  : "";

const monthLockCardHtml = `
  <div class="surface">
    <div class="surface-header">
      <h2 class="surface-title">إقفال الشهر المالي</h2>
      <span class="pill ${currentMonthLocked ? "pill-danger" : "pill-success"}">
        ${currentMonthLocked ? "مقفل" : "مفتوح"} — ${currentMonthLabel}
      </span>
    </div>
    <p class="muted">عند إقفال الشهر يتم منع تعديل الحضور/الإذونات/السلف الخاصة بهذا الشهر.</p>
    <div class="actions-row" style="justify-content:flex-start">
      <form method="POST" action="/admin/payroll-lock" class="inline-form" style="align-items:flex-end">
        <label style="margin:0">الشهر</label>
        <input type="month" name="month" value="${currentMonthLabel}" required />
        <input type="text" name="note" placeholder="ملاحظة اختيارية" />
        <button type="submit" class="danger">إقفال</button>
      </form>
      <form method="POST" action="/admin/payroll-unlock" class="inline-form" style="align-items:flex-end">
        <input type="month" name="month" value="${currentMonthLabel}" required />
        <button type="submit" class="success">فتح القفل</button>
      </form>
    </div>
  </div>
`;

const reportPermissionsRowsHtml =
  employeesList.length === 0
    ? "<tr><td colspan='2'>لا يوجد موظفون</td></tr>"
    : employeesList
        .map((emp) => {
          const perms = reportPermissionsByEmployee.get(emp.id) || {};
          return `
            <tr>
              <td>${escapeHtml(emp.name)} (${escapeHtml(emp.username)})</td>
              <td>
                <form method="POST" action="/admin/report-permissions" style="margin:0">
                  <input type="hidden" name="user_id" value="${emp.id}" />
                  <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center">
                    ${REPORT_DEFINITIONS.map(
                      (def) => `
                        <label style="display:inline-flex;align-items:center;gap:6px;background:#f8fafc;border:1px solid #dbe5ee;border-radius:999px;padding:5px 10px;font-size:12px;font-weight:bold">
                          <input type="checkbox" name="perm_${def.key}" ${perms[def.key] ? "checked" : ""} style="width:auto;margin:0" />
                          ${def.label}
                        </label>
                      `
                    ).join("")}
                  </div>
                  <button type="submit" style="width:auto;padding:6px 12px;font-size:12px;margin-top:8px">حفظ الصلاحيات</button>
                </form>
              </td>
            </tr>
          `;
        })
        .join("");
let topEmployee = null;
  let topHoursEmployee = null;
  if (employeesList.length > 0) {
    const ranked = employeesList.map((emp) => {
      const p = calculateMonthlyPayroll(
        emp.id,
        emp.salary,
        currentMonth(),
        emp.absence_start_date,
        emp.absence_free_days
      );
      return { emp, p };
    });
    const withAttendance = ranked.filter((r) => r.p.attendedDays > 0);
    if (withAttendance.length > 0) {
      topEmployee = [...withAttendance].sort((a, b) => {
        if (a.p.absentDays !== b.p.absentDays) return a.p.absentDays - b.p.absentDays;
        return b.p.totalWorkMinutes - a.p.totalWorkMinutes;
      })[0];
      topHoursEmployee = [...withAttendance].sort(
        (a, b) => b.p.totalWorkMinutes - a.p.totalWorkMinutes
      )[0];
    }
  }

  const statsHtml = [
    { icon: "👥", label: "إجمالي الموظفين", value: employeesList.length, meta: "عدد حسابات الموظفين النشطة", color: "#0ea5a4" },
    { icon: "🛡️", label: "المديرون", value: adminCount, meta: "عدد الحسابات الإدارية", color: "#7c3aed" },
    { icon: "✅", label: "حضور اليوم", value: checkedInToday, meta: `من أصل ${employeesList.length} موظف`, color: "#15803d" },
    { icon: "🏁", label: "انصراف اليوم", value: checkedOutToday, meta: "المسجلون حتى الآن", color: "#0891b2" },
    { icon: "📝", label: "طلبات الإذن", value: pendingLeaves.length, meta: "طلبات تنتظر القرار", color: "#a16207" },
    { icon: "💵", label: "طلبات السلف", value: pendingAdvances.length, meta: "طلبات قيد المراجعة", color: "#b45309" },
    { icon: "📈", label: "طلبات الزيادات", value: pendingRaises.length, meta: "طلبات زيادة الراتب", color: "#b91c1c" },
  ]
    .map(
      (item) => `
        <div class="stat-card" style="position:relative;overflow:hidden;border-right:4px solid ${item.color}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start">
            <div class="stat-label">${item.label}</div>
            <div style="font-size:22px;background:${item.color}15;color:${item.color};width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center">${item.icon}</div>
          </div>
          <div class="stat-value" style="color:${item.color};margin-top:6px">${item.value}</div>
          <div class="stat-meta">${item.meta}</div>
        </div>
      `
    )
    .join("");

  const quickLinksHtml = [
    { href: "/admin/dashboard", icon: "📊", title: "لوحة التحكم الرئيسية", note: "مؤشرات حية ورسوم بيانية" },
    { href: "/admin/sales-comparison", icon: "⚖️", title: "مقارنة المبيعات", note: "ترينديول × المتجر الثاني" },
    { href: "/admin/sales-target", icon: "🎯", title: "أهداف المبيعات", note: "هدف شهري مع شريط تقدّم" },
    { href: "/admin/monthly-comparison", icon: "📈", title: "تقرير شهري مقارن", note: "مقارنة شهر بشهر للحضور والمبيعات" },
    { href: "/admin/employee-rankings", icon: "🏆", title: "ترتيب الموظفين", note: "الأكثر التزاماً والأكثر تأخيراً" },
    { href: "/admin/salary-report", icon: "💰", title: "تقرير الرواتب", note: "ملخص الشهر والخصومات والصافي" },
    { href: "/admin/salary-adjustments", icon: "➕", title: "حسومات وعلاوات", note: "إضافة مبالغ يدوية على الراتب" },
    { href: "/admin/loans", icon: "🏦", title: "السُلَف بالتقسيط", note: "منح وإدارة قروض الموظفين" },
    { href: "/admin/attendance-report", icon: "📅", title: "تقرير الحضور", note: "تفاصيل الأيام لكل موظف" },
    { href: "/admin/messages", icon: "💬", title: "المراسلات", note: "متابعة رسائل الموظفين" },
    { href: "/admin/employee-emails", icon: "📧", title: "إيميلات الموظفين", note: "تعديل البريد الإلكتروني والتنبيهات" },
    { href: "/admin/employees-import", icon: "📥", title: "استيراد موظفين CSV", note: "إضافة دفعة واحدة من جدول Excel" },
    { href: "/admin/exports", icon: "📤", title: "تصدير التقارير", note: "تنزيل CSV لـ Excel" },
    { href: "/admin/search", icon: "🔎", title: "بحث متقدّم", note: "بحث شامل في الموظفين والحضور" },
    { href: "/admin/second-store-sales", icon: "🏬", title: "المتجر الثاني", note: "لوحة منفصلة جاهزة للربط" }
  ]
    .map(
      (link) => `
        <a class="quick-link" href="${link.href}" style="display:flex;align-items:center;gap:12px">
          <div style="width:42px;height:42px;border-radius:12px;background:linear-gradient(135deg,#06264a,#092442);color:#2dd4bf;font-size:20px;display:flex;align-items:center;justify-content:center;flex-shrink:0">${link.icon}</div>
          <div style="flex:1;min-width:0">
            <span class="quick-link-title">${link.title}</span>
            <span class="quick-link-note">${link.note}</span>
          </div>
        </a>
      `
    )
    .join("");

  const raisesRowsHtml =
    pendingRaises.length === 0
      ? "<tr><td colspan='6'>لا توجد طلبات معلّقة</td></tr>"
      : pendingRaises
          .map(
            (r) => `
              <tr>
                <td>${escapeHtml(r.emp_name)} (${escapeHtml(r.emp_username)})</td>
                <td>${formatMoney(r.current_salary)}</td>
                <td style="color:#15803d;font-weight:bold">${formatMoney(r.requested_salary)}</td>
                <td>${escapeHtml(r.reason || "-")}</td>
                <td class="muted">${escapeHtml(r.created_at.slice(0, 10))}</td>
                <td>
                  <div class="actions-row">
                    <form method="POST" action="/admin/raise-request/approve" style="margin:0" onsubmit="return confirm('الموافقة على الزيادة؟ سيتم تحديث الراتب فورًا.');">
                      <input type="hidden" name="id" value="${r.id}" />
                      <button class="success" type="submit" data-testid="approve-raise-btn-${r.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">موافقة</button>
                    </form>
                    <form method="POST" action="/admin/raise-request/reject" style="margin:0">
                      <input type="hidden" name="id" value="${r.id}" />
                      <button class="danger" type="submit" data-testid="reject-raise-btn-${r.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">رفض</button>
                    </form>
                  </div>
                </td>
              </tr>
            `
          )
          .join("");

  const advancesRowsHtml =
    pendingAdvances.length === 0
      ? "<tr><td colspan='5'>لا توجد طلبات معلّقة</td></tr>"
      : pendingAdvances
          .map(
            (a) => `
              <tr>
                <td>${escapeHtml(a.emp_name)} (${escapeHtml(a.emp_username)})</td>
                <td style="color:#b45309;font-weight:bold">${formatMoney(a.amount)}</td>
                <td>${escapeHtml(a.reason || "-")}</td>
                <td class="muted">${escapeHtml(a.created_at.slice(0, 10))}</td>
                <td>
                  <div class="actions-row">
                    <form method="POST" action="/admin/advance/approve" style="margin:0" onsubmit="return confirm('الموافقة على السلفة؟ ستُخصم من راتب الشهر الحالي.');">
                      <input type="hidden" name="id" value="${a.id}" />
                      <button class="success" type="submit" data-testid="approve-advance-btn-${a.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">موافقة</button>
                    </form>
                    <form method="POST" action="/admin/advance/reject" style="margin:0">
                      <input type="hidden" name="id" value="${a.id}" />
                      <button class="danger" type="submit" data-testid="reject-advance-btn-${a.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">رفض</button>
                    </form>
                  </div>
                </td>
              </tr>
            `
          )
          .join("");

  const leavesRowsHtml =
    pendingLeaves.length === 0
      ? "<tr><td colspan='6'>لا توجد طلبات معلّقة</td></tr>"
      : pendingLeaves
          .map(
            (l) => `
              <tr>
                <td>${escapeHtml(l.date)}</td>
                <td>${
                  l.type === "early_departure"
                    ? '<span class="pill pill-warning">انصراف مبكر</span>'
                    : '<span class="pill pill-neutral">يوم كامل</span>'
                }</td>
                <td>${escapeHtml(l.emp_name)} (${escapeHtml(l.emp_username)})</td>
                <td>${escapeHtml(l.reason || "-")}</td>
                <td class="muted">${escapeHtml(l.created_at.slice(0, 10))}</td>
                <td>
                  <div class="actions-row">
                    <form method="POST" action="/admin/leave-request/approve" style="margin:0">
                      <input type="hidden" name="id" value="${l.id}" />
                      <button class="success" type="submit" data-testid="approve-leave-btn-${l.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">موافقة</button>
                    </form>
                    <form method="POST" action="/admin/leave-request/reject" style="margin:0">
                      <input type="hidden" name="id" value="${l.id}" />
                      <button class="danger" type="submit" data-testid="reject-leave-btn-${l.id}" style="width:auto;padding:6px 14px;font-size:12px;margin:0">رفض</button>
                    </form>
                    <form method="POST" action="/admin/leave-request/delete" style="margin:0" onsubmit="return confirm('هل أنت متأكد من حذف هذا الطلب؟');">
                      <input type="hidden" name="id" value="${l.id}" />
                      <button type="submit" class="danger" style="width:auto;padding:6px 14px;font-size:12px;margin:0">حذف</button>
                    </form>
                  </div>
                </td>
              </tr>
            `
          )
          .join("");

  const recentAdvancesHtml =
    recentAdvances.length === 0
      ? "<tr><td colspan='5'>لا توجد سلف موافق عليها بعد</td></tr>"
      : recentAdvances
          .map(
            (a) => `
              <tr>
                <td>${escapeHtml(a.emp_name)}</td>
                <td style="color:#b45309">${formatMoney(a.amount)}</td>
                <td>${a.type === "granted" ? "منحة" : "طلب"}</td>
                <td>${a.deduction_month || "-"}</td>
                <td>${escapeHtml(a.reason || "-")}</td>
              </tr>
            `
          )
          .join("");

  const usersHtml = users
    .map(
      (user) => `
        <tr>
          <td>${user.id}</td>
          <td>${escapeHtml(user.name)}</td>
          <td>${escapeHtml(user.username)}</td>
          <td>${
            user.role === "admin"
              ? '<span class="pill pill-warning">مدير عام</span>'
              : user.role === "manager"
                ? '<span class="pill" style="background:#7c3aed;color:#fff">مدير فرع</span>'
                : user.role === "accountant"
                  ? '<span class="pill" style="background:#0891b2;color:#fff">محاسب</span>'
                  : '<span class="pill pill-neutral">موظف</span>'
          }</td>
          <td>
            ${
              user.role === "admin"
                ? "—"
                : `<form method="POST" action="/admin/set-salary" class="inline-form">
                    <input type="hidden" name="id" value="${user.id}" />
                    <input type="number" name="salary" value="${user.salary || 0}" min="0" step="0.01" data-testid="salary-input-${user.id}" />
                    <button type="submit" data-testid="save-salary-btn-${user.id}" style="padding:6px 10px;font-size:13px">حفظ</button>
                  </form>`
            }
          </td>
          <td>
            ${
              user.role === "admin" && user.id === req.session.user.id
                ? '<span class="muted">الحساب الحالي</span>'
                : `<div class="actions-row" style="flex-direction:column;align-items:stretch;gap:6px">
                    <form method="POST" action="/admin/set-role" class="inline-form" onsubmit="return confirm('تغيير صلاحية ${escapeHtml(user.name)}؟');" style="display:flex;gap:4px;margin:0">
                      <input type="hidden" name="id" value="${user.id}" />
                      <select name="role" data-testid="role-select-${user.id}" style="padding:5px;font-size:12px;margin:0;flex:1">
                        <option value="employee" ${user.role === "employee" ? "selected" : ""}>موظف</option>
                        <option value="accountant" ${user.role === "accountant" ? "selected" : ""}>محاسب</option>
                        <option value="manager" ${user.role === "manager" ? "selected" : ""}>مدير فرع</option>
                        <option value="admin" ${user.role === "admin" ? "selected" : ""}>مدير عام</option>
                      </select>
                      <button type="submit" data-testid="save-role-btn-${user.id}" style="width:auto;padding:5px 10px;font-size:12px;margin:0;background:#7c3aed">حفظ الصلاحية</button>
                    </form>
                    ${
                      user.role !== "admin"
                        ? `<form method="POST" action="/admin/reset-absence" class="inline-form" style="display:flex;gap:4px;margin:0">
                            <input type="hidden" name="id" value="${user.id}" />
                            <input type="number" name="days" value="${user.absence_free_days || 0}" min="0" max="31" title="عدد أيام التصفير" style="margin:0;flex:1" />
                            <button type="submit" data-testid="reset-absence-btn-${user.id}" style="padding:5px 10px;font-size:12px;background:#0891b2;width:auto;margin:0">تصفير الغياب</button>
                          </form>
                          <form method="POST" action="/admin/delete-employee" style="margin:0" onsubmit="return confirm('هل أنت متأكد من حذف ${escapeHtml(user.name)}؟ سيتم حذف جميع سجلاته أيضًا.');">
                            <input type="hidden" name="id" value="${user.id}" />
                            <button class="danger" type="submit" data-testid="delete-employee-btn-${user.id}" style="width:100%;padding:5px 14px;font-size:12px;margin:0">حذف الحساب</button>
                          </form>`
                        : ""
                    }
                  </div>`
            }
          </td>
        </tr>
      `
    )
    .join("");

  const attendanceHtml = attendance
    .map((row) => {
      const calc = calculateAttendance(row);
      return `
        <tr>
          <td>${escapeHtml(row.date)}</td>
          <td>${escapeHtml(row.name)}</td>
          <td>${escapeHtml(row.username)}</td>
          <td>${formatTime(row.check_in)}</td>
          <td>${formatTime(row.check_out)}</td>
          <td>${minutesToHoursText(calc.workMinutes)}</td>
          <td>${calc.overtimeMinutes} دقيقة</td>
          <td>${calc.shortfallMinutes} دقيقة</td>
        </tr>
      `;
    })
    .join("");

  const honorBlock =
    topEmployee || topHoursEmployee
      ? `
        <div class="surface" data-testid="employee-of-month-banner" style="background:linear-gradient(135deg,#fff7da,#fde68a);border-color:#e3c07b;">
          <div class="surface-header" style="margin-bottom:6px">
            <h2 class="surface-title" style="border:none;padding:0;margin:0">موظفو شهر ${currentMonth()}</h2>
          </div>
          ${
            topEmployee
              ? `<p style="margin:8px 0 0"><b>الأكثر التزامًا:</b> <span data-testid="top-employee-name">${escapeHtml(topEmployee.emp.name)}</span> <span class="muted">غياب ${topEmployee.p.absentDays} يوم، ${minutesToHoursText(topEmployee.p.totalWorkMinutes)}</span></p>`
              : ""
          }
          ${
            topHoursEmployee
              ? `<p style="margin:8px 0 0"><b>الأكثر ساعات عمل:</b> <span data-testid="top-hours-employee-name">${escapeHtml(topHoursEmployee.emp.name)}</span> <span class="muted">${minutesToHoursText(topHoursEmployee.p.totalWorkMinutes)}، إضافي ${topHoursEmployee.p.totalOvertimeMinutes} دقيقة</span></p>`
              : ""
          }
        </div>
      `
      : "";

  res.send(
    layoutForUser(
      "لوحة المدير",
      `
      <div class="dashboard-shell">
        <div style="background:linear-gradient(135deg,#06264a 0%,#031b35 100%);border-radius:24px;padding:24px;color:white;box-shadow:0 14px 30px rgba(3,27,53,0.25);position:relative;overflow:hidden">
          <div style="position:absolute;top:-40px;left:-30px;width:160px;height:160px;background:radial-gradient(circle,rgba(20,184,166,0.25),transparent 70%);"></div>
          <div style="position:absolute;bottom:-50px;right:-40px;width:200px;height:200px;background:radial-gradient(circle,rgba(45,212,191,0.18),transparent 70%);"></div>
          <div class="dashboard-toolbar" style="position:relative;z-index:1">
            <div>
              <div style="display:inline-flex;align-items:center;gap:8px;background:rgba(45,212,191,0.18);color:#2dd4bf;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:bold;margin-bottom:10px">⚙️ لوحة الإدارة</div>
              <h1 class="dashboard-title" data-testid="admin-title" style="color:white;font-size:30px">مرحبًا، ${escapeHtml(req.session.user.name)}</h1>
              <p class="dashboard-subtitle" style="color:#94a3b8">إدارة الموظفين والحضور والطلبات والرواتب من مكان واحد.</p>
            </div>
            <div class="toolbar-actions no_print">
              <details style="display:block;width:100%;margin:10px 0;position:relative;z-index:9999">
  <summary style="cursor:pointer;background:#7c5e3c;color:white;padding:12px 16px;border-radius:12px;font-weight:bold;text-align:center">
    📂 التقارير والإعدادات
  </summary>

  <div style="background:white;border:1px solid #e5d6c3;border-radius:12px;box-shadow:0 8px 20px rgba(0,0,0,0.12);padding:12px;margin-top:10px">
    <a href="/admin/salary-report" data-testid="salary-report-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">💰 تقرير الرواتب</a>
    <a href="/admin/attendance-report" data-testid="attendance-report-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">📅 تقرير الحضور اليومي</a>
    <a href="/admin/employee-emails" data-testid="employee-emails-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">📧 تعديل إيميلات الموظفين</a>
    <a href="/admin/trendyol-sales" data-testid="trendyol-sales-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">🛒 مبيعات ترينديول</a>
    <a href="/admin/second-store-sales" data-testid="second-store-sales-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">🏬 المتجر الثاني</a>
  <a href="/admin/download-db-backup" data-testid="db-backup-link" style="display:block;margin:8px 0;color:#7c5e3c;font-weight:bold;text-decoration:none">⬇️ تحميل نسخة احتياطية</a>
  </div>
</details>
              <a href="/admin/messages" style="background:linear-gradient(90deg,#14b8a6,#0ea5a4);color:white;padding:10px 14px;border-radius:10px;text-decoration:none;font-weight:bold">💬 المراسلات</a>
              <a href="/logout" data-testid="logout-link" style="background:rgba(185,28,28,0.85);color:white;padding:10px 14px;border-radius:10px;text-decoration:none;font-weight:bold">🚪 خروج</a>
            </div>
          </div>
        </div>

        ${fcAlertHtml}

        ${permAlertHtml}

        ${monthLockAlertHtml}

        ${backupAlertHtml}

        ${otpFallbackAlertHtml}

        <div class="surface" style="background:linear-gradient(135deg,#ecfdf5,#f0fdfa);border-color:#86efac">
          <div class="surface-header">
            <h2 class="surface-title">🟢 موظفون داخل الدوام الآن <span class="pill ${activeNow.length > 0 ? "pill-success" : "pill-neutral"}" style="margin-right:6px">${activeNow.length}</span></h2>
            <span class="surface-note">يمكنك إنهاء دوام أي موظف الآن، وسيتم تسجيل وقت الانصراف وإرسال إشعار له.</span>
          </div>
          ${activeNowHtml}
        </div>

        <div class="stat-grid">
          ${statsHtml}
        </div>

        <div class="quick-links no_print">
          ${quickLinksHtml}
        </div>

        ${monthLockCardHtml}

        <div class="surface no_print">
          <div class="surface-header">
            <h2 class="surface-title">النسخ الاحتياطي</h2>
            <span class="surface-note">نسخة سريعة الآن + تحميل يدوي</span>
          </div>
          <div class="actions-row" style="justify-content:flex-start">
            <form method="POST" action="/admin/run-backup" style="margin:0">
              <button type="submit">إنشاء نسخة الآن</button>
            </form>
            <a href="/admin/download-db-backup" style="background:#0f766e;color:white;padding:10px 14px;border-radius:10px">تحميل نسخة مباشرة</a>
          </div>
        </div>

        <div class="surface">
          <div class="surface-header">
            <h2 class="surface-title">صلاحيات التقارير للموظفين</h2>
            <span class="surface-note">اختر التقارير التي يستطيع الموظف الوصول إليها.</span>
          </div>
          <div class="table-wrap">
            <table data-testid="report-permissions-table">
              <tr><th>الموظف</th><th>التقارير المسموح بها</th></tr>
              ${reportPermissionsRowsHtml}
            </table>
          </div>
        </div>

        ${honorBlock}

        <div class="split-layout">
          <div class="stack-layout">
            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">طلبات زيادة الراتب</h2>
                <span class="pill ${pendingRaises.length > 0 ? "pill-danger" : "pill-neutral"}">${pendingRaises.length} معلّق</span>
              </div>
              <div class="table-wrap">
                <table data-testid="pending-raises-table">
                  <tr><th>الموظف</th><th>الحالي</th><th>المطلوب</th><th>السبب</th><th>التاريخ</th><th>الإجراء</th></tr>
                  ${raisesRowsHtml}
                </table>
              </div>
            </div>

            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">طلبات السلفة</h2>
                <span class="pill ${pendingAdvances.length > 0 ? "pill-danger" : "pill-neutral"}">${pendingAdvances.length} معلّق</span>
              </div>
              <div class="table-wrap">
                <table data-testid="pending-advances-table">
                  <tr><th>الموظف</th><th>المبلغ</th><th>السبب</th><th>التاريخ</th><th>الإجراء</th></tr>
                  ${advancesRowsHtml}
                </table>
              </div>
            </div>

            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">طلبات الإذن</h2>
                <span class="pill ${pendingLeaves.length > 0 ? "pill-danger" : "pill-neutral"}">${pendingLeaves.length} معلّق</span>
              </div>
              <div class="table-wrap">
                <table data-testid="pending-leaves-table">
                  <tr><th>التاريخ</th><th>النوع</th><th>الموظف</th><th>السبب</th><th>تاريخ الطلب</th><th>الإجراء</th></tr>
                  ${leavesRowsHtml}
                </table>
              </div>
            </div>
          </div>

          <div class="stack-layout">
            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">منح سلفة مباشرة</h2>
                <span class="surface-note">تُسجَّل كموافقة مباشرة وتُخصم من الشهر الحالي.</span>
              </div>
              <form method="POST" action="/admin/grant-advance" data-testid="grant-advance-form">
                <label>اختر الموظف</label>
                <select name="user_id" data-testid="grant-advance-user-select" required>
                  <option value="">— اختر —</option>
                  ${employeesList.map((e) => `<option value="${e.id}">${escapeHtml(e.name)} (${escapeHtml(e.username)})</option>`).join("")}
                </select>
                <div class="form-grid">
                  <div>
                    <label>المبلغ (ر.س)</label>
                    <input type="number" name="amount" min="1" step="0.01" data-testid="grant-advance-amount" required />
                  </div>
                  <div>
                    <label>السبب</label>
                    <input type="text" name="reason" maxlength="300" data-testid="grant-advance-reason" placeholder="مكافأة، مساعدة، إلخ" />
                  </div>
                </div>
                <button type="submit" data-testid="grant-advance-submit" style="margin-top:8px;background:#0891b2">منح السلفة</button>
              </form>
            </div>

            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">إضافة موظف جديد</h2>
                <span class="surface-note">إنشاء حساب موظف جديد مع الراتب والبريد إن وجد.</span>
              </div>
              <form method="POST" action="/admin/add-employee" data-testid="add-employee-form">
                <div class="form-grid">
                  <div>
                    <label>اسم الموظف</label>
                    <input name="name" data-testid="new-employee-name-input" required />
                  </div>
                  <div>
                    <label>اسم المستخدم</label>
                    <input name="username" data-testid="new-employee-username-input" required />
                  </div>
                  <div>
                    <label>كلمة المرور</label>
                    <input name="password" type="password" data-testid="new-employee-password-input" required />
                  </div>
                  <div>
                    <label>الراتب الشهري</label>
                    <input name="salary" type="number" min="0" step="0.01" value="0" data-testid="new-employee-salary-input" />
                  </div>
                  <div style="grid-column:1 / -1">
                    <label>البريد الإلكتروني</label>
                    <input name="email" type="email" data-testid="new-employee-email-input" placeholder="employee@example.com" />
                  </div>
                </div>
                <button type="submit" data-testid="add-employee-submit-button">إضافة الموظف</button>
              </form>
            </div>

            <div class="surface">
              <div class="surface-header">
                <h2 class="surface-title">تغيير كلمة مرور المدير</h2>
                <span class="surface-note">سيتم تسجيل الخروج بعد الحفظ مباشرة.</span>
              </div>
              <form method="POST" action="/admin/change-password" data-testid="change-password-form">
                <label>كلمة المرور الحالية</label>
                <input name="current_password" type="password" data-testid="current-password-input" required />
                <div class="form-grid">
                  <div>
                    <label>كلمة المرور الجديدة</label>
                    <input name="new_password" type="password" minlength="8" data-testid="new-password-input" required />
                  </div>
                  <div>
                    <label>تأكيد كلمة المرور</label>
                    <input name="confirm_password" type="password" minlength="8" data-testid="confirm-password-input" required />
                  </div>
                </div>
                <button type="submit" data-testid="change-password-submit-button">تغيير كلمة المرور</button>
              </form>
            </div>
          </div>
        </div>

        <div class="surface">
          <div class="surface-header">
            <h2 class="surface-title">الموظفون</h2>
            <span class="surface-note">تعديل الراتب والصلاحيات والحذف من نفس الجدول.</span>
          </div>
          <div class="table-wrap">
            <table data-testid="users-table">
              <tr><th>ID</th><th>الاسم</th><th>اسم المستخدم</th><th>الصلاحية</th><th>الراتب الشهري</th><th>إجراءات</th></tr>
              ${usersHtml}
            </table>
          </div>
        </div>

        <div class="surface">
          <div class="surface-header">
            <h2 class="surface-title">آخر السلف الموافق عليها</h2>
            <span class="surface-note">آخر 10 سجلات معتمدة.</span>
          </div>
          <div class="table-wrap">
            <table data-testid="recent-advances-table">
              <tr><th>الموظف</th><th>المبلغ</th><th>النوع</th><th>شهر الخصم</th><th>السبب</th></tr>
              ${recentAdvancesHtml}
            </table>
          </div>
        </div>

        <div class="surface">
          <div class="surface-header">
            <h2 class="surface-title">تقرير الحضور والانصراف</h2>
            <span class="surface-note">آخر السجلات المسجلة مرتبة حسب التاريخ.</span>
          </div>
          <div class="table-wrap">
            <table data-testid="attendance-report-table">
              <tr><th>التاريخ</th><th>الموظف</th><th>اسم المستخدم</th><th>الحضور</th><th>الانصراف</th><th>ساعات العمل</th><th>الإضافي</th><th>النقص</th></tr>
              ${attendanceHtml || "<tr><td colspan='8'>لا توجد سجلات</td></tr>"}
            </table>
          </div>
        </div>
      </div>
      `,
      req
    )
  );
});

app.post("/admin/add-employee", requireAdmin, (req, res) => {
  const { name, username, password } = req.body;
  const salary = parseFloat(req.body.salary) || 0;
  const email = (req.body.email || "").trim() || null;

  if (!name || !username || !password) {
    return res.send("جميع الحقول مطلوبة");
  }
  const passwordErr = passwordValidationError(password);
  if (passwordErr) {
    return res.status(400).send(passwordErr);
  }
  if (salary < 0) {
    return res.send("الراتب يجب أن يكون رقمًا موجبًا");
  }

  const hashedPassword = bcrypt.hashSync(password, 10);
  const today = todayLocalYMD();

  try {
    db.prepare(`
      INSERT INTO users (name, username, password, role, salary, absence_start_date, email)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(name, username, hashedPassword, "employee", salary, today, email);

    res.redirect("/admin");
  } catch (error) {
    res.send("اسم المستخدم موجود مسبقًا");
  }
});

app.post("/admin/reset-absence", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  const daysRaw = parseInt(req.body.days, 10);
  const allowedDays = Number.isNaN(daysRaw) || daysRaw < 0 ? 0 : Math.min(daysRaw, 31);

  if (!id || Number.isNaN(id)) {
    return res.status(400).send("معرّف غير صالح");
  }

  const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(id);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (target.role === "admin") return res.status(403).send("حساب المدير ليس له غياب");

  db.prepare(`
    UPDATE users
    SET absence_free_days = ?
    WHERE id = ? AND role = 'employee'
  `).run(allowedDays, id);

  return res.redirect("/admin/attendance-report");
});

app.post("/admin/set-salary", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  const salary = parseFloat(req.body.salary);
  if (!id || Number.isNaN(id)) return res.status(400).send("معرّف غير صالح");
  if (Number.isNaN(salary) || salary < 0) return res.status(400).send("راتب غير صالح");

  const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(id);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (target.role === "admin") return res.status(403).send("لا يمكن تحديد راتب لحساب المدير");

  db.prepare("UPDATE users SET salary = ? WHERE id = ?").run(salary, id);
  res.redirect("/admin");
});

app.post("/admin/change-password", requireAdmin, (req, res) => {
  const { current_password, new_password, confirm_password } = req.body;

  if (!current_password || !new_password || !confirm_password) {
    return res.send("جميع الحقول مطلوبة");
  }
  const adminPassErr = passwordValidationError(new_password);
  if (adminPassErr) {
    return res.send(adminPassErr);
  }
  if (new_password !== confirm_password) {
    return res.send("كلمة المرور الجديدة وتأكيدها غير متطابقين");
  }

  const me = db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.user.id);
  if (!me) return res.status(404).send("المستخدم غير موجود");
  if (!bcrypt.compareSync(current_password, me.password)) {
    return res.send("كلمة المرور الحالية غير صحيحة");
  }

  const hashed = bcrypt.hashSync(new_password, 10);
  db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashed, me.id);

  req.session.destroy(() => {
    res.redirect("/login?changed=1");
  });
});

app.post("/admin/payroll-lock", requireAdmin, (req, res) => {
  const month = String(req.body.month || currentMonth()).trim();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).send("الشهر غير صالح");
  }

  db.prepare(`
    INSERT INTO payroll_month_locks (month, closed_at, closed_by_user_id, note)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(month) DO UPDATE SET
      closed_at = excluded.closed_at,
      closed_by_user_id = excluded.closed_by_user_id,
      note = excluded.note
  `).run(
    month,
    new Date().toISOString(),
    req.session.user.id,
    String(req.body.note || "").slice(0, 300)
  );

  return res.redirect("/admin?month_locked=1");
});

app.post("/admin/payroll-unlock", requireAdmin, (req, res) => {
  const month = String(req.body.month || currentMonth()).trim();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).send("الشهر غير صالح");
  }

  db.prepare("DELETE FROM payroll_month_locks WHERE month = ?").run(month);
  return res.redirect("/admin?month_unlocked=1");
});


app.get("/admin/salary-report", requireReportAccess(REPORT_KEYS.SALARY), (req, res) => {
  const month = typeof req.query.month === "string" ? req.query.month : currentMonth();
  const info = monthInfo(month);

  const employees = db
    .prepare("SELECT * FROM users WHERE role = 'employee' ORDER BY name ASC")
    .all();

  const payrollRows = employees.map((emp) => {
    const p = calculateMonthlyPayroll(
      emp.id,
      emp.salary,
      month,
      emp.absence_start_date,
      emp.absence_free_days
    );
    return { emp, p };
  });

  const totals = payrollRows.reduce(
    (acc, row) => {
      acc.salary += row.p.salary || 0;
      acc.net += row.p.netSalary || 0;
      acc.absence += row.p.absenceDeduction || 0;
      acc.shortfall += row.p.shortfallDeduction || 0;
      acc.overtime += row.p.overtimeBonus || 0;
      return acc;
    },
    { salary: 0, net: 0, absence: 0, shortfall: 0, overtime: 0 }
  );

  const rowsHtml = payrollRows
    .map(({ emp, p }) => {
      return `
        <tr>
          <td>${escapeHtml(emp.name)}</td>
          <td>${escapeHtml(emp.username)}</td>
          <td>${p.attendedDays}</td>
          <td style="color:#15803d">${p.approvedLeaveDays}</td>
          <td style="color:${p.absentDays > 0 ? "#b91c1c" : "#334155"}">${p.absentDays}</td>
          <td>${p.totalShortfallMinutes} د</td>
          <td>${p.totalOvertimeMinutes} د</td>
          <td>${formatMoney(p.salary)}</td>
          <td>${formatMoney(p.dailyRate)}</td>
          <td style="color:#b91c1c">${formatMoney(p.absenceDeduction)}</td>
          <td style="color:#b91c1c">${formatMoney(p.shortfallDeduction)}</td>
          <td style="color:#15803d">+${formatMoney(p.overtimeBonus)}</td>
          <td style="color:#15803d;font-weight:bold">${formatMoney(p.netSalary)}</td>
          <td class="no_print">
            <a href="/admin/salary-slip/${emp.id}/${info.label}" target="_blank"
               style="background:#06264a;color:white;padding:6px 12px;border-radius:8px;text-decoration:none;font-size:12px;white-space:nowrap">
              🧾 قسيمة
            </a>
          </td>
        </tr>
      `;
    })
    .join("");

  res.send(
    layoutForUser(
      `تقرير الرواتب — ${info.label}`,
      `
      <div class="printable-report report-shell">
        <div class="dashboard-toolbar no_print">
          <div>
            <h1 class="dashboard-title" data-testid="salary-report-title">تقرير الرواتب — ${info.label}</h1>
            <p class="dashboard-subtitle">ملخص شهري منظم للراتب والغياب والنقص والإضافي لكل موظف.</p>
          </div>
          <div class="toolbar-actions">
            <a href="/admin/attendance-report?month=${info.label}" data-testid="goto-attendance-report" style="background:#0f766e;color:white;padding:10px 14px;border-radius:10px">تقرير الحضور</a>
            <a href="/admin" data-testid="back-to-admin" style="background:#7c5e3c;color:white;padding:10px 14px;border-radius:10px">لوحة المدير</a>
            <a href="/logout" data-testid="logout-link" style="background:#64748b;color:white;padding:10px 14px;border-radius:10px">خروج</a>
          </div>
        </div>

        <div class="report-sheet">
          <form method="GET" action="/admin/salary-report" data-testid="month-filter-form" class="no_print">
            <div class="form-grid">
              <div>
                <label>اختر الشهر</label>
                <input type="month" name="month" value="${info.label}" data-testid="month-input" required />
              </div>
              <div>
                <label>&nbsp;</label>
                <button type="submit" data-testid="apply-month-filter">عرض التقرير</button>
              </div>
            </div>
          </form>

          <div class="report-meta" style="margin-top:14px">
            <div class="report-meta-item">
              <div class="report-meta-label">أيام الشهر</div>
              <div class="report-meta-value"><span data-testid="month-days-total">${info.lastDate}</span> يوم</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">عدد الموظفين</div>
              <div class="report-meta-value">${employees.length}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إجمالي الرواتب الأساسية</div>
              <div class="report-meta-value">${formatMoney(totals.salary)}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إجمالي صافي الرواتب</div>
              <div class="report-meta-value">${formatMoney(totals.net)}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إجمالي خصم الغياب</div>
              <div class="report-meta-value">${formatMoney(totals.absence)}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إجمالي خصم النقص</div>
              <div class="report-meta-value">${formatMoney(totals.shortfall)}</div>
            </div>
          </div>

          <p class="muted" style="margin:14px 0 0">الصيغة: اليومي = الراتب ÷ ${info.lastDate} | الدقيقة = اليومي ÷ ${WORKING_MINUTES_PER_DAY} | الصافي = الراتب − خصم الغياب − خصم النقص + مكافأة الإضافي</p>

          <div class="report-table-wrap" style="margin-top:16px">
            <table data-testid="monthly-report-table">
              <tr><th>الموظف</th><th>المستخدم</th><th>الحضور</th><th>إذن</th><th>الغياب</th><th>النقص</th><th>الإضافي</th><th>الراتب</th><th>اليومي</th><th>خصم الغياب</th><th>خصم النقص</th><th>الإضافي المالي</th><th>الصافي</th><th class="no_print">قسيمة</th></tr>
              ${rowsHtml || "<tr><td colspan='14'>لا يوجد موظفون</td></tr>"}
            </table>
          </div>
        </div>
      </div>
      `,
      req
    )
  );
});

app.get("/admin/report", requireReportAccess(REPORT_KEYS.SALARY), (req, res) => {
  const q = req.query.month ? `?month=${encodeURIComponent(req.query.month)}` : "";
  res.redirect("/admin/salary-report" + q);
});

app.get("/admin/attendance-report", requireReportAccess(REPORT_KEYS.ATTENDANCE), (req, res) => {
  const month = typeof req.query.month === "string" ? req.query.month : currentMonth();
  const info = monthInfo(month);

  const employees = db
    .prepare("SELECT * FROM users WHERE role = 'employee' ORDER BY name ASC")
    .all();

  const selectedUserId = req.query.user_id ? parseInt(req.query.user_id, 10) : null;
  const employeeOptions = employees
    .map(
      (e) =>
        `<option value="${e.id}" ${selectedUserId === e.id ? "selected" : ""}>${escapeHtml(e.name)} (${escapeHtml(e.username)})</option>`
    )
    .join("");

  const targetEmployees = selectedUserId
    ? employees.filter((e) => e.id === selectedUserId)
    : employees;

  const statusBadge = (status) => {
    const map = {
      attended: '<span class="pill pill-success">حضور</span>',
      leave_approved: '<span class="pill pill-neutral">إذن موافق</span>',
      absent: '<span class="pill pill-danger">غياب</span>',
      friday: '<span class="pill pill-neutral">الجمعة</span>',
      future: '<span class="muted">—</span>',
      before_start: '<span class="muted">قبل البداية</span>',
    };
    return map[status] || status;
  };

  const sectionsHtml = targetEmployees
    .map((emp) => {
      const p = calculateMonthlyPayroll(
        emp.id,
        emp.salary,
        month,
        emp.absence_start_date,
        emp.absence_free_days
      );

      const daysHtml = p.dailyLog
        .map((d) => {
          return `
            <tr>
              <td>${d.date}</td>
              <td>${statusBadge(d.status)}</td>
              <td>${formatTime(d.checkIn)}</td>
              <td>${formatTime(d.checkOut)}</td>
              <td>${minutesToHoursText(d.workMinutes)}</td>
              <td>${d.leave ? (d.leave.type === "early_departure" ? "انصراف مبكر" : "يوم كامل") : "—"}</td>
              <td>${d.leave ? escapeHtml(d.leave.reason || "-") : "—"}</td>
            </tr>
          `;
        })
        .join("");

      return `
        <div class="report-sheet employee-report-block">
          <div class="surface-header">
            <h3 class="surface-title" style="font-size:18px">${escapeHtml(emp.name)} (${escapeHtml(emp.username)})</h3>
            <span class="surface-note">بداية احتساب الغياب: ${escapeHtml(p.absenceStartDate || "—")}</span>
          </div>
          <div class="report-meta">
            <div class="report-meta-item">
              <div class="report-meta-label">أيام الحضور</div>
              <div class="report-meta-value">${p.attendedDays}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إذن موافق</div>
              <div class="report-meta-value">${p.approvedLeaveDays}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">الغياب</div>
              <div class="report-meta-value">${p.absentDays}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">إجمالي العمل</div>
              <div class="report-meta-value">${minutesToHoursText(p.totalWorkMinutes)}</div>
            </div>
          </div>
          <div class="report-table-wrap" style="margin-top:14px">
            <table data-testid="daily-log-table-${emp.id}">
              <tr><th>التاريخ</th><th>الحالة</th><th>الحضور</th><th>الانصراف</th><th>ساعات العمل</th><th>نوع الإذن</th><th>سبب الإذن</th></tr>
              ${daysHtml}
            </table>
          </div>
        </div>
      `;
    })
    .join("");

  res.send(
    layoutForUser(
      `تقرير الحضور — ${info.label}`,
      `
      <div class="printable-report report-shell">
        <div class="dashboard-toolbar no_print">
          <div>
            <h1 class="dashboard-title" data-testid="attendance-report-title">تقرير الحضور اليومي — ${info.label}</h1>
            <p class="dashboard-subtitle">عرض منظم ليوميات الحضور والانصراف والإذن لكل موظف.</p>
          </div>
          <div class="toolbar-actions">
            <a href="/admin/salary-report?month=${info.label}" data-testid="goto-salary-report" style="background:#0f766e;color:white;padding:10px 14px;border-radius:10px">تقرير الرواتب</a>
            <a href="/admin" data-testid="back-to-admin" style="background:#7c5e3c;color:white;padding:10px 14px;border-radius:10px">لوحة المدير</a>
            <a href="/logout" data-testid="logout-link" style="background:#64748b;color:white;padding:10px 14px;border-radius:10px">خروج</a>
          </div>
        </div>

        <div class="report-sheet">
          <form method="GET" action="/admin/attendance-report" data-testid="att-filter-form" class="no_print">
            <div class="form-grid">
              <div>
                <label>الشهر</label>
                <input type="month" name="month" value="${info.label}" data-testid="month-input" required />
              </div>
              <div>
                <label>الموظف</label>
                <select name="user_id" data-testid="employee-select">
                  <option value="">كل الموظفين</option>
                  ${employeeOptions}
                </select>
              </div>
              <div>
                <label>&nbsp;</label>
                <button type="submit" data-testid="apply-att-filter">عرض التقرير</button>
              </div>
            </div>
          </form>

          <div class="report-meta" style="margin-top:14px">
            <div class="report-meta-item">
              <div class="report-meta-label">الشهر</div>
              <div class="report-meta-value">${info.label}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">أيام الشهر</div>
              <div class="report-meta-value">${info.lastDate}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">أيام العمل</div>
              <div class="report-meta-value">${info.workingDaysTotal}</div>
            </div>
            <div class="report-meta-item">
              <div class="report-meta-label">الموظفون المعروضون</div>
              <div class="report-meta-value">${targetEmployees.length}</div>
            </div>
          </div>

          <div class="surface" style="margin-top:14px">
            <div class="surface-header" style="margin-bottom:0">
              <h2 class="surface-title" style="font-size:17px">دليل الحالات</h2>
            </div>
            <div class="actions-row" style="justify-content:flex-start;margin-top:10px">
              ${statusBadge("attended")}
              ${statusBadge("leave_approved")}
              ${statusBadge("absent")}
              ${statusBadge("friday")}
            </div>
          </div>
        </div>

        ${sectionsHtml || '<div class="report-sheet"><p data-testid="no-employees">لا يوجد موظفون</p></div>'}
      </div>
      `,
      req
    )
  );
});

app.post("/admin/delete-employee", requireAdmin, (req, res) => {
  const id = parseInt(req.body.id, 10);
  if (!id || Number.isNaN(id)) return res.status(400).send("معرّف غير صالح");

  const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(id);
  if (!target) return res.status(404).send("الموظف غير موجود");
  if (target.role === "admin") return res.status(403).send("لا يمكن حذف حساب المدير");

  const deleteAll = db.transaction((userId) => {
    db.prepare("DELETE FROM messages WHERE from_user_id = ? OR to_user_id = ?").run(userId, userId);
    db.prepare("DELETE FROM advances WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM salary_raise_requests WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM leave_requests WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM attendance WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM report_permissions WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  });
  deleteAll(id);

  res.redirect("/admin");
});

// ============================================================================
// === المرحلة 1: لوحة التحكم الرئيسية + الرسوم البيانية + التقارير المقارنة ===
// ============================================================================

function phase1Layout({ title, body, activeTab = "" }) {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} - ${escapeHtml(COMPANY_NAME)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;900&display=swap" rel="stylesheet">
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <style>
    * { box-sizing: border-box; }
    body { margin:0; font-family: 'Tajawal', sans-serif; background:#f1f5f9; color:#0f172a; }
    .topbar { background: linear-gradient(135deg,#06264a,#0f766e); color:#fff; padding:14px 20px; display:flex; justify-content:space-between; align-items:center; box-shadow:0 4px 14px rgba(6,38,74,.15); }
    .topbar a { color:#a7f3d0; text-decoration:none; font-weight:bold; }
    .topbar h1 { margin:0; font-size:18px; }
    .container { max-width:1280px; margin:20px auto; padding:0 16px; }
    .tabs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:18px; }
    .tabs a { background:#fff; padding:10px 16px; border-radius:10px; text-decoration:none; color:#475569; font-weight:bold; border:1px solid #e2e8f0; transition:.2s; }
    .tabs a:hover { background:#f0fdfa; color:#0f766e; border-color:#5eead4; }
    .tabs a.active { background:#06264a; color:#fff; border-color:#06264a; }
    .grid { display:grid; gap:14px; }
    .grid-4 { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
    .grid-2 { grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); }
    .kpi { background:#fff; padding:18px; border-radius:14px; box-shadow:0 2px 10px rgba(6,38,74,.06); border-right:4px solid var(--c, #0f766e); }
    .kpi-label { color:#64748b; font-size:13px; font-weight:bold; margin-bottom:8px; }
    .kpi-value { font-size:28px; font-weight:900; color:var(--c, #0f766e); }
    .kpi-meta { color:#94a3b8; font-size:12px; margin-top:6px; }
    .card { background:#fff; padding:18px; border-radius:14px; box-shadow:0 2px 10px rgba(6,38,74,.06); margin-bottom:14px; }
    .card h3 { margin:0 0 14px 0; color:#06264a; font-size:16px; display:flex; align-items:center; gap:8px; }
    table { width:100%; border-collapse:collapse; font-size:14px; }
    th,td { padding:10px 8px; text-align:right; border-bottom:1px solid #e2e8f0; }
    th { background:#f8fafc; font-weight:bold; color:#475569; font-size:13px; }
    tr:hover { background:#f8fafc; }
    .pill { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:bold; }
    .pill-good { background:#dcfce7; color:#15803d; }
    .pill-bad { background:#fee2e2; color:#b91c1c; }
    .pill-warn { background:#fef3c7; color:#a16207; }
    .pill-info { background:#dbeafe; color:#1e40af; }
    .progress { height:14px; background:#e2e8f0; border-radius:999px; overflow:hidden; }
    .progress-bar { height:100%; background:linear-gradient(90deg,#0f766e,#22c55e); transition:width .6s; }
    .progress-bar.warn { background:linear-gradient(90deg,#f59e0b,#fbbf24); }
    .progress-bar.bad { background:linear-gradient(90deg,#dc2626,#ef4444); }
    form input, form select, form button { font-family:inherit; padding:10px 12px; border:1px solid #cbd5e1; border-radius:10px; font-size:14px; }
    form button { background:#0f766e; color:#fff; border:none; font-weight:bold; cursor:pointer; }
    form button:hover { background:#0e6b62; }
    .chart-box { position:relative; height:300px; }
    @media (max-width: 640px) {
      .topbar h1 { font-size:14px; }
      .kpi-value { font-size:22px; }
    }
  </style>
</head>
<body>
  <div class="topbar">
    <h1>📊 ${escapeHtml(COMPANY_NAME)}</h1>
    <div><a href="/admin">← العودة للإدارة</a></div>
  </div>
  <div class="container">
    <div class="tabs">
      <a href="/admin/dashboard" class="${activeTab === 'dashboard' ? 'active' : ''}">📊 الرئيسية</a>
      <a href="/admin/sales-comparison" class="${activeTab === 'comparison' ? 'active' : ''}">⚖️ مقارنة المبيعات</a>
      <a href="/admin/sales-target" class="${activeTab === 'target' ? 'active' : ''}">🎯 أهداف المبيعات</a>
      <a href="/admin/monthly-comparison" class="${activeTab === 'monthly' ? 'active' : ''}">📈 شهر مقابل شهر</a>
      <a href="/admin/employee-rankings" class="${activeTab === 'rankings' ? 'active' : ''}">🏆 ترتيب الموظفين</a>
    </div>
    ${body}
  </div>
</body>
</html>`;
}

function getMonthlySalesTarget(year, month, storeKey) {
  const row = db
    .prepare("SELECT target_amount FROM monthly_sales_targets WHERE year=? AND month=? AND store_key=?")
    .get(year, month, storeKey);
  return row ? Number(row.target_amount) : 0;
}

function setMonthlySalesTargetDb(year, month, storeKey, amount) {
  const existing = db
    .prepare("SELECT id FROM monthly_sales_targets WHERE year=? AND month=? AND store_key=?")
    .get(year, month, storeKey);
  if (existing) {
    db.prepare("UPDATE monthly_sales_targets SET target_amount=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(amount, existing.id);
  } else {
    db.prepare("INSERT INTO monthly_sales_targets (year, month, store_key, target_amount) VALUES (?,?,?,?)")
      .run(year, month, storeKey, amount);
  }
}

async function getStoreSalesAggregate(storeKey, monthLabel) {
  const info = monthInfo(monthLabel);
  try {
    const startDate = new Date(`${info.firstDay}T00:00:00`);
    const endDate = new Date(`${info.lastDay}T23:59:59`);
    const orders = await fetchStoreOrders(storeKey, { startDate, endDate });
    const costsMap = getStoreProductCostsMap(storeKey);

    const startMs = startDate.getTime();
    const endMs = endDate.getTime();

    let totalSales = 0;
    let totalProfit = 0;
    let orderCount = 0;

    const dailyMap = new Map();
    const dailyProfitMap = new Map();

    for (const order of orders) {
      const t = tyOrderTime(order);
      if (t < startMs || t > endMs) continue;

      const total = tyOrderTotal(order);
      const profitCalc = calculateTrendyolProfitForOrder(order, costsMap);
      const profit = Number(profitCalc.profitTotal || 0);

      totalSales += total;
      totalProfit += profit;
      orderCount++;

      const d = new Date(t);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

      dailyMap.set(dayKey, (dailyMap.get(dayKey) || 0) + total);
      dailyProfitMap.set(dayKey, (dailyProfitMap.get(dayKey) || 0) + profit);
    }

    return {
      totalSales,
      totalProfit,
      orderCount,
      dailyMap,
      dailyProfitMap,
      error: null,
    };
  } catch (err) {
    return {
      totalSales: 0,
      totalProfit: 0,
      orderCount: 0,
      dailyMap: new Map(),
      dailyProfitMap: new Map(),
      error: err.message,
    };
  }
}

function getAttendanceStatsForMonth(monthLabel) {
  const info = monthInfo(monthLabel);
  const rows = db
    .prepare(`
      SELECT a.*, u.name, u.username
      FROM attendance a
      JOIN users u ON a.user_id = u.id
      WHERE a.date >= ? AND a.date <= ? AND u.role = 'employee'
    `)
    .all(info.firstDay, info.lastDay);
  let totalWorkMin = 0, totalOvertimeMin = 0, totalShortfallMin = 0;
  let attendedDays = 0;
  for (const r of rows) {
    if (!r.check_in) continue;
    attendedDays++;
    const c = calculateAttendance(r);
    totalWorkMin += c.workMinutes;
    totalOvertimeMin += c.overtimeMinutes;
    totalShortfallMin += c.shortfallMinutes;
  }
  return { totalWorkMin, totalOvertimeMin, totalShortfallMin, attendedDays, info };
}

// ---------- /admin/dashboard ----------
// جلب مبيعات اليوم فقط من متجر واحد - أسرع بكثير من جلب الشهر كاملاً
async function getStoreSalesForToday(storeKey) {
  try {
    const today = todayLocalYMD();
    const startDate = new Date(`${today}T00:00:00`);
    const endDate = new Date(`${today}T23:59:59`);
    const orders = await fetchStoreOrders(storeKey, { startDate, endDate });
    const startMs = startDate.getTime();
    const endMs = endDate.getTime();
    const costsMap = getStoreProductCostsMap(storeKey);
    let totalSales = 0;
    let totalProfit = 0;
    let totalCost = 0;
    let orderCount = 0;
    for (const order of orders) {
      const t = tyOrderTime(order);
      if (t < startMs || t > endMs) continue;
      const profitCalc = calculateTrendyolProfitForOrder(order, costsMap);
      totalSales += Number(profitCalc.saleTotal || tyOrderTotal(order) || 0);
      totalProfit += Number(profitCalc.profitTotal || 0);
      totalCost += Number(profitCalc.costTotal || 0);
      orderCount++;
    }
    return { totalSales, totalProfit, totalCost, orderCount, error: null };
  } catch (err) {
    return { totalSales: 0, totalProfit: 0, totalCost: 0, orderCount: 0, error: err.message };
  }
}

app.get("/admin/dashboard", requireAdmin, async (req, res) => {
  try {
    const today = todayLocalYMD();
    const month = currentMonth();
    const info = monthInfo(month);
    // الوضع الافتراضي: يومي (سريع). عند الطلب: شهري (أبطأ - يجلب الشهر كاملاً)
    const range = req.query.range === "month" ? "month" : "daily";
    const isDaily = range === "daily";

    const employees = db.prepare("SELECT id, name, username FROM users WHERE role='employee'").all();
    const totalEmployees = employees.length;

    const todayAtt = db
      .prepare(`SELECT a.*, u.name FROM attendance a JOIN users u ON a.user_id=u.id WHERE a.date=? AND u.role='employee'`)
      .all(today);
    const checkedIn = todayAtt.filter(r => r.check_in).length;
    const checkedOut = todayAtt.filter(r => r.check_out).length;
    const insideNow = todayAtt.filter(r => r.check_in && !r.check_out).length;
    const absentToday = totalEmployees - checkedIn;

    let lateToday = 0;
    let totalWorkMinToday = 0;
    for (const r of todayAtt) {
      if (!r.check_in) continue;
      const checkInDate = parseStoredDateTime(r.check_in, r.date);
      if (checkInDate) {
        const workStart = getWorkStart(r.date);
        if (checkInDate.getTime() > workStart.getTime() + 5 * 60000) lateToday++;
      }
      const c = calculateAttendance(r);
      totalWorkMinToday += c.workMinutes;
    }

    const monthStats = getAttendanceStatsForMonth(month);
    const pendingLeavesCount = db.prepare("SELECT COUNT(*) AS c FROM leave_requests WHERE status='pending'").get().c;
    const pendingAdvancesCount = db.prepare("SELECT COUNT(*) AS c FROM advances WHERE status='pending'").get().c;

    // المبيعات: يومي فقط (سريع) أو شهري كامل (أبطأ)
    const trTarget = getMonthlySalesTarget(info.year, info.month, "trendyol");
    const secTarget = getMonthlySalesTarget(info.year, info.month, "second");

    let trToday = 0, secToday = 0, trCountToday = 0, secCountToday = 0;
    let trProfitToday = 0, secProfitToday = 0;
    let trCostToday = 0, secCostToday = 0;
    let trMonthly = null, secMonthly = null;
    let trError = null, secError = null;
    let days = [], trSeries = [], secSeries = [];

    const fetchStartMs = Date.now();

    if (isDaily) {
      // وضع سريع - مبيعات اليوم فقط من المتجرين
      const [trDay, secDay] = await Promise.all([
        getStoreSalesForToday("trendyol"),
        getStoreSalesForToday("second"),
      ]);
      trToday = trDay.totalSales;
      trCountToday = trDay.orderCount;
      trProfitToday = trDay.totalProfit;
      trCostToday = trDay.totalCost;
      trError = trDay.error;
      secToday = secDay.totalSales;
      secCountToday = secDay.orderCount;
      secProfitToday = secDay.totalProfit;
      secCostToday = secDay.totalCost;
      secError = secDay.error;
    } else {
      // وضع كامل - شهر كامل (أبطأ)
      const [trAgg, secAgg] = await Promise.all([
        getStoreSalesAggregate("trendyol", month),
        getStoreSalesAggregate("second", month),
      ]);
      trMonthly = trAgg;
      secMonthly = secAgg;
      trToday = trAgg.dailyMap.get(today) || 0;
      secToday = secAgg.dailyMap.get(today) || 0;
      trProfitToday = trAgg.dailyProfitMap.get(today) || 0;
      secProfitToday = secAgg.dailyProfitMap.get(today) || 0;
      trError = trAgg.error;
      secError = secAgg.error;
      const pad = (n) => String(n).padStart(2, "0");
      for (let d = 1; d <= info.lastDate; d++) {
        const dKey = `${info.year}-${pad(info.month)}-${pad(d)}`;
        if (dKey > today) break;
        days.push(`${pad(d)}/${pad(info.month)}`);
        trSeries.push(Number((trAgg.dailyMap.get(dKey) || 0).toFixed(2)));
        secSeries.push(Number((secAgg.dailyMap.get(dKey) || 0).toFixed(2)));
      }
    }

    const fetchSeconds = ((Date.now() - fetchStartMs) / 1000).toFixed(1);

    const totalTodaySales = trToday + secToday;
    const totalTodayProfit = trProfitToday + secProfitToday;
    const totalTodayOrders = trCountToday + secCountToday;
    const totalTodayCost = trCostToday + secCostToday;
    const DASHBOARD_SUPPLIER_REBATE_RATE = 0.15;
    const totalTodaySupplierDiscount = totalTodayCost * DASHBOARD_SUPPLIER_REBATE_RATE;
    const totalTodayActualProfit = totalTodayProfit + totalTodaySupplierDiscount;

    const totalMonthlySales = (trMonthly ? trMonthly.totalSales : 0) + (secMonthly ? secMonthly.totalSales : 0);
    const totalMonthlyProfit = (trMonthly ? trMonthly.totalProfit : 0) + (secMonthly ? secMonthly.totalProfit : 0);
    const totalMonthlyOrders = (trMonthly ? trMonthly.orderCount : 0) + (secMonthly ? secMonthly.orderCount : 0);

    // Top 5 employees by work hours this month
    const empWorkMap = new Map();
    const monthRows = db
      .prepare(`
        SELECT a.*, u.name FROM attendance a
        JOIN users u ON a.user_id=u.id
        WHERE a.date >= ? AND a.date <= ? AND u.role='employee'
      `)
      .all(info.firstDay, info.lastDay);
    for (const r of monthRows) {
      if (!r.check_in) continue;
      const c = calculateAttendance(r);
      empWorkMap.set(r.name, (empWorkMap.get(r.name) || 0) + c.workMinutes);
    }
    const topEmployees = [...empWorkMap.entries()].sort((a,b) => b[1]-a[1]).slice(0, 5);

    const kpis = [
      { c: "#0f766e", label: "إجمالي الموظفين", value: totalEmployees, meta: "في النظام" },
      { c: "#15803d", label: "حضور اليوم", value: checkedIn, meta: `من ${totalEmployees} موظف` },
      { c: "#0ea5e9", label: "داخل الدوام الآن", value: insideNow, meta: "لم يسجلوا انصراف" },
      { c: "#dc2626", label: "غياب اليوم", value: absentToday, meta: "موظف لم يحضر" },
      { c: "#f59e0b", label: "متأخرون اليوم", value: lateToday, meta: "تجاوزوا 9:05 ص" },
      { c: "#7c3aed", label: "ساعات العمل اليوم", value: minutesToHoursText(totalWorkMinToday), meta: "مجموع كل الموظفين" },
      { c: "#06b6d4", label: `ساعات ${info.label}`, value: minutesToHoursText(monthStats.totalWorkMin), meta: `إضافي ${minutesToHoursText(monthStats.totalOvertimeMin)}` },
      { c: "#a16207", label: "طلبات معلّقة", value: pendingLeavesCount + pendingAdvancesCount, meta: `${pendingLeavesCount} إجازة + ${pendingAdvancesCount} سلفة` },
    ];

    const kpisHtml = kpis.map(k => `
      <div class="kpi" style="--c:${k.c}">
        <div class="kpi-label">${k.label}</div>
        <div class="kpi-value">${typeof k.value === 'number' ? k.value.toLocaleString('ar-EG') : k.value}</div>
        <div class="kpi-meta">${k.meta}</div>
      </div>
    `).join("");

    const rangeTabs = `
      <div style="display:flex;gap:8px;background:white;padding:6px;border-radius:12px;margin-bottom:14px;box-shadow:0 4px 12px rgba(15,23,42,.06);width:fit-content">
        <a href="/admin/dashboard?range=daily"
          style="padding:9px 22px;border-radius:9px;text-decoration:none;font-weight:bold;
                 background:${isDaily ? 'linear-gradient(135deg,#0f766e,#14b8a6)' : 'transparent'};
                 color:${isDaily ? 'white' : '#475569'}">
          📊 اليوم (سريع)
        </a>
        <a href="/admin/dashboard?range=month"
          style="padding:9px 22px;border-radius:9px;text-decoration:none;font-weight:bold;
                 background:${!isDaily ? 'linear-gradient(135deg,#06264a,#0f3a6e)' : 'transparent'};
                 color:${!isDaily ? 'white' : '#475569'}">
          📈 الشهر كاملاً (أبطأ)
        </a>
        <span style="padding:9px 14px;color:#94a3b8;font-size:12px;align-self:center">⏱️ ${fetchSeconds} ثانية</span>
      </div>
    `;

    const dailySalesHtml = `
      <div class="card" style="margin-bottom:14px;background:linear-gradient(135deg,#0f3a6e,#06264a);color:white">
        <h3 style="color:white;margin-bottom:12px">📊 إجمالي المتجرين — اليوم</h3>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:12px">
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي المبيعات</div>
            <div style="font-size:26px;font-weight:900">${formatMoney(totalTodaySales)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي الربح</div>
            <div style="font-size:26px;font-weight:900;color:#4ade80">${formatMoney(totalTodayProfit)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي الطلبات</div>
            <div style="font-size:26px;font-weight:900">${totalTodayOrders}</div>
            <div style="font-size:11px;opacity:.6">طلب</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;border-top:1px solid rgba(255,255,255,0.15);padding-top:12px">
          <div>
            <div style="font-size:11px;opacity:.75">خصم المورد المكتسب (15%)</div>
            <div style="font-size:22px;font-weight:900;color:#a3e635">${formatMoney(totalTodaySupplierDiscount)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">الربح الفعلي (ربح + خصم المورد)</div>
            <div style="font-size:22px;font-weight:900;color:${totalTodayActualProfit >= 0 ? '#34d399' : '#f87171'}">${formatMoney(totalTodayActualProfit)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">متوسط ربح الطلب</div>
            <div style="font-size:22px;font-weight:900;color:#fbbf24">${formatMoney(totalTodayOrders > 0 ? totalTodayProfit / totalTodayOrders : 0)}</div>
            <div style="font-size:11px;opacity:.6">ر.س / طلب</div>
          </div>
        </div>
      </div>
      <div class="grid grid-2">
        <div class="card">
          <h3>🛒 ترينديول — اليوم</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:8px">
            <div>
              <div style="color:#64748b;font-size:12px">مبيعات اليوم</div>
              <div style="font-size:22px;font-weight:900;color:#06264a">${formatMoney(trToday)}</div>
              <div style="font-size:12px;color:#94a3b8">ر.س</div>
            </div>
            <div>
              <div style="color:#64748b;font-size:12px">الربح</div>
              <div style="font-size:22px;font-weight:900;color:#15803d">${formatMoney(trProfitToday)}</div>
              <div style="font-size:12px;color:#94a3b8">ر.س</div>
            </div>
            <div>
              <div style="color:#64748b;font-size:12px">الطلبات</div>
              <div style="font-size:22px;font-weight:900;color:#0f766e">${trCountToday}</div>
              <div style="font-size:12px;color:#94a3b8">طلب</div>
            </div>
          </div>
          <div style="font-size:12px;color:#475569;margin-top:8px;background:#f1f5f9;padding:8px 10px;border-radius:8px">
            🎯 الهدف الشهري: <b>${formatMoney(trTarget)}</b> ر.س
          </div>
          ${trError ? `<div style="margin-top:10px;color:#dc2626;font-size:12px;background:#fee2e2;padding:8px 10px;border-radius:8px">⚠️ خطأ في الجلب: ${escapeHtml(trError)}</div>` : ''}
        </div>
        <div class="card">
          <h3>🏬 المتجر الثاني — اليوم</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:8px">
            <div>
              <div style="color:#64748b;font-size:12px">مبيعات اليوم</div>
              <div style="font-size:22px;font-weight:900;color:#06264a">${formatMoney(secToday)}</div>
              <div style="font-size:12px;color:#94a3b8">ر.س</div>
            </div>
            <div>
              <div style="color:#64748b;font-size:12px">الربح</div>
              <div style="font-size:22px;font-weight:900;color:#15803d">${formatMoney(secProfitToday)}</div>
              <div style="font-size:12px;color:#94a3b8">ر.س</div>
            </div>
            <div>
              <div style="color:#64748b;font-size:12px">الطلبات</div>
              <div style="font-size:22px;font-weight:900;color:#7c3aed">${secCountToday}</div>
              <div style="font-size:12px;color:#94a3b8">طلب</div>
            </div>
          </div>
          <div style="font-size:12px;color:#475569;margin-top:8px;background:#f1f5f9;padding:8px 10px;border-radius:8px">
            🎯 الهدف الشهري: <b>${formatMoney(secTarget)}</b> ر.س
          </div>
          ${secError ? `<div style="margin-top:10px;color:#dc2626;font-size:12px;background:#fee2e2;padding:8px 10px;border-radius:8px">⚠️ خطأ في الجلب: ${escapeHtml(secError)}</div>` : ''}
        </div>
      </div>
    `;

    const trProgress = (trMonthly && trTarget > 0) ? Math.min(100, (trMonthly.totalSales / trTarget) * 100) : 0;
    const secProgress = (secMonthly && secTarget > 0) ? Math.min(100, (secMonthly.totalSales / secTarget) * 100) : 0;

    const totalMonthlyCost = (trMonthly ? trMonthly.totalCost || 0 : 0) + (secMonthly ? secMonthly.totalCost || 0 : 0);
    const totalMonthlySupplierDiscount = totalMonthlyCost * 0.15;
    const totalMonthlyActualProfit = totalMonthlyProfit + totalMonthlySupplierDiscount;

    const monthlySalesHtml = (!isDaily && trMonthly && secMonthly) ? `
      <div class="card" style="margin-bottom:14px;background:linear-gradient(135deg,#0f3a6e,#06264a);color:white">
        <h3 style="color:white;margin-bottom:12px">📊 إجمالي المتجرين — الشهر</h3>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:12px">
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي المبيعات</div>
            <div style="font-size:26px;font-weight:900">${formatMoney(totalMonthlySales)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي الربح</div>
            <div style="font-size:26px;font-weight:900;color:#4ade80">${formatMoney(totalMonthlyProfit)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">إجمالي الطلبات</div>
            <div style="font-size:26px;font-weight:900">${totalMonthlyOrders}</div>
            <div style="font-size:11px;opacity:.6">طلب</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;border-top:1px solid rgba(255,255,255,0.15);padding-top:12px">
          <div>
            <div style="font-size:11px;opacity:.75">خصم المورد المكتسب (15%)</div>
            <div style="font-size:22px;font-weight:900;color:#a3e635">${formatMoney(totalMonthlySupplierDiscount)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">الربح الفعلي (ربح + خصم المورد)</div>
            <div style="font-size:22px;font-weight:900;color:${totalMonthlyActualProfit >= 0 ? '#34d399' : '#f87171'}">${formatMoney(totalMonthlyActualProfit)}</div>
            <div style="font-size:11px;opacity:.6">ر.س</div>
          </div>
          <div>
            <div style="font-size:11px;opacity:.75">متوسط ربح الطلب</div>
            <div style="font-size:22px;font-weight:900;color:#fbbf24">${formatMoney(totalMonthlyOrders > 0 ? totalMonthlyProfit / totalMonthlyOrders : 0)}</div>
            <div style="font-size:11px;opacity:.6">ر.س / طلب</div>
          </div>
        </div>
      </div>
      <div class="grid grid-2">
        <div class="card">
          <h3>🛒 ترينديول — الشهر</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:12px">
            <div><div style="color:#64748b;font-size:12px">مبيعات الشهر</div><div style="font-size:20px;font-weight:900;color:#06264a">${formatMoney(trMonthly.totalSales)}</div></div>
            <div><div style="color:#64748b;font-size:12px">ربح الشهر</div><div style="font-size:20px;font-weight:900;color:#15803d">${formatMoney(trMonthly.totalProfit)}</div></div>
            <div><div style="color:#64748b;font-size:12px">طلبات الشهر</div><div style="font-size:20px;font-weight:900;color:#0f766e">${trMonthly.orderCount}</div></div>
          </div>
          <div style="font-size:12px;color:#64748b;margin-bottom:8px">اليوم: ${formatMoney(trToday)} مبيعات | ${formatMoney(trProfitToday)} ربح</div>
          <div style="display:flex;justify-content:space-between;font-size:13px;color:#475569;margin-bottom:6px">
            <span>التقدم نحو الهدف</span>
            <span><b>${trProgress.toFixed(1)}%</b> من ${formatMoney(trTarget)}</span>
          </div>
          <div class="progress"><div class="progress-bar ${trProgress < 40 ? 'bad' : trProgress < 75 ? 'warn' : ''}" style="width:${trProgress}%"></div></div>
          ${trError ? `<div style="margin-top:10px;color:#dc2626;font-size:12px">⚠️ ${escapeHtml(trError)}</div>` : ''}
        </div>
        <div class="card">
          <h3>🏬 المتجر الثاني — الشهر</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:12px">
            <div><div style="color:#64748b;font-size:12px">مبيعات الشهر</div><div style="font-size:20px;font-weight:900;color:#06264a">${formatMoney(secMonthly.totalSales)}</div></div>
            <div><div style="color:#64748b;font-size:12px">ربح الشهر</div><div style="font-size:20px;font-weight:900;color:#15803d">${formatMoney(secMonthly.totalProfit)}</div></div>
            <div><div style="color:#64748b;font-size:12px">طلبات الشهر</div><div style="font-size:20px;font-weight:900;color:#7c3aed">${secMonthly.orderCount}</div></div>
          </div>
          <div style="font-size:12px;color:#64748b;margin-bottom:8px">اليوم: ${formatMoney(secToday)} مبيعات | ${formatMoney(secProfitToday)} ربح</div>
          <div style="display:flex;justify-content:space-between;font-size:13px;color:#475569;margin-bottom:6px">
            <span>التقدم نحو الهدف</span>
            <span><b>${secProgress.toFixed(1)}%</b> من ${formatMoney(secTarget)}</span>
          </div>
          <div class="progress"><div class="progress-bar ${secProgress < 40 ? 'bad' : secProgress < 75 ? 'warn' : ''}" style="width:${secProgress}%"></div></div>
          ${secError ? `<div style="margin-top:10px;color:#dc2626;font-size:12px">⚠️ ${escapeHtml(secError)}</div>` : ''}
        </div>
      </div>
    ` : '';

    const salesKpisHtml = isDaily ? dailySalesHtml : monthlySalesHtml;

    const topEmpHtml = topEmployees.length === 0
      ? `<div style="color:#94a3b8;text-align:center;padding:20px">لا توجد بيانات</div>`
      : topEmployees.map(([name, mins], i) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid #f1f5f9">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="background:${['#fbbf24','#94a3b8','#d97706','#06264a','#06264a'][i]};color:#fff;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:13px">${i+1}</span>
              <span style="font-weight:bold;color:#06264a">${escapeHtml(name)}</span>
            </div>
            <span class="pill pill-good">${minutesToHoursText(mins)}</span>
          </div>
        `).join("");

    const monthlyChartsHtml = !isDaily ? `
      <div class="grid grid-2">
        <div class="card">
          <h3>📈 المبيعات اليومية - ${info.label}</h3>
          <div class="chart-box"><canvas id="salesChart"></canvas></div>
        </div>
        <div class="card">
          <h3>💰 مقارنة الإيرادات هذا الشهر</h3>
          <div class="chart-box"><canvas id="revenueChart"></canvas></div>
        </div>
      </div>
    ` : '';

    const monthlyChartScript = !isDaily ? `
      new Chart(document.getElementById('salesChart'), {
        type: 'line',
        data: {
          labels: ${JSON.stringify(days)},
          datasets: [
            { label: 'ترينديول', data: ${JSON.stringify(trSeries)}, borderColor: '#0f766e', backgroundColor: 'rgba(15,118,110,.1)', tension:.35, fill:true, pointRadius:3 },
            { label: 'المتجر الثاني', data: ${JSON.stringify(secSeries)}, borderColor: '#7c3aed', backgroundColor: 'rgba(124,58,237,.1)', tension:.35, fill:true, pointRadius:3 }
          ]
        },
        options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } }, scales:{ y:{ beginAtZero:true } } }
      });
      new Chart(document.getElementById('revenueChart'), {
        type: 'bar',
        data: {
          labels: ['ترينديول', 'المتجر الثاني'],
          datasets: [
            { label: 'المبيعات الفعلية', data: [${(trMonthly ? trMonthly.totalSales : 0).toFixed(2)}, ${(secMonthly ? secMonthly.totalSales : 0).toFixed(2)}], backgroundColor:'#0f766e' },
            { label: 'الهدف الشهري', data: [${trTarget}, ${secTarget}], backgroundColor:'#fbbf24' }
          ]
        },
        options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } }, scales:{ y:{ beginAtZero:true } } }
      });
    ` : '';

    const body = `
      ${rangeTabs}
      <div class="grid grid-4">${kpisHtml}</div>
      <div style="height:14px"></div>
      ${salesKpisHtml}
      <div class="grid grid-2">
        <div class="card">
          <h3>⏰ توزيع حضور اليوم</h3>
          <div class="chart-box"><canvas id="attChart"></canvas></div>
        </div>
        <div class="card">
          <h3>👥 أعلى 5 موظفين بساعات العمل</h3>
          ${topEmpHtml}
        </div>
      </div>
      ${monthlyChartsHtml}
      <script>
        Chart.defaults.font.family = "'Tajawal', sans-serif";
        Chart.defaults.color = '#475569';
        new Chart(document.getElementById('attChart'), {
          type: 'doughnut',
          data: {
            labels: ['داخل الدوام', 'انصرفوا', 'متأخرون', 'غياب'],
            datasets: [{ data: [${insideNow}, ${checkedOut}, ${lateToday}, ${absentToday}], backgroundColor:['#0ea5e9','#15803d','#f59e0b','#dc2626'] }]
          },
          options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } } }
        });
        ${monthlyChartScript}
      </script>
    `;

    res.send(phase1Layout({ title: "لوحة التحكم الرئيسية", body, activeTab: "dashboard" }));
  } catch (err) {
    console.error("[DASHBOARD ERROR]", err);
    res.status(500).send("خطأ في تحميل لوحة التحكم: " + err.message);
  }
});

// ---------- /admin/sales-comparison ----------
app.get("/admin/sales-comparison", requireAdmin, async (req, res) => {
  try {
    const month = req.query.month || currentMonth();
    const info = monthInfo(month);
    const [trAgg, secAgg] = await Promise.all([
      getStoreSalesAggregate("trendyol", month),
      getStoreSalesAggregate("second", month),
    ]);

    const trTarget = getMonthlySalesTarget(info.year, info.month, "trendyol");
    const secTarget = getMonthlySalesTarget(info.year, info.month, "second");

    const days = [];
    const trSeries = [];
    const secSeries = [];
    const pad = (n) => String(n).padStart(2, "0");
    const today = todayLocalYMD();
    for (let d = 1; d <= info.lastDate; d++) {
      const dKey = `${info.year}-${pad(info.month)}-${pad(d)}`;
      if (dKey > today) break;
      days.push(`${pad(d)}/${pad(info.month)}`);
      trSeries.push(Number((trAgg.dailyMap.get(dKey) || 0).toFixed(2)));
      secSeries.push(Number((secAgg.dailyMap.get(dKey) || 0).toFixed(2)));
    }

    const trAvg = trAgg.orderCount > 0 ? trAgg.totalSales / trAgg.orderCount : 0;
    const secAvg = secAgg.orderCount > 0 ? secAgg.totalSales / secAgg.orderCount : 0;
    const totalSales = trAgg.totalSales + secAgg.totalSales;
    const trShare = totalSales > 0 ? (trAgg.totalSales / totalSales * 100) : 0;
    const secShare = totalSales > 0 ? (secAgg.totalSales / totalSales * 100) : 0;

    const body = `
      <form method="GET" action="/admin/sales-comparison" style="margin-bottom:16px;display:flex;gap:10px;align-items:center;background:#fff;padding:14px;border-radius:12px">
        <label style="font-weight:bold">الشهر:</label>
        <input type="month" name="month" value="${escapeHtml(month)}" />
        <button type="submit">عرض</button>
      </form>

      <div class="grid grid-4">
        <div class="kpi" style="--c:#0f766e"><div class="kpi-label">إجمالي مبيعات ترينديول</div><div class="kpi-value">${formatMoney(trAgg.totalSales)}</div><div class="kpi-meta">${trAgg.orderCount} طلب</div></div>
        <div class="kpi" style="--c:#7c3aed"><div class="kpi-label">إجمالي مبيعات المتجر الثاني</div><div class="kpi-value">${formatMoney(secAgg.totalSales)}</div><div class="kpi-meta">${secAgg.orderCount} طلب</div></div>
        <div class="kpi" style="--c:#15803d"><div class="kpi-label">المجموع الكلي</div><div class="kpi-value">${formatMoney(totalSales)}</div><div class="kpi-meta">من المتجرين</div></div>
        <div class="kpi" style="--c:#a16207"><div class="kpi-label">حصة كل متجر</div><div class="kpi-value" style="font-size:18px">ت ${trShare.toFixed(1)}% / م ${secShare.toFixed(1)}%</div><div class="kpi-meta">من إجمالي المبيعات</div></div>
      </div>

      <div style="height:14px"></div>

      <div class="grid grid-2">
        <div class="card">
          <h3>📊 المبيعات اليومية - مقارنة</h3>
          <div class="chart-box"><canvas id="cmpLineChart"></canvas></div>
        </div>
        <div class="card">
          <h3>🥧 توزيع المبيعات</h3>
          <div class="chart-box"><canvas id="cmpPieChart"></canvas></div>
        </div>
      </div>

      <div class="card">
        <h3>📋 ملخص تفصيلي</h3>
        <table>
          <tr><th>المؤشر</th><th>ترينديول</th><th>المتجر الثاني</th><th>الفرق</th></tr>
          <tr><td>عدد الطلبات</td><td>${trAgg.orderCount}</td><td>${secAgg.orderCount}</td><td>${Math.abs(trAgg.orderCount - secAgg.orderCount)}</td></tr>
          <tr><td>إجمالي المبيعات</td><td>${formatMoney(trAgg.totalSales)}</td><td>${formatMoney(secAgg.totalSales)}</td><td>${formatMoney(Math.abs(trAgg.totalSales - secAgg.totalSales))}</td></tr>
          <tr><td>متوسط الطلب</td><td>${formatMoney(trAvg)}</td><td>${formatMoney(secAvg)}</td><td>${formatMoney(Math.abs(trAvg - secAvg))}</td></tr>
          <tr><td>الهدف الشهري</td><td>${formatMoney(trTarget)}</td><td>${formatMoney(secTarget)}</td><td>${formatMoney(Math.abs(trTarget - secTarget))}</td></tr>
          <tr><td>نسبة تحقيق الهدف</td>
            <td><span class="pill ${trTarget > 0 && trAgg.totalSales >= trTarget ? 'pill-good' : 'pill-warn'}">${trTarget > 0 ? ((trAgg.totalSales/trTarget*100).toFixed(1)+'%') : '—'}</span></td>
            <td><span class="pill ${secTarget > 0 && secAgg.totalSales >= secTarget ? 'pill-good' : 'pill-warn'}">${secTarget > 0 ? ((secAgg.totalSales/secTarget*100).toFixed(1)+'%') : '—'}</span></td>
            <td>—</td>
          </tr>
        </table>
      </div>

      <script>
        Chart.defaults.font.family = "'Tajawal', sans-serif";
        new Chart(document.getElementById('cmpLineChart'), {
          type:'line',
          data:{ labels:${JSON.stringify(days)}, datasets:[
            { label:'ترينديول', data:${JSON.stringify(trSeries)}, borderColor:'#0f766e', backgroundColor:'rgba(15,118,110,.15)', fill:true, tension:.35 },
            { label:'المتجر الثاني', data:${JSON.stringify(secSeries)}, borderColor:'#7c3aed', backgroundColor:'rgba(124,58,237,.15)', fill:true, tension:.35 }
          ]},
          options:{ responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } }, scales:{ y:{ beginAtZero:true } } }
        });
        new Chart(document.getElementById('cmpPieChart'), {
          type:'pie',
          data:{ labels:['ترينديول','المتجر الثاني'], datasets:[{ data:[${trAgg.totalSales.toFixed(2)}, ${secAgg.totalSales.toFixed(2)}], backgroundColor:['#0f766e','#7c3aed'] }] },
          options:{ responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } } }
        });
      </script>
    `;

    res.send(phase1Layout({ title: "مقارنة المبيعات", body, activeTab: "comparison" }));
  } catch (err) {
    console.error("[SALES COMPARISON ERROR]", err);
    res.status(500).send("خطأ: " + err.message);
  }
});

// ---------- /admin/sales-target ----------
app.get("/admin/sales-target", requireAdmin, async (req, res) => {
  const month = req.query.month || currentMonth();
  const info = monthInfo(month);
  const trTarget = getMonthlySalesTarget(info.year, info.month, "trendyol");
  const secTarget = getMonthlySalesTarget(info.year, info.month, "second");

  let trSales = 0, secSales = 0, errMsg = "";
  try {
    const [trAgg, secAgg] = await Promise.all([
      getStoreSalesAggregate("trendyol", month),
      getStoreSalesAggregate("second", month),
    ]);
    trSales = trAgg.totalSales;
    secSales = secAgg.totalSales;
  } catch (err) { errMsg = err.message; }

  const saved = req.query.saved === "1";
  const trProgress = trTarget > 0 ? (trSales / trTarget * 100) : 0;
  const secProgress = secTarget > 0 ? (secSales / secTarget * 100) : 0;
  const trDailyNeeded = trTarget > trSales ? (trTarget - trSales) / Math.max(1, info.lastDate - new Date().getDate() + 1) : 0;
  const secDailyNeeded = secTarget > secSales ? (secTarget - secSales) / Math.max(1, info.lastDate - new Date().getDate() + 1) : 0;

  const body = `
    ${saved ? `<div style="background:#dcfce7;color:#15803d;padding:12px;border-radius:10px;margin-bottom:14px;font-weight:bold">✅ تم حفظ الهدف بنجاح</div>` : ''}
    ${errMsg ? `<div style="background:#fee2e2;color:#b91c1c;padding:12px;border-radius:10px;margin-bottom:14px">⚠️ ${escapeHtml(errMsg)}</div>` : ''}

    <form method="GET" action="/admin/sales-target" style="margin-bottom:16px;display:flex;gap:10px;align-items:center;background:#fff;padding:14px;border-radius:12px">
      <label style="font-weight:bold">الشهر:</label>
      <input type="month" name="month" value="${escapeHtml(month)}" />
      <button type="submit">عرض</button>
    </form>

    <div class="grid grid-2">
      <div class="card">
        <h3>🛒 ترينديول</h3>
        <form method="POST" action="/admin/sales-target" style="display:flex;gap:8px;margin-bottom:14px">
          <input type="hidden" name="store" value="trendyol" />
          <input type="hidden" name="month" value="${escapeHtml(month)}" />
          <input type="number" name="amount" min="0" step="0.01" value="${trTarget}" placeholder="الهدف بالريال" style="flex:1" required />
          <button type="submit">💾 حفظ الهدف</button>
        </form>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px;font-size:14px;color:#475569">
          <span>المتحقق: <b style="color:#0f766e">${formatMoney(trSales)}</b></span>
          <span>الهدف: <b>${formatMoney(trTarget)}</b></span>
        </div>
        <div class="progress"><div class="progress-bar ${trProgress < 40 ? 'bad' : trProgress < 75 ? 'warn' : ''}" style="width:${Math.min(100, trProgress)}%"></div></div>
        <div style="margin-top:8px;text-align:center;font-size:13px;color:#64748b">
          <b style="color:${trProgress >= 100 ? '#15803d' : '#06264a'};font-size:16px">${trProgress.toFixed(1)}%</b> من الهدف
          ${trDailyNeeded > 0 ? `<br>تحتاج ${formatMoney(trDailyNeeded)} يومياً للوصول للهدف` : ''}
          ${trProgress >= 100 ? `<br><span class="pill pill-good">🎉 تم تحقيق الهدف!</span>` : ''}
        </div>
      </div>

      <div class="card">
        <h3>🏬 المتجر الثاني</h3>
        <form method="POST" action="/admin/sales-target" style="display:flex;gap:8px;margin-bottom:14px">
          <input type="hidden" name="store" value="second" />
          <input type="hidden" name="month" value="${escapeHtml(month)}" />
          <input type="number" name="amount" min="0" step="0.01" value="${secTarget}" placeholder="الهدف بالريال" style="flex:1" required />
          <button type="submit">💾 حفظ الهدف</button>
        </form>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px;font-size:14px;color:#475569">
          <span>المتحقق: <b style="color:#7c3aed">${formatMoney(secSales)}</b></span>
          <span>الهدف: <b>${formatMoney(secTarget)}</b></span>
        </div>
        <div class="progress"><div class="progress-bar ${secProgress < 40 ? 'bad' : secProgress < 75 ? 'warn' : ''}" style="width:${Math.min(100, secProgress)}%"></div></div>
        <div style="margin-top:8px;text-align:center;font-size:13px;color:#64748b">
          <b style="color:${secProgress >= 100 ? '#15803d' : '#06264a'};font-size:16px">${secProgress.toFixed(1)}%</b> من الهدف
          ${secDailyNeeded > 0 ? `<br>تحتاج ${formatMoney(secDailyNeeded)} يومياً للوصول للهدف` : ''}
          ${secProgress >= 100 ? `<br><span class="pill pill-good">🎉 تم تحقيق الهدف!</span>` : ''}
        </div>
      </div>
    </div>

    <div class="card">
      <h3>📜 سجل الأهداف السابقة</h3>
      <table>
        <tr><th>الشهر</th><th>المتجر</th><th>الهدف</th><th>تاريخ التحديث</th></tr>
        ${db.prepare("SELECT * FROM monthly_sales_targets ORDER BY year DESC, month DESC, store_key").all().map(t => `
          <tr>
            <td>${t.year}-${String(t.month).padStart(2,'0')}</td>
            <td>${t.store_key === 'trendyol' ? '🛒 ترينديول' : '🏬 المتجر الثاني'}</td>
            <td><b>${formatMoney(t.target_amount)}</b></td>
            <td style="color:#64748b">${escapeHtml(t.updated_at || t.created_at || '')}</td>
          </tr>
        `).join("") || `<tr><td colspan="4" style="text-align:center;color:#94a3b8;padding:20px">لم يتم تحديد أي هدف بعد</td></tr>`}
      </table>
    </div>
  `;

  res.send(phase1Layout({ title: "أهداف المبيعات", body, activeTab: "target" }));
});

app.post("/admin/sales-target", requireAdmin, (req, res) => {
  const store = String(req.body.store || "").trim();
  const month = String(req.body.month || currentMonth()).trim();
  const amount = parseFloat(req.body.amount);
  if (!["trendyol", "second"].includes(store) || !DATE_RE.test(month + "-01") || isNaN(amount) || amount < 0) {
    return res.status(400).send("بيانات غير صحيحة");
  }
  const info = monthInfo(month);
  setMonthlySalesTargetDb(info.year, info.month, store, amount);
  res.redirect(`/admin/sales-target?month=${month}&saved=1`);
});

// ---------- /admin/monthly-comparison ----------
app.get("/admin/monthly-comparison", requireAdmin, async (req, res) => {
  const monthA = req.query.month_a || currentMonth();
  const infoA = monthInfo(monthA);
  const prevDate = new Date(infoA.year, infoA.month - 2, 1);
  const defaultB = `${prevDate.getFullYear()}-${String(prevDate.getMonth()+1).padStart(2,'0')}`;
  const monthB = req.query.month_b || defaultB;
  const infoB = monthInfo(monthB);

  const statsA = getAttendanceStatsForMonth(monthA);
  const statsB = getAttendanceStatsForMonth(monthB);

  let trA={totalSales:0,orderCount:0}, trB={totalSales:0,orderCount:0};
  let secA={totalSales:0,orderCount:0}, secB={totalSales:0,orderCount:0};
  let errMsg = "";
  try {
    [trA, trB, secA, secB] = await Promise.all([
      getStoreSalesAggregate("trendyol", monthA),
      getStoreSalesAggregate("trendyol", monthB),
      getStoreSalesAggregate("second", monthA),
      getStoreSalesAggregate("second", monthB),
    ]);
  } catch (err) { errMsg = err.message; }

  const diffPct = (a, b) => b === 0 ? (a > 0 ? 100 : 0) : ((a - b) / b * 100);
  const fmtDiff = (a, b) => {
    const d = diffPct(a, b);
    if (d === 0) return `<span class="pill pill-info">0%</span>`;
    const cls = d > 0 ? 'pill-good' : 'pill-bad';
    const arrow = d > 0 ? '▲' : '▼';
    return `<span class="pill ${cls}">${arrow} ${Math.abs(d).toFixed(1)}%</span>`;
  };

  const body = `
    ${errMsg ? `<div style="background:#fee2e2;color:#b91c1c;padding:12px;border-radius:10px;margin-bottom:14px">⚠️ ${escapeHtml(errMsg)}</div>` : ''}

    <form method="GET" action="/admin/monthly-comparison" style="margin-bottom:16px;display:flex;gap:10px;align-items:center;background:#fff;padding:14px;border-radius:12px;flex-wrap:wrap">
      <label style="font-weight:bold">الشهر A (الحالي):</label>
      <input type="month" name="month_a" value="${escapeHtml(monthA)}" />
      <label style="font-weight:bold">الشهر B (المقارنة):</label>
      <input type="month" name="month_b" value="${escapeHtml(monthB)}" />
      <button type="submit">⚖️ مقارنة</button>
    </form>

    <div class="card">
      <h3>📋 مقارنة شاملة: ${escapeHtml(monthA)} مقابل ${escapeHtml(monthB)}</h3>
      <table>
        <tr><th>المؤشر</th><th>${escapeHtml(monthA)}</th><th>${escapeHtml(monthB)}</th><th>التغير</th></tr>
        <tr><td>أيام حضور موظفين</td><td>${statsA.attendedDays}</td><td>${statsB.attendedDays}</td><td>${fmtDiff(statsA.attendedDays, statsB.attendedDays)}</td></tr>
        <tr><td>إجمالي ساعات العمل</td><td>${minutesToHoursText(statsA.totalWorkMin)}</td><td>${minutesToHoursText(statsB.totalWorkMin)}</td><td>${fmtDiff(statsA.totalWorkMin, statsB.totalWorkMin)}</td></tr>
        <tr><td>ساعات إضافية</td><td>${minutesToHoursText(statsA.totalOvertimeMin)}</td><td>${minutesToHoursText(statsB.totalOvertimeMin)}</td><td>${fmtDiff(statsA.totalOvertimeMin, statsB.totalOvertimeMin)}</td></tr>
        <tr><td>دقائق نقص</td><td>${statsA.totalShortfallMin}</td><td>${statsB.totalShortfallMin}</td><td>${fmtDiff(statsA.totalShortfallMin, statsB.totalShortfallMin)}</td></tr>
        <tr style="background:#f0fdfa"><td><b>مبيعات ترينديول</b></td><td><b>${formatMoney(trA.totalSales)}</b></td><td><b>${formatMoney(trB.totalSales)}</b></td><td>${fmtDiff(trA.totalSales, trB.totalSales)}</td></tr>
        <tr><td>عدد طلبات ترينديول</td><td>${trA.orderCount}</td><td>${trB.orderCount}</td><td>${fmtDiff(trA.orderCount, trB.orderCount)}</td></tr>
        <tr style="background:#faf5ff"><td><b>مبيعات المتجر الثاني</b></td><td><b>${formatMoney(secA.totalSales)}</b></td><td><b>${formatMoney(secB.totalSales)}</b></td><td>${fmtDiff(secA.totalSales, secB.totalSales)}</td></tr>
        <tr><td>عدد طلبات المتجر الثاني</td><td>${secA.orderCount}</td><td>${secB.orderCount}</td><td>${fmtDiff(secA.orderCount, secB.orderCount)}</td></tr>
        <tr style="background:#fef3c7"><td><b>إجمالي المبيعات</b></td><td><b>${formatMoney(trA.totalSales + secA.totalSales)}</b></td><td><b>${formatMoney(trB.totalSales + secB.totalSales)}</b></td><td>${fmtDiff(trA.totalSales + secA.totalSales, trB.totalSales + secB.totalSales)}</td></tr>
      </table>
    </div>

    <div class="grid grid-2">
      <div class="card">
        <h3>📊 مقارنة المبيعات</h3>
        <div class="chart-box"><canvas id="mcSalesChart"></canvas></div>
      </div>
      <div class="card">
        <h3>⏱️ مقارنة ساعات العمل</h3>
        <div class="chart-box"><canvas id="mcHoursChart"></canvas></div>
      </div>
    </div>

    <script>
      Chart.defaults.font.family = "'Tajawal', sans-serif";
      new Chart(document.getElementById('mcSalesChart'), {
        type:'bar',
        data:{ labels:['ترينديول','المتجر الثاني','الإجمالي'], datasets:[
          { label:'${escapeHtml(monthA)}', data:[${trA.totalSales.toFixed(2)},${secA.totalSales.toFixed(2)},${(trA.totalSales+secA.totalSales).toFixed(2)}], backgroundColor:'#0f766e' },
          { label:'${escapeHtml(monthB)}', data:[${trB.totalSales.toFixed(2)},${secB.totalSales.toFixed(2)},${(trB.totalSales+secB.totalSales).toFixed(2)}], backgroundColor:'#94a3b8' }
        ]},
        options:{ responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } }, scales:{ y:{ beginAtZero:true } } }
      });
      new Chart(document.getElementById('mcHoursChart'), {
        type:'bar',
        data:{ labels:['ساعات العمل (ساعة)','إضافي (ساعة)','نقص (دقيقة)'], datasets:[
          { label:'${escapeHtml(monthA)}', data:[${(statsA.totalWorkMin/60).toFixed(1)},${(statsA.totalOvertimeMin/60).toFixed(1)},${statsA.totalShortfallMin}], backgroundColor:'#0f766e' },
          { label:'${escapeHtml(monthB)}', data:[${(statsB.totalWorkMin/60).toFixed(1)},${(statsB.totalOvertimeMin/60).toFixed(1)},${statsB.totalShortfallMin}], backgroundColor:'#94a3b8' }
        ]},
        options:{ responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom' } }, scales:{ y:{ beginAtZero:true } } }
      });
    </script>
  `;

  res.send(phase1Layout({ title: "تقرير شهري مقارن", body, activeTab: "monthly" }));
});

// ---------- /admin/employee-rankings ----------
app.get("/admin/employee-rankings", requireAdmin, (req, res) => {
  const month = req.query.month || currentMonth();
  const info = monthInfo(month);
  const employees = db.prepare("SELECT id, name, username FROM users WHERE role='employee'").all();

  const stats = employees.map(emp => {
    const rows = db
      .prepare("SELECT * FROM attendance WHERE user_id=? AND date>=? AND date<=?")
      .all(emp.id, info.firstDay, info.lastDay);
    let workMin = 0, overtimeMin = 0, shortfallMin = 0;
    let attended = 0, lateCount = 0, totalLateMin = 0;
    for (const r of rows) {
      if (!r.check_in) continue;
      attended++;
      const c = calculateAttendance(r);
      workMin += c.workMinutes;
      overtimeMin += c.overtimeMinutes;
      shortfallMin += c.shortfallMinutes;
      const checkInDate = parseStoredDateTime(r.check_in, r.date);
      if (checkInDate) {
        const workStart = getWorkStart(r.date);
        const lateMin = Math.max(0, Math.round((checkInDate - workStart) / 60000));
        if (lateMin > 5) {
          lateCount++;
          totalLateMin += lateMin;
        }
      }
    }
    const possibleDays = info.workingDaysElapsed;
    const absences = Math.max(0, possibleDays - attended);
    let score = (attended * 10) + (overtimeMin / 30) - (shortfallMin / 60) - (lateCount * 5) - (absences * 15);
    return { ...emp, workMin, overtimeMin, shortfallMin, attended, lateCount, totalLateMin, absences, score };
  });

  const byCommitment = [...stats].sort((a,b) => b.score - a.score);
  const byLateness = [...stats].filter(s => s.lateCount > 0).sort((a,b) => b.totalLateMin - a.totalLateMin);
  const byAbsence = [...stats].filter(s => s.absences > 0).sort((a,b) => b.absences - a.absences);
  const byOvertime = [...stats].filter(s => s.overtimeMin > 0).sort((a,b) => b.overtimeMin - a.overtimeMin);

  const renderList = (list, valFn, color, emptyMsg) => list.length === 0
    ? `<div style="color:#94a3b8;text-align:center;padding:20px">${emptyMsg}</div>`
    : list.slice(0, 10).map((s, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `<span style="color:#94a3b8;font-weight:bold">#${i+1}</span>`;
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid #f1f5f9">
            <div style="display:flex;align-items:center;gap:12px">
              <span style="font-size:18px;width:30px;text-align:center">${medal}</span>
              <div>
                <div style="font-weight:bold;color:#06264a">${escapeHtml(s.name)}</div>
                <div style="font-size:12px;color:#94a3b8">@${escapeHtml(s.username)}</div>
              </div>
            </div>
            <span class="pill" style="background:${color}20;color:${color}">${valFn(s)}</span>
          </div>
        `;
      }).join("");

  const body = `
    <form method="GET" action="/admin/employee-rankings" style="margin-bottom:16px;display:flex;gap:10px;align-items:center;background:#fff;padding:14px;border-radius:12px">
      <label style="font-weight:bold">الشهر:</label>
      <input type="month" name="month" value="${escapeHtml(month)}" />
      <button type="submit">عرض الترتيب</button>
    </form>

    <div class="grid grid-2">
      <div class="card">
        <h3>🏆 الأكثر التزاماً (نقاط مركبة)</h3>
        ${renderList(byCommitment, s => `${s.score.toFixed(0)} نقطة`, '#15803d', 'لا توجد بيانات')}
      </div>
      <div class="card">
        <h3>⏰ الأكثر تأخيراً</h3>
        ${renderList(byLateness, s => `${s.lateCount} مرة (${minutesToHoursText(s.totalLateMin)})`, '#dc2626', 'لا يوجد تأخير 🎉')}
      </div>
      <div class="card">
        <h3>📵 الأكثر غياباً</h3>
        ${renderList(byAbsence, s => `${s.absences} يوم`, '#a16207', 'لا يوجد غياب 🎉')}
      </div>
      <div class="card">
        <h3>💪 الأكثر ساعات إضافية</h3>
        ${renderList(byOvertime, s => minutesToHoursText(s.overtimeMin), '#0f766e', 'لا توجد ساعات إضافية')}
      </div>
    </div>

    <div class="card">
      <h3>📊 جدول ملخّص لكل الموظفين</h3>
      <table>
        <tr><th>الموظف</th><th>أيام حضور</th><th>غياب</th><th>تأخير</th><th>ساعات عمل</th><th>إضافي</th><th>نقص</th><th>النقاط</th></tr>
        ${stats.sort((a,b) => b.score - a.score).map(s => `
          <tr>
            <td><b>${escapeHtml(s.name)}</b></td>
            <td>${s.attended}</td>
            <td>${s.absences > 0 ? `<span class="pill pill-bad">${s.absences}</span>` : '0'}</td>
            <td>${s.lateCount > 0 ? `<span class="pill pill-warn">${s.lateCount}</span>` : '0'}</td>
            <td>${minutesToHoursText(s.workMin)}</td>
            <td style="color:#0f766e">${minutesToHoursText(s.overtimeMin)}</td>
            <td style="color:#dc2626">${s.shortfallMin} د</td>
            <td><b>${s.score.toFixed(0)}</b></td>
          </tr>
        `).join("")}
      </table>
    </div>
  `;

  res.send(phase1Layout({ title: "ترتيب الموظفين", body, activeTab: "rankings" }));
});

// ============================================================================
// === نهاية المرحلة 1 ===
// ============================================================================

// ============================================================================
// === المرحلة 2: حسومات/علاوات + سُلَف بالتقسيط + قسيمة راتب PDF ===
// ============================================================================

function phase2Layout(title, body, activeTab = "") {
  return phase1Layout({ title, body, activeTab });
}

// ---------- /admin/salary-adjustments ----------
app.get("/admin/salary-adjustments", requireAdmin, (req, res) => {
  const month = typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month)
    ? req.query.month
    : currentMonth();
  const employees = db
    .prepare("SELECT id, name, username FROM users WHERE role='employee' ORDER BY name ASC")
    .all();

  const adjustments = db
    .prepare(`
      SELECT a.*, u.name AS employee_name
      FROM salary_adjustments a
      JOIN users u ON u.id = a.user_id
      WHERE a.month = ?
      ORDER BY a.created_at DESC
    `)
    .all(month);

  const empOptions = employees
    .map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`)
    .join("");

  const totalBonus = adjustments
    .filter((a) => a.type === "bonus")
    .reduce((s, a) => s + Number(a.amount || 0), 0);
  const totalDeduction = adjustments
    .filter((a) => a.type === "deduction")
    .reduce((s, a) => s + Number(a.amount || 0), 0);

  const rowsHtml =
    adjustments.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:20px">لا توجد إضافات لهذا الشهر</td></tr>`
      : adjustments
          .map(
            (a) => `
          <tr>
            <td>${escapeHtml(a.employee_name)}</td>
            <td>
              <span style="background:${a.type === "bonus" ? "#15803d" : "#b91c1c"};color:white;padding:4px 10px;border-radius:8px;font-size:13px">
                ${a.type === "bonus" ? "علاوة +" : "حسم −"}
              </span>
            </td>
            <td style="font-weight:bold;color:${a.type === "bonus" ? "#15803d" : "#b91c1c"}">${formatMoney(a.amount)} ر.س</td>
            <td>${escapeHtml(a.reason || "—")}</td>
            <td style="font-size:12px;color:#64748b">${escapeHtml(String(a.created_at || "").slice(0, 16))}</td>
            <td>
              <form method="POST" action="/admin/salary-adjustments/${a.id}/delete" style="margin:0" onsubmit="return confirm('حذف هذه الإضافة؟')">
                <input type="hidden" name="month" value="${month}" />
                <button type="submit" style="background:#b91c1c;color:white;border:none;padding:6px 12px;border-radius:8px;cursor:pointer;font-size:13px">حذف</button>
              </form>
            </td>
          </tr>
        `
          )
          .join("");

  const body = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <h1 style="margin:0;color:#06264a;font-size:26px">➕ حسومات وعلاوات يدوية</h1>
      <a href="/admin" style="background:#06264a;color:white;padding:10px 18px;border-radius:10px;text-decoration:none">عودة</a>
    </div>

    <form method="GET" action="/admin/salary-adjustments" style="background:white;padding:16px;border-radius:14px;margin-bottom:18px;display:flex;gap:12px;align-items:end;flex-wrap:wrap">
      <div>
        <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الشهر</label>
        <input type="month" name="month" value="${month}" style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px" />
      </div>
      <button type="submit" style="background:#0f766e;color:white;border:none;padding:10px 22px;border-radius:8px;cursor:pointer">عرض</button>
    </form>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:18px">
      <div style="background:linear-gradient(135deg,#15803d,#16a34a);color:white;padding:18px;border-radius:14px">
        <div style="font-size:13px;opacity:.9">إجمالي العلاوات</div>
        <div style="font-size:24px;font-weight:bold;margin-top:6px">+${formatMoney(totalBonus)} ر.س</div>
      </div>
      <div style="background:linear-gradient(135deg,#b91c1c,#dc2626);color:white;padding:18px;border-radius:14px">
        <div style="font-size:13px;opacity:.9">إجمالي الحسومات</div>
        <div style="font-size:24px;font-weight:bold;margin-top:6px">−${formatMoney(totalDeduction)} ر.س</div>
      </div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:18px">
      <h3 style="margin:0 0 14px 0;color:#06264a">إضافة جديدة</h3>
      <form method="POST" action="/admin/salary-adjustments" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;align-items:end">
        <input type="hidden" name="month" value="${month}" />
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الموظف</label>
          <select name="user_id" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%">
            <option value="">— اختر —</option>
            ${empOptions}
          </select>
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">النوع</label>
          <select name="type" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%">
            <option value="bonus">علاوة (+)</option>
            <option value="deduction">حسم (−)</option>
          </select>
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">المبلغ (ر.س)</label>
          <input type="number" name="amount" step="0.01" min="0.01" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">السبب</label>
          <input type="text" name="reason" placeholder="مثال: مكافأة تميّز" style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <button type="submit" style="background:#06264a;color:white;border:none;padding:11px 24px;border-radius:8px;cursor:pointer;font-weight:bold">إضافة</button>
      </form>
    </div>

    <div style="background:white;padding:18px;border-radius:14px">
      <h3 style="margin:0 0 14px 0;color:#06264a">الإضافات لشهر ${month}</h3>
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="background:#f1f5f9;color:#06264a">
              <th style="padding:11px;text-align:right">الموظف</th>
              <th style="padding:11px;text-align:right">النوع</th>
              <th style="padding:11px;text-align:right">المبلغ</th>
              <th style="padding:11px;text-align:right">السبب</th>
              <th style="padding:11px;text-align:right">التاريخ</th>
              <th style="padding:11px;text-align:right">إجراءات</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
  res.send(phase2Layout("حسومات وعلاوات", body));
});

app.post("/admin/salary-adjustments", requireAdmin, (req, res) => {
  const userId = parseInt(req.body.user_id, 10);
  const type = req.body.type === "bonus" ? "bonus" : "deduction";
  const amount = parseFloat(req.body.amount);
  const reason = (req.body.reason || "").toString().trim();
  const month = /^\d{4}-\d{2}$/.test(req.body.month || "") ? req.body.month : currentMonth();

  if (!userId || !amount || amount <= 0) {
    return res.redirect(`/admin/salary-adjustments?month=${month}`);
  }
  const createdBy = (req.session && req.session.user && req.session.user.id) || null;
  db.prepare(
    `INSERT INTO salary_adjustments (user_id, month, type, amount, reason, created_at, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`
  ).run(userId, month, type, amount, reason, createdBy);

  res.redirect(`/admin/salary-adjustments?month=${month}`);
});

app.post("/admin/salary-adjustments/:id/delete", requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const month = /^\d{4}-\d{2}$/.test(req.body.month || "") ? req.body.month : currentMonth();
  if (id) db.prepare("DELETE FROM salary_adjustments WHERE id = ?").run(id);
  res.redirect(`/admin/salary-adjustments?month=${month}`);
});

// ---------- /admin/loans ----------
app.get("/admin/loans", requireAdmin, (req, res) => {
  const employees = db
    .prepare("SELECT id, name, username FROM users WHERE role='employee' ORDER BY name ASC")
    .all();

  const loans = db
    .prepare(`
      SELECT l.*, u.name AS employee_name
      FROM loans l
      JOIN users u ON u.id = l.user_id
      ORDER BY
        CASE l.status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
        l.created_at DESC
    `)
    .all();

  const cur = currentMonth();
  const curInfo = monthInfo(cur);
  const curIdx = curInfo.year * 12 + curInfo.month;

  const empOptions = employees
    .map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`)
    .join("");

  let totalActive = 0;
  let totalRemaining = 0;
  const rowsHtml =
    loans.length === 0
      ? `<tr><td colspan="9" style="text-align:center;color:#64748b;padding:20px">لا توجد سُلَف مسجّلة</td></tr>`
      : loans
          .map((l) => {
            let progress = 0;
            let remainingAmount = 0;
            let statusBadge = "";
            if (l.status === "active") {
              const startInfo = monthInfo(l.start_month);
              const startIdx = startInfo.year * 12 + startInfo.month;
              const monthsPassed = Math.max(0, curIdx - startIdx);
              const installmentsPaid = Math.min(monthsPassed, l.installments_count);
              progress = Math.round((installmentsPaid / l.installments_count) * 100);
              remainingAmount = +(l.total_amount - installmentsPaid * l.monthly_installment).toFixed(2);
              totalActive += l.total_amount;
              totalRemaining += remainingAmount;
              statusBadge = `<span style="background:#0f766e;color:white;padding:4px 10px;border-radius:8px;font-size:12px">نشِط (${installmentsPaid}/${l.installments_count})</span>`;
            } else if (l.status === "completed") {
              progress = 100;
              statusBadge = `<span style="background:#15803d;color:white;padding:4px 10px;border-radius:8px;font-size:12px">مكتمل</span>`;
            } else {
              statusBadge = `<span style="background:#64748b;color:white;padding:4px 10px;border-radius:8px;font-size:12px">ملغى</span>`;
            }

            const actions =
              l.status === "active"
                ? `
              <form method="POST" action="/admin/loans/${l.id}/complete" style="display:inline;margin-left:4px" onsubmit="return confirm('تأكيد سداد كامل؟')">
                <button style="background:#15803d;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:12px">سداد</button>
              </form>
              <form method="POST" action="/admin/loans/${l.id}/cancel" style="display:inline" onsubmit="return confirm('إلغاء السلفة؟')">
                <button style="background:#b91c1c;color:white;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:12px">إلغاء</button>
              </form>
            `
                : "—";

            return `
          <tr>
            <td>${escapeHtml(l.employee_name)}</td>
            <td style="font-weight:bold">${formatMoney(l.total_amount)} ر.س</td>
            <td>${l.installments_count} شهر</td>
            <td>${formatMoney(l.monthly_installment)} ر.س</td>
            <td>${escapeHtml(l.start_month)}</td>
            <td>
              <div style="background:#e2e8f0;border-radius:8px;overflow:hidden;height:18px;position:relative;min-width:90px">
                <div style="background:linear-gradient(90deg,#0f766e,#14b8a6);height:100%;width:${progress}%"></div>
                <span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:11px;color:#06264a;font-weight:bold">${progress}%</span>
              </div>
            </td>
            <td style="color:${remainingAmount > 0 ? "#b91c1c" : "#15803d"};font-weight:bold">${formatMoney(remainingAmount)} ر.س</td>
            <td>${statusBadge}</td>
            <td>${actions}</td>
          </tr>
        `;
          })
          .join("");

  const body = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <h1 style="margin:0;color:#06264a;font-size:26px">🏦 السُلَف بالتقسيط</h1>
      <a href="/admin" style="background:#06264a;color:white;padding:10px 18px;border-radius:10px;text-decoration:none">عودة</a>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:18px">
      <div style="background:linear-gradient(135deg,#06264a,#0f3a6e);color:white;padding:18px;border-radius:14px">
        <div style="font-size:13px;opacity:.9">إجمالي السُلَف النشِطة</div>
        <div style="font-size:24px;font-weight:bold;margin-top:6px">${formatMoney(totalActive)} ر.س</div>
      </div>
      <div style="background:linear-gradient(135deg,#a16207,#d97706);color:white;padding:18px;border-radius:14px">
        <div style="font-size:13px;opacity:.9">المتبقّي بدون سداد</div>
        <div style="font-size:24px;font-weight:bold;margin-top:6px">${formatMoney(totalRemaining)} ر.س</div>
      </div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:18px">
      <h3 style="margin:0 0 14px 0;color:#06264a">منح سلفة جديدة</h3>
      <form method="POST" action="/admin/loans" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;align-items:end">
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الموظف</label>
          <select name="user_id" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%">
            <option value="">— اختر —</option>
            ${empOptions}
          </select>
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">إجمالي المبلغ (ر.س)</label>
          <input type="number" name="total_amount" id="loan-total" step="0.01" min="1" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">عدد الأقساط</label>
          <input type="number" name="installments_count" id="loan-installments" min="1" max="60" value="6" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">شهر البداية</label>
          <input type="month" name="start_month" value="${cur}" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">قيمة القسط الشهري</label>
          <input type="text" id="loan-monthly-preview" readonly style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%;background:#f8fafc;font-weight:bold;color:#0f766e" />
        </div>
        <div>
          <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">السبب</label>
          <input type="text" name="reason" placeholder="مثال: ظرف عائلي" style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
        </div>
        <button type="submit" style="background:#06264a;color:white;border:none;padding:11px 24px;border-radius:8px;cursor:pointer;font-weight:bold">منح السلفة</button>
      </form>
    </div>

    <div style="background:white;padding:18px;border-radius:14px">
      <h3 style="margin:0 0 14px 0;color:#06264a">جميع السُلَف</h3>
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="background:#f1f5f9;color:#06264a">
              <th style="padding:11px;text-align:right">الموظف</th>
              <th style="padding:11px;text-align:right">المبلغ</th>
              <th style="padding:11px;text-align:right">الأقساط</th>
              <th style="padding:11px;text-align:right">القسط الشهري</th>
              <th style="padding:11px;text-align:right">يبدأ من</th>
              <th style="padding:11px;text-align:right">التقدّم</th>
              <th style="padding:11px;text-align:right">المتبقّي</th>
              <th style="padding:11px;text-align:right">الحالة</th>
              <th style="padding:11px;text-align:right">إجراءات</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>

    <script>
      function recalcMonthly() {
        var t = parseFloat(document.getElementById('loan-total').value) || 0;
        var n = parseInt(document.getElementById('loan-installments').value, 10) || 1;
        var m = n > 0 ? (t / n) : 0;
        document.getElementById('loan-monthly-preview').value = m.toFixed(2) + ' ر.س';
      }
      document.getElementById('loan-total').addEventListener('input', recalcMonthly);
      document.getElementById('loan-installments').addEventListener('input', recalcMonthly);
      recalcMonthly();
    </script>
  `;
  res.send(phase2Layout("السُلَف بالتقسيط", body));
});

app.post("/admin/loans", requireAdmin, (req, res) => {
  const userId = parseInt(req.body.user_id, 10);
  const total = parseFloat(req.body.total_amount);
  const count = parseInt(req.body.installments_count, 10);
  const startMonth = /^\d{4}-\d{2}$/.test(req.body.start_month || "")
    ? req.body.start_month
    : currentMonth();
  const reason = (req.body.reason || "").toString().trim();

  if (!userId || !total || total <= 0 || !count || count < 1) {
    return res.redirect("/admin/loans");
  }
  const monthly = +(total / count).toFixed(2);
  const createdBy = (req.session && req.session.user && req.session.user.id) || null;
  db.prepare(
    `INSERT INTO loans (user_id, total_amount, installments_count, monthly_installment, start_month, reason, status, created_at, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, 'active', datetime('now'), ?)`
  ).run(userId, total, count, monthly, startMonth, reason, createdBy);

  res.redirect("/admin/loans");
});

app.post("/admin/loans/:id/complete", requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id) db.prepare("UPDATE loans SET status='completed' WHERE id = ?").run(id);
  res.redirect("/admin/loans");
});

app.post("/admin/loans/:id/cancel", requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id) db.prepare("UPDATE loans SET status='cancelled' WHERE id = ?").run(id);
  res.redirect("/admin/loans");
});

// ---------- /admin/salary-slip/:userId/:month ----------
app.get("/admin/salary-slip/:userId/:month", requireAdmin, (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  const month = /^\d{4}-\d{2}$/.test(req.params.month) ? req.params.month : currentMonth();
  const emp = db.prepare("SELECT * FROM users WHERE id = ? AND role='employee'").get(userId);
  if (!emp) return res.status(404).send("الموظف غير موجود");

  const p = calculateMonthlyPayroll(
    emp.id,
    emp.salary,
    month,
    emp.absence_start_date,
    emp.absence_free_days
  );
  const info = monthInfo(month);

  const adjustmentsHtml =
    (p.manualAdjustments || []).length === 0
      ? ""
      : p.manualAdjustments
          .map(
            (a) => `
        <tr>
          <td>${a.type === "bonus" ? "علاوة" : "حسم"} — ${escapeHtml(a.reason || "")}</td>
          <td style="text-align:left;color:${a.type === "bonus" ? "#15803d" : "#b91c1c"};font-weight:bold">
            ${a.type === "bonus" ? "+" : "−"}${formatMoney(a.amount)} ر.س
          </td>
        </tr>
      `
          )
          .join("");

  const loansHtml =
    (p.activeLoans || []).length === 0
      ? ""
      : p.activeLoans
          .map(
            (l) => `
        <tr>
          <td>قسط سلفة (${l.currentInstallment}/${l.installments_count}) — ${escapeHtml(l.reason || "")}</td>
          <td style="text-align:left;color:#b91c1c;font-weight:bold">−${formatMoney(l.monthly_installment)} ر.س</td>
        </tr>
      `
          )
          .join("");

  const html = `<!doctype html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8" />
  <title>قسيمة راتب — ${escapeHtml(emp.name)} — ${info.label}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;900&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Tajawal', sans-serif; background: #f1f5f9; margin: 0; padding: 24px; color: #1e293b; }
    .toolbar { max-width: 800px; margin: 0 auto 16px; display: flex; gap: 10px; justify-content: flex-end; }
    .toolbar button, .toolbar a {
      background: #06264a; color: white; padding: 10px 22px; border-radius: 10px;
      border: none; cursor: pointer; text-decoration: none; font-family: 'Tajawal', sans-serif; font-weight: bold;
    }
    .toolbar a.secondary { background: #64748b; }
    .slip {
      max-width: 800px; margin: 0 auto; background: white; padding: 36px 40px;
      border-radius: 14px; box-shadow: 0 4px 18px rgba(15,23,42,.08);
    }
    .header {
      display: flex; justify-content: space-between; align-items: center;
      border-bottom: 3px solid #06264a; padding-bottom: 18px; margin-bottom: 22px;
    }
    .company { font-size: 22px; font-weight: 900; color: #06264a; }
    .company-sub { font-size: 13px; color: #64748b; margin-top: 4px; }
    .slip-title { font-size: 20px; font-weight: 700; color: #0f766e; }
    .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 22px; }
    .meta-box { background: #f8fafc; padding: 14px; border-radius: 10px; border-right: 4px solid #06264a; }
    .meta-label { font-size: 12px; color: #64748b; }
    .meta-value { font-size: 16px; font-weight: 700; color: #1e293b; margin-top: 3px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
    th, td { padding: 11px 12px; text-align: right; border-bottom: 1px solid #e2e8f0; font-size: 14px; }
    th { background: #06264a; color: white; font-weight: 700; }
    tr.section-header td {
      background: #f1f5f9; color: #06264a; font-weight: 700; padding-top: 14px; padding-bottom: 14px;
    }
    tr.total-row td {
      background: linear-gradient(135deg, #15803d, #16a34a); color: white; font-weight: 900;
      font-size: 17px; padding: 16px 12px;
    }
    .footer {
      margin-top: 28px; padding-top: 18px; border-top: 2px dashed #cbd5e1;
      display: flex; justify-content: space-between; font-size: 13px; color: #64748b;
    }
    .signature { margin-top: 28px; display: flex; justify-content: space-between; gap: 40px; }
    .sig-box { flex: 1; text-align: center; }
    .sig-line { border-top: 2px solid #475569; margin-top: 50px; padding-top: 8px; font-weight: 700; color: #1e293b; }
    @media print {
      body { background: white; padding: 0; }
      .toolbar { display: none; }
      .slip { box-shadow: none; border-radius: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">🖨️ طباعة / حفظ PDF</button>
    <a class="secondary" href="/admin/salary-report?month=${info.label}">عودة لتقرير الرواتب</a>
  </div>

  <div class="slip">
    <div class="header">
      <div>
        <div class="company">شركة عواض سعد الثبيتي</div>
        <div class="company-sub">للعناية بالبشرة والتجميل</div>
      </div>
      <div class="slip-title">قسيمة راتب</div>
    </div>

    <div class="meta-grid">
      <div class="meta-box">
        <div class="meta-label">اسم الموظف</div>
        <div class="meta-value">${escapeHtml(emp.name)}</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">اسم المستخدم</div>
        <div class="meta-value">${escapeHtml(emp.username)}</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">الشهر</div>
        <div class="meta-value">${info.label}</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">تاريخ الإصدار</div>
        <div class="meta-value">${todayLocalYMD()}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr><th>البند</th><th style="text-align:left">المبلغ (ر.س)</th></tr>
      </thead>
      <tbody>
        <tr class="section-header"><td colspan="2">الإيرادات</td></tr>
        <tr>
          <td>الراتب الأساسي</td>
          <td style="text-align:left;font-weight:700">${formatMoney(p.salary)}</td>
        </tr>
        <tr>
          <td>إضافي (${p.totalOvertimeMinutes} دقيقة)</td>
          <td style="text-align:left;color:#15803d;font-weight:700">+${formatMoney(p.overtimeBonus)}</td>
        </tr>
        ${
          p.manualBonus > 0
            ? `<tr><td>علاوات يدوية</td><td style="text-align:left;color:#15803d;font-weight:700">+${formatMoney(p.manualBonus)}</td></tr>`
            : ""
        }

        <tr class="section-header"><td colspan="2">الخصومات</td></tr>
        <tr>
          <td>غياب (${p.absentDays} يوم)</td>
          <td style="text-align:left;color:#b91c1c;font-weight:700">−${formatMoney(p.absenceDeduction)}</td>
        </tr>
        <tr>
          <td>نقص ساعات (${p.totalShortfallMinutes} دقيقة)</td>
          <td style="text-align:left;color:#b91c1c;font-weight:700">−${formatMoney(p.shortfallDeduction)}</td>
        </tr>
        ${
          p.advanceDeduction > 0
            ? `<tr><td>سُلَف معتمدة</td><td style="text-align:left;color:#b91c1c;font-weight:700">−${formatMoney(p.advanceDeduction)}</td></tr>`
            : ""
        }
        ${
          p.manualDeduction > 0
            ? `<tr><td>حسومات يدوية</td><td style="text-align:left;color:#b91c1c;font-weight:700">−${formatMoney(p.manualDeduction)}</td></tr>`
            : ""
        }
        ${loansHtml}
        ${adjustmentsHtml ? `<tr class="section-header"><td colspan="2">تفاصيل العلاوات/الحسومات</td></tr>${adjustmentsHtml}` : ""}

        <tr class="total-row">
          <td>صافي الراتب المستحَق</td>
          <td style="text-align:left">${formatMoney(p.netSalary)} ر.س</td>
        </tr>
      </tbody>
    </table>

    <div class="signature">
      <div class="sig-box">
        <div class="sig-line">توقيع الموظف</div>
      </div>
      <div class="sig-box">
        <div class="sig-line">توقيع الإدارة</div>
      </div>
    </div>

    <div class="footer">
      <div>أيام العمل: ${p.workingDaysForAbsence} | حضور: ${p.attendedDays} | إجازة: ${p.approvedLeaveDays}</div>
      <div>تم الإصدار آلياً من نظام الموارد البشرية</div>
    </div>
  </div>
</body>
</html>`;
  res.send(html);
});

// ============================================================================
// === نهاية المرحلة 2 ===
// ============================================================================

// ============================================================================
// === المرحلة 3: استيراد CSV + تصدير CSV + بحث متقدّم ===
// ============================================================================

function csvEscape(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function rowsToCsv(headers, rows) {
  const head = headers.map(csvEscape).join(",");
  const body = rows.map((r) => r.map(csvEscape).join(",")).join("\r\n");
  // BOM لضمان فتح Excel للعربية بشكل صحيح
  return "\uFEFF" + head + "\r\n" + body + "\r\n";
}
function sendCsv(res, filename, csv) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
}
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') { inQ = false; }
      else { cur += c; }
    } else {
      if (c === ',') { out.push(cur); cur = ""; }
      else if (c === '"') { inQ = true; }
      else { cur += c; }
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

// ---------- /admin/employees-import ----------
app.get("/admin/employees-import", requireAdmin, (req, res) => {
  const flash = (req.query && req.query.msg) ? String(req.query.msg) : "";
  const ok = (req.query && req.query.ok) ? parseInt(req.query.ok, 10) : 0;
  const fail = (req.query && req.query.fail) ? parseInt(req.query.fail, 10) : 0;

  const banner =
    flash === "done"
      ? `<div style="background:#dcfce7;color:#15803d;padding:14px;border-radius:10px;margin-bottom:16px">
           ✅ تم الاستيراد. أضيف ${ok} موظف، فشل ${fail} سطر.
         </div>`
      : "";

  const body = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <h1 style="margin:0;color:#06264a;font-size:26px">📥 استيراد موظفين من CSV</h1>
      <a href="/admin" style="background:#06264a;color:white;padding:10px 18px;border-radius:10px;text-decoration:none">عودة</a>
    </div>
    ${banner}
    <div style="background:white;padding:20px;border-radius:14px;margin-bottom:18px">
      <h3 style="margin:0 0 12px 0;color:#06264a">طريقة الاستيراد</h3>
      <ol style="margin:0;padding-right:20px;color:#475569;line-height:1.9">
        <li>افتح Excel وأنشئ جدولاً بالأعمدة التالية بالترتيب:</li>
      </ol>
      <pre style="background:#f1f5f9;padding:14px;border-radius:10px;font-family:monospace;direction:ltr;text-align:left;margin:12px 0">name,username,password,salary,email,phone</pre>
      <ol start="2" style="margin:0;padding-right:20px;color:#475569;line-height:1.9">
        <li>احفظ الملف كـ CSV (UTF-8) من Excel</li>
        <li>افتح ملف CSV بمفكرة، انسخ كل المحتوى والصقه أدناه</li>
        <li>السطر الأول هو رؤوس الأعمدة (سيتم تجاهله)</li>
        <li>الحقول الإلزامية: name, username, password, salary</li>
      </ol>
      <details style="margin-top:12px">
        <summary style="cursor:pointer;color:#0f766e;font-weight:bold">عرض مثال جاهز</summary>
        <pre style="background:#f8fafc;padding:14px;border-radius:10px;font-family:monospace;direction:ltr;text-align:left;margin-top:8px;border:1px dashed #cbd5e1">name,username,password,salary,email,phone
سارة الأحمد,sara,Pass1234,5000,sara@example.com,0501112222
نورة العتيبي,noura,Pass5678,4500,noura@example.com,0503334444</pre>
      </details>
    </div>

    <form method="POST" action="/admin/employees-import" style="background:white;padding:20px;border-radius:14px">
      <label style="display:block;margin-bottom:8px;color:#06264a;font-weight:bold">الصق محتوى CSV هنا</label>
      <textarea name="csv" rows="14" required
        style="width:100%;padding:12px;border:1px solid #cbd5e1;border-radius:10px;font-family:monospace;direction:ltr;text-align:left;font-size:13px"
        placeholder="name,username,password,salary,email,phone&#10;سارة,sara,Pass1234,5000,sara@x.com,05012345678"></textarea>
      <div style="margin-top:12px;display:flex;gap:10px;align-items:center">
        <label style="display:flex;align-items:center;gap:6px;color:#475569">
          <input type="checkbox" name="skip_header" checked /> تجاهل السطر الأول (رؤوس الأعمدة)
        </label>
        <button type="submit" style="background:#06264a;color:white;border:none;padding:11px 28px;border-radius:10px;cursor:pointer;font-weight:bold;margin-right:auto">استيراد الآن</button>
      </div>
    </form>
  `;
  res.send(phase2Layout("استيراد CSV", body));
});

app.post("/admin/employees-import", requireAdmin, (req, res) => {
  const text = String(req.body.csv || "").trim();
  const skipHeader = !!req.body.skip_header;
  if (!text) return res.redirect("/admin/employees-import?msg=done&ok=0&fail=0");

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let ok = 0, fail = 0;
  let startIdx = skipHeader ? 1 : 0;

  const insert = db.prepare(`
    INSERT INTO users (name, username, password, role, salary, email, phone)
    VALUES (?, ?, ?, 'employee', ?, ?, ?)
  `);

  for (let i = startIdx; i < lines.length; i++) {
    try {
      const cols = parseCsvLine(lines[i]);
      const name = cols[0] || "";
      const username = cols[1] || "";
      const password = cols[2] || "";
      const salary = parseFloat(cols[3] || "0") || 0;
      const email = cols[4] || "";
      const phone = cols[5] || "";
      if (!name || !username || !password || !salary) { fail++; continue; }
      const hashed = bcrypt.hashSync(password, 10);
      insert.run(name, username, hashed, salary, email, phone);
      ok++;
    } catch (e) {
      fail++;
    }
  }
  res.redirect(`/admin/employees-import?msg=done&ok=${ok}&fail=${fail}`);
});

// ---------- /admin/exports ----------
app.get("/admin/exports", requireAdmin, (req, res) => {
  const cur = currentMonth();
  const body = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <h1 style="margin:0;color:#06264a;font-size:26px">📤 تصدير التقارير CSV</h1>
      <a href="/admin" style="background:#06264a;color:white;padding:10px 18px;border-radius:10px;text-decoration:none">عودة</a>
    </div>
    <div style="background:#fef3c7;color:#92400e;padding:14px;border-radius:10px;margin-bottom:16px;border-right:4px solid #d97706">
      💡 جميع الملفات بصيغة CSV مع UTF-8 BOM لضمان عرض العربية صحيحاً في Excel.
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">
      <div style="background:white;padding:20px;border-radius:14px">
        <h3 style="margin:0 0 8px 0;color:#06264a">👥 جميع الموظفين</h3>
        <p style="color:#64748b;margin:0 0 14px 0;font-size:14px">قائمة كاملة بالموظفين (الاسم، المستخدم، الراتب، البريد، الهاتف).</p>
        <a href="/admin/export/employees.csv" style="background:#06264a;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">تنزيل</a>
      </div>

      <div style="background:white;padding:20px;border-radius:14px">
        <h3 style="margin:0 0 8px 0;color:#06264a">💰 تقرير الرواتب</h3>
        <form method="GET" action="/admin/export/salary-report.csv" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <div style="flex:1">
            <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الشهر</label>
            <input type="month" name="month" value="${cur}" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
          </div>
          <button style="background:#0f766e;color:white;border:none;padding:10px 20px;border-radius:8px;cursor:pointer">تنزيل</button>
        </form>
      </div>

      <div style="background:white;padding:20px;border-radius:14px">
        <h3 style="margin:0 0 8px 0;color:#06264a">📅 تقرير الحضور التفصيلي</h3>
        <form method="GET" action="/admin/export/attendance-report.csv" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <div style="flex:1">
            <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الشهر</label>
            <input type="month" name="month" value="${cur}" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
          </div>
          <button style="background:#0f766e;color:white;border:none;padding:10px 20px;border-radius:8px;cursor:pointer">تنزيل</button>
        </form>
      </div>

      <div style="background:white;padding:20px;border-radius:14px">
        <h3 style="margin:0 0 8px 0;color:#06264a">🏦 السُلَف بالتقسيط</h3>
        <p style="color:#64748b;margin:0 0 14px 0;font-size:14px">جميع السُلَف مع حالتها وتفاصيل الأقساط.</p>
        <a href="/admin/export/loans.csv" style="background:#06264a;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">تنزيل</a>
      </div>

      <div style="background:white;padding:20px;border-radius:14px">
        <h3 style="margin:0 0 8px 0;color:#06264a">➕ الحسومات والعلاوات</h3>
        <form method="GET" action="/admin/export/adjustments.csv" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <div style="flex:1">
            <label style="display:block;margin-bottom:6px;color:#475569;font-size:13px">الشهر</label>
            <input type="month" name="month" value="${cur}" required style="padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;width:100%" />
          </div>
          <button style="background:#0f766e;color:white;border:none;padding:10px 20px;border-radius:8px;cursor:pointer">تنزيل</button>
        </form>
      </div>
    </div>
  `;
  res.send(phase2Layout("تصدير التقارير", body));
});

app.get("/admin/export/employees.csv", requireAdmin, (req, res) => {
  const rows = db
    .prepare("SELECT id, name, username, salary, email, phone, role FROM users ORDER BY name ASC")
    .all();
  const csv = rowsToCsv(
    ["ID", "الاسم", "اسم المستخدم", "الراتب", "البريد", "الهاتف", "الدور"],
    rows.map((r) => [r.id, r.name, r.username, r.salary, r.email || "", r.phone || "", r.role])
  );
  sendCsv(res, "employees.csv", csv);
});

app.get("/admin/export/salary-report.csv", requireAdmin, (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || "") ? req.query.month : currentMonth();
  const employees = db
    .prepare("SELECT * FROM users WHERE role='employee' ORDER BY name ASC")
    .all();
  const rows = employees.map((emp) => {
    const p = calculateMonthlyPayroll(emp.id, emp.salary, month, emp.absence_start_date, emp.absence_free_days);
    return [
      emp.name, emp.username,
      p.attendedDays, p.approvedLeaveDays, p.absentDays,
      p.totalShortfallMinutes, p.totalOvertimeMinutes,
      p.salary, p.dailyRate.toFixed(2),
      p.absenceDeduction.toFixed(2), p.shortfallDeduction.toFixed(2),
      p.overtimeBonus.toFixed(2), p.advanceDeduction.toFixed(2),
      (p.manualBonus || 0).toFixed(2), (p.manualDeduction || 0).toFixed(2),
      (p.loanDeduction || 0).toFixed(2),
      p.netSalary.toFixed(2)
    ];
  });
  const csv = rowsToCsv(
    ["الاسم","المستخدم","حضور","إذن","غياب","نقص(د)","إضافي(د)","الراتب","اليومي","خصم غياب","خصم نقص","مكافأة إضافي","خصم سُلَف قديمة","علاوات يدوية","حسومات يدوية","أقساط سُلَف","الصافي"],
    rows
  );
  sendCsv(res, `salary-report-${month}.csv`, csv);
});

app.get("/admin/export/attendance-report.csv", requireAdmin, (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || "") ? req.query.month : currentMonth();
  const info = monthInfo(month);
  const rows = db
    .prepare(`
      SELECT a.date, u.name AS emp_name, u.username, a.check_in, a.check_out
      FROM attendance a JOIN users u ON u.id = a.user_id
      WHERE a.date >= ? AND a.date <= ?
      ORDER BY a.date DESC, u.name ASC
    `)
    .all(info.firstDay, info.lastDay);
  const csv = rowsToCsv(
    ["التاريخ", "الموظف", "المستخدم", "وقت الحضور", "وقت الانصراف"],
    rows.map((r) => [r.date, r.emp_name, r.username, r.check_in || "", r.check_out || ""])
  );
  sendCsv(res, `attendance-${month}.csv`, csv);
});

app.get("/admin/export/loans.csv", requireAdmin, (req, res) => {
  const rows = db
    .prepare(`
      SELECT l.*, u.name AS emp_name
      FROM loans l JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC
    `)
    .all();
  const csv = rowsToCsv(
    ["الموظف", "إجمالي المبلغ", "عدد الأقساط", "القسط الشهري", "شهر البداية", "السبب", "الحالة", "التاريخ"],
    rows.map((r) => [r.emp_name, r.total_amount, r.installments_count, r.monthly_installment, r.start_month, r.reason || "", r.status, String(r.created_at || "").slice(0, 16)])
  );
  sendCsv(res, "loans.csv", csv);
});

app.get("/admin/export/adjustments.csv", requireAdmin, (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || "") ? req.query.month : currentMonth();
  const rows = db
    .prepare(`
      SELECT a.*, u.name AS emp_name
      FROM salary_adjustments a JOIN users u ON u.id = a.user_id
      WHERE a.month = ?
      ORDER BY a.created_at DESC
    `)
    .all(month);
  const csv = rowsToCsv(
    ["الموظف", "النوع", "المبلغ", "السبب", "التاريخ"],
    rows.map((r) => [r.emp_name, r.type === "bonus" ? "علاوة" : "حسم", r.amount, r.reason || "", String(r.created_at || "").slice(0, 16)])
  );
  sendCsv(res, `adjustments-${month}.csv`, csv);
});

// ---------- /admin/search ----------
app.get("/admin/search", requireAdmin, (req, res) => {
  const q = (req.query.q || "").toString().trim();
  let employeesHtml = "";
  let attendanceHtml = "";
  let leavesHtml = "";
  let loansHtml = "";
  let adjustmentsHtml = "";
  let counts = { emp: 0, att: 0, leave: 0, loan: 0, adj: 0 };

  if (q) {
    const like = `%${q}%`;

    // Employees
    const emps = db.prepare(`
      SELECT id, name, username, email, phone, salary
      FROM users
      WHERE role='employee' AND (name LIKE ? OR username LIKE ? OR email LIKE ? OR phone LIKE ?)
      ORDER BY name ASC LIMIT 50
    `).all(like, like, like, like);
    counts.emp = emps.length;
    employeesHtml = emps.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:14px">لا نتائج</td></tr>`
      : emps.map((e) => `
          <tr>
            <td>${escapeHtml(e.name)}</td>
            <td>${escapeHtml(e.username)}</td>
            <td>${escapeHtml(e.email || "—")}</td>
            <td>${escapeHtml(e.phone || "—")}</td>
            <td>${formatMoney(e.salary)}</td>
            <td><a href="/admin/employee/${e.id}" style="color:#0f766e">عرض</a></td>
          </tr>
        `).join("");

    // Attendance (search by employee name or date)
    const att = db.prepare(`
      SELECT a.date, u.name AS emp_name, u.username, a.check_in, a.check_out
      FROM attendance a JOIN users u ON u.id = a.user_id
      WHERE u.name LIKE ? OR u.username LIKE ? OR a.date LIKE ?
      ORDER BY a.date DESC LIMIT 50
    `).all(like, like, like);
    counts.att = att.length;
    attendanceHtml = att.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:14px">لا نتائج</td></tr>`
      : att.map((r) => `
          <tr>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.emp_name)}</td>
            <td>${escapeHtml(r.username)}</td>
            <td>${escapeHtml(r.check_in || "—")}</td>
            <td>${escapeHtml(r.check_out || "—")}</td>
          </tr>
        `).join("");

    // Leaves
    const leaves = db.prepare(`
      SELECT l.date, l.reason, l.status, u.name AS emp_name
      FROM leave_requests l JOIN users u ON u.id = l.user_id
      WHERE u.name LIKE ? OR u.username LIKE ? OR l.reason LIKE ? OR l.date LIKE ?
      ORDER BY l.date DESC LIMIT 50
    `).all(like, like, like, like);
    counts.leave = leaves.length;
    leavesHtml = leaves.length === 0
      ? `<tr><td colspan="4" style="text-align:center;color:#64748b;padding:14px">لا نتائج</td></tr>`
      : leaves.map((r) => `
          <tr>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.emp_name)}</td>
            <td>${escapeHtml(r.reason || "—")}</td>
            <td>${escapeHtml(r.status)}</td>
          </tr>
        `).join("");

    // Loans
    const loans = db.prepare(`
      SELECT l.*, u.name AS emp_name
      FROM loans l JOIN users u ON u.id = l.user_id
      WHERE u.name LIKE ? OR u.username LIKE ? OR l.reason LIKE ?
      ORDER BY l.created_at DESC LIMIT 30
    `).all(like, like, like);
    counts.loan = loans.length;
    loansHtml = loans.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:14px">لا نتائج</td></tr>`
      : loans.map((r) => `
          <tr>
            <td>${escapeHtml(r.emp_name)}</td>
            <td>${formatMoney(r.total_amount)}</td>
            <td>${r.installments_count}</td>
            <td>${escapeHtml(r.start_month)}</td>
            <td>${escapeHtml(r.status)}</td>
          </tr>
        `).join("");

    // Adjustments
    const adjs = db.prepare(`
      SELECT a.*, u.name AS emp_name
      FROM salary_adjustments a JOIN users u ON u.id = a.user_id
      WHERE u.name LIKE ? OR u.username LIKE ? OR a.reason LIKE ? OR a.month LIKE ?
      ORDER BY a.created_at DESC LIMIT 30
    `).all(like, like, like, like);
    counts.adj = adjs.length;
    adjustmentsHtml = adjs.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:14px">لا نتائج</td></tr>`
      : adjs.map((r) => `
          <tr>
            <td>${escapeHtml(r.emp_name)}</td>
            <td>${escapeHtml(r.month)}</td>
            <td>${r.type === "bonus" ? "علاوة" : "حسم"}</td>
            <td style="color:${r.type === "bonus" ? "#15803d" : "#b91c1c"};font-weight:bold">${formatMoney(r.amount)}</td>
            <td>${escapeHtml(r.reason || "—")}</td>
          </tr>
        `).join("");
  }

  const totalCount = counts.emp + counts.att + counts.leave + counts.loan + counts.adj;
  const summaryHtml = q
    ? `<div style="background:linear-gradient(135deg,#06264a,#0f3a6e);color:white;padding:16px;border-radius:12px;margin-bottom:18px">
         <div style="font-size:14px;opacity:.9">نتائج البحث عن "<b>${escapeHtml(q)}</b>"</div>
         <div style="font-size:22px;font-weight:bold;margin-top:4px">${totalCount} نتيجة</div>
         <div style="font-size:13px;margin-top:6px;opacity:.85">
           موظفون: ${counts.emp} | حضور: ${counts.att} | إجازات: ${counts.leave} | سُلَف: ${counts.loan} | حسومات/علاوات: ${counts.adj}
         </div>
       </div>`
    : "";

  const resultsBlock = q ? `
    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:14px">
      <h3 style="margin:0 0 12px 0;color:#06264a">👥 الموظفون (${counts.emp})</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr style="background:#f1f5f9"><th style="padding:9px;text-align:right">الاسم</th><th style="padding:9px;text-align:right">المستخدم</th><th style="padding:9px;text-align:right">البريد</th><th style="padding:9px;text-align:right">الهاتف</th><th style="padding:9px;text-align:right">الراتب</th><th style="padding:9px;text-align:right"></th></tr></thead>
        <tbody>${employeesHtml}</tbody>
      </table></div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:14px">
      <h3 style="margin:0 0 12px 0;color:#06264a">📅 الحضور (${counts.att})</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr style="background:#f1f5f9"><th style="padding:9px;text-align:right">التاريخ</th><th style="padding:9px;text-align:right">الموظف</th><th style="padding:9px;text-align:right">المستخدم</th><th style="padding:9px;text-align:right">حضور</th><th style="padding:9px;text-align:right">انصراف</th></tr></thead>
        <tbody>${attendanceHtml}</tbody>
      </table></div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:14px">
      <h3 style="margin:0 0 12px 0;color:#06264a">📝 طلبات الإجازة (${counts.leave})</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr style="background:#f1f5f9"><th style="padding:9px;text-align:right">التاريخ</th><th style="padding:9px;text-align:right">الموظف</th><th style="padding:9px;text-align:right">السبب</th><th style="padding:9px;text-align:right">الحالة</th></tr></thead>
        <tbody>${leavesHtml}</tbody>
      </table></div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px;margin-bottom:14px">
      <h3 style="margin:0 0 12px 0;color:#06264a">🏦 السُلَف (${counts.loan})</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr style="background:#f1f5f9"><th style="padding:9px;text-align:right">الموظف</th><th style="padding:9px;text-align:right">المبلغ</th><th style="padding:9px;text-align:right">الأقساط</th><th style="padding:9px;text-align:right">يبدأ</th><th style="padding:9px;text-align:right">الحالة</th></tr></thead>
        <tbody>${loansHtml}</tbody>
      </table></div>
    </div>

    <div style="background:white;padding:18px;border-radius:14px">
      <h3 style="margin:0 0 12px 0;color:#06264a">➕ الحسومات والعلاوات (${counts.adj})</h3>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr style="background:#f1f5f9"><th style="padding:9px;text-align:right">الموظف</th><th style="padding:9px;text-align:right">الشهر</th><th style="padding:9px;text-align:right">النوع</th><th style="padding:9px;text-align:right">المبلغ</th><th style="padding:9px;text-align:right">السبب</th></tr></thead>
        <tbody>${adjustmentsHtml}</tbody>
      </table></div>
    </div>
  ` : `
    <div style="background:white;padding:30px;border-radius:14px;text-align:center;color:#64748b">
      <div style="font-size:48px;margin-bottom:12px">🔎</div>
      <div style="font-size:18px">اكتب كلمة في صندوق البحث للبدء</div>
      <div style="font-size:14px;margin-top:8px">يمكنك البحث بالاسم، اسم المستخدم، البريد، الهاتف، التاريخ، أو السبب</div>
    </div>
  `;

  const body = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <h1 style="margin:0;color:#06264a;font-size:26px">🔎 بحث متقدّم</h1>
      <a href="/admin" style="background:#06264a;color:white;padding:10px 18px;border-radius:10px;text-decoration:none">عودة</a>
    </div>

    <form method="GET" action="/admin/search" style="background:white;padding:16px;border-radius:14px;margin-bottom:18px;display:flex;gap:10px">
      <input type="text" name="q" value="${escapeHtml(q)}" autofocus
        placeholder="ابحث عن اسم، رقم، تاريخ (مثل 2025-11), بريد إلكتروني..."
        style="flex:1;padding:12px 16px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px" />
      <button type="submit" style="background:#06264a;color:white;border:none;padding:12px 28px;border-radius:10px;cursor:pointer;font-weight:bold">بحث</button>
    </form>

    ${summaryHtml}
    ${resultsBlock}
  `;
  res.send(phase2Layout("بحث متقدّم", body));
});

// ============================================================================
// === نهاية المرحلة 3 ===
// ============================================================================

function startBackgroundJobs() {
  setTimeout(() => {
    sendSalaryEmailsIfDue(false, false).catch((err) =>
      console.error("[SALARY EMAIL AUTO ERROR]", err.message)
    );
  }, 5000);

  setInterval(() => {
    sendSalaryEmailsIfDue(false, false).catch((err) =>
      console.error("[SALARY EMAIL AUTO ERROR]", err.message)
    );
  }, 6 * 60 * 60 * 1000);

  setTimeout(() => {
    sendNoCheckInEmailsIfDue(false, false).catch((err) =>
      console.error("[NO CHECK-IN EMAIL AUTO ERROR]", err.message)
    );
  }, 10000);

  setInterval(() => {
    sendNoCheckInEmailsIfDue(false, false).catch((err) =>
      console.error("[NO CHECK-IN EMAIL AUTO ERROR]", err.message)
    );
  }, 5 * 60 * 1000);

  setTimeout(() => {
    sendStoreLossOrderAlerts("trendyol", false).catch((err) =>
      console.error("[TRENDYOL LOSS ALERT AUTO ERROR]", err.message)
    );
    sendStoreLossOrderAlerts("second", false).catch((err) =>
      console.error("[SECOND STORE LOSS ALERT AUTO ERROR]", err.message)
    );
  }, 20000);

  setInterval(() => {
    sendStoreLossOrderAlerts("trendyol", false).catch((err) =>
      console.error("[TRENDYOL LOSS ALERT AUTO ERROR]", err.message)
    );
    sendStoreLossOrderAlerts("second", false).catch((err) =>
      console.error("[SECOND STORE LOSS ALERT AUTO ERROR]", err.message)
    );
  }, 20 * 60 * 1000);

  setTimeout(() => {
    sendStoreDailySalesReportIfDue("trendyol", { force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[TRENDYOL DAILY REPORT AUTO ERROR]", err.message)
    );
    sendStoreDailySalesReportIfDue("second", { force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[SECOND STORE DAILY REPORT AUTO ERROR]", err.message)
    );
  }, 30000);

  setInterval(() => {
    sendStoreDailySalesReportIfDue("trendyol", { force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[TRENDYOL DAILY REPORT AUTO ERROR]", err.message)
    );
    sendStoreDailySalesReportIfDue("second", { force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[SECOND STORE DAILY REPORT AUTO ERROR]", err.message)
    );
  }, 15 * 60 * 1000);

  setTimeout(() => {
    runDbBackupIfDue(false).catch((err) =>
      console.error("[AUTO BACKUP ERROR]", err.message)
    );
  }, 40000);

  setInterval(() => {
    runDbBackupIfDue(false).catch((err) =>
      console.error("[AUTO BACKUP ERROR]", err.message)
    );
  }, 60 * 60 * 1000);

  // ============ ملخص الرواتب المتوقّعة قبل نهاية الشهر ============
  setTimeout(() => {
    sendMonthlyPayrollPreviewEmail(false, false).catch((err) =>
      console.error("[PAYROLL PREVIEW AUTO ERROR]", err.message)
    );
  }, 50000);

  setInterval(() => {
    sendMonthlyPayrollPreviewEmail(false, false).catch((err) =>
      console.error("[PAYROLL PREVIEW AUTO ERROR]", err.message)
    );
  }, 6 * 60 * 60 * 1000);

  // ============ تنبيه هبوط مبيعات اليوم عن متوسط آخر 7 أيام ============
  setTimeout(() => {
    checkStoreSalesDropAlert("trendyol", false).catch((err) =>
      console.error("[SALES DROP ALERT TRENDYOL ERROR]", err.message)
    );
    checkStoreSalesDropAlert("second", false).catch((err) =>
      console.error("[SALES DROP ALERT SECOND ERROR]", err.message)
    );
  }, 60000);

  setInterval(() => {
    checkStoreSalesDropAlert("trendyol", false).catch((err) =>
      console.error("[SALES DROP ALERT TRENDYOL ERROR]", err.message)
    );
    checkStoreSalesDropAlert("second", false).catch((err) =>
      console.error("[SALES DROP ALERT SECOND ERROR]", err.message)
    );
  }, 60 * 60 * 1000);

  // ============ التقرير اليومي الموحد للمتجرين مجتمعَين (نهاية اليوم) ============
  setTimeout(() => {
    sendCombinedDailyReportIfDue({ force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[COMBINED DAILY REPORT AUTO ERROR]", err.message)
    );
  }, 35000);

  setInterval(() => {
    sendCombinedDailyReportIfDue({ force: false, reportMode: "closed_day" }).catch((err) =>
      console.error("[COMBINED DAILY REPORT AUTO ERROR]", err.message)
    );
  }, 15 * 60 * 1000);
}

if (RUN_BACKGROUND_JOBS) {
  startBackgroundJobs();
  console.log("[JOBS] Background jobs are enabled");
} else {
  console.log("[JOBS] Background jobs are disabled (RUN_BACKGROUND_JOBS=0)");
}

app.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
});



