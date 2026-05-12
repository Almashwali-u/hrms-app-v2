"use strict";

const crypto = require("crypto");
const db = require("../config/database");
const { SESSION_SECRET, HOST, PORT, PUBLIC_BASE_URL, REPORT_DEFINITIONS, LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES } = require("../config");
const { isManagerOrAbove, isAccountantOrAbove } = require("../config");

// ===== Middleware الأساسية =====
function requireLogin(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).send("غير مسموح");
  }
  next();
}

function requireManager(req, res, next) {
  if (!req.session.user || !isManagerOrAbove(req.session.user.role)) {
    return res.status(403).send("غير مسموح");
  }
  next();
}

function requireAccountant(req, res, next) {
  if (!req.session.user || !isAccountantOrAbove(req.session.user.role)) {
    return res.status(403).send("غير مسموح");
  }
  next();
}

function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.session.user || !roles.includes(req.session.user.role)) {
      return res.status(403).send("غير مسموح");
    }
    next();
  };
}

// ===== صلاحيات التقارير =====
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
    if (req.session.user.role === "employee" && canUserViewReport(req.session.user.id, reportKey)) {
      return next();
    }
    return res.status(403).send("غير مسموح لك الوصول لهذا التقرير");
  };
}

// ===== CSRF Guard =====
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
    try { return new URL(urlText).host === host; } catch (_) { return false; }
  };

  if (origin && !isSameHost(origin)) return res.status(403).send("تم رفض الطلب (CSRF)");
  if (!origin && referer && !isSameHost(referer)) return res.status(403).send("تم رفض الطلب (CSRF)");
  next();
}

// ===== Rate Limiter =====
const rateLimitBuckets = new Map();

function simpleRateLimiter({ keyPrefix, windowMs, maxHits }) {
  return (req, res, next) => {
    const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, windowStart: now };

    if (now - bucket.windowStart > windowMs) { bucket.count = 0; bucket.windowStart = now; }
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);

    if (rateLimitBuckets.size > 5000) {
      for (const [k, v] of rateLimitBuckets.entries()) {
        if (now - v.windowStart > windowMs * 2) rateLimitBuckets.delete(k);
      }
    }

    if (bucket.count > maxHits) return res.status(429).send("تم تجاوز عدد المحاولات. حاول مرة أخرى بعد قليل.");
    next();
  };
}

const loginPostLimiter = simpleRateLimiter({ keyPrefix: "login", windowMs: 15 * 60 * 1000, maxHits: 20 });

// ===== أمان تسجيل الدخول =====
function loginSecurityRow(username) {
  return db.prepare("SELECT * FROM login_security WHERE username = ?").get(username);
}

function clearLoginFailures(username) {
  db.prepare(`
    INSERT INTO login_security (username, failed_count, locked_until, last_failed_at)
    VALUES (?, 0, NULL, NULL)
    ON CONFLICT(username) DO UPDATE SET failed_count=0, locked_until=NULL, last_failed_at=NULL
  `).run(username);
}

function registerLoginFailure(username) {
  const row = loginSecurityRow(username);
  const now = new Date();
  const failedCount = ((row && row.failed_count) || 0) + 1;
  const lockedUntil = failedCount >= LOGIN_MAX_FAILURES
    ? new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60000).toISOString()
    : null;

  db.prepare(`
    INSERT INTO login_security (username, failed_count, locked_until, last_failed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET
      failed_count=excluded.failed_count,
      locked_until=excluded.locked_until,
      last_failed_at=excluded.last_failed_at
  `).run(username, failedCount, lockedUntil, now.toISOString());

  return { failedCount, lockedUntil };
}

function isLoginLocked(username) {
  const row = loginSecurityRow(username);
  if (!row || !row.locked_until) return false;
  const d = new Date(row.locked_until);
  return !isNaN(d.getTime()) && d.getTime() > Date.now();
}

// ===== توقيع روابط الإجازة =====
function signLeaveAction(leaveId, action) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(`leave:${leaveId}:${action}`).digest("hex").slice(0, 24);
}

function verifyLeaveAction(leaveId, action, token) {
  const expected = signLeaveAction(leaveId, action);
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(String(token || ""));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_) { return false; }
}

// ===== بناء الروابط العامة =====
function buildPublicUrl(req, pathPart) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL + pathPart;
  const proto = (req.headers["x-forwarded-proto"]) || req.protocol || "http";
  const host = req.headers.host || `${HOST}:${PORT}`;
  return `${proto}://${host}${pathPart}`;
}

// ===== التحقق من صلاحية كلمة المرور =====
function passwordValidationError(password) {
  const text = String(password || "");
  if (text.length < 8) return "يجب أن تكون كلمة المرور 8 أحرف على الأقل";
  if (!/[A-Za-z]/.test(text)) return "يجب أن تحتوي كلمة المرور على حرف واحد على الأقل";
  if (!/[0-9]/.test(text)) return "يجب أن تحتوي كلمة المرور على رقم واحد على الأقل";
  return "";
}

// ===== صلاحيات التقارير =====
function getUserReportPermissions(userId) {
  const map = {};
  for (const def of REPORT_DEFINITIONS) map[def.key] = 0;
  const rows = db.prepare("SELECT report_key, can_view FROM report_permissions WHERE user_id = ?").all(userId);
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(map, row.report_key)) {
      map[row.report_key] = Number(row.can_view) ? 1 : 0;
    }
  }
  return map;
}

module.exports = {
  requireLogin, requireAdmin, requireManager, requireAccountant, requireRoles,
  canUserViewReport, requireReportAccess,
  sameOriginCsrfGuard, simpleRateLimiter, loginPostLimiter,
  loginSecurityRow, clearLoginFailures, registerLoginFailure, isLoginLocked,
  signLeaveAction, verifyLeaveAction, buildPublicUrl,
  passwordValidationError, getUserReportPermissions,
};
