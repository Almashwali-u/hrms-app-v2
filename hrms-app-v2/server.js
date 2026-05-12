"use strict";

/**
 * HRMS App — Server Entry Point v2.0
 * نظام إدارة الموارد البشرية والمبيعات
 * شركة عواض سعد الثبيتي للعناية بالبشرة والتجميل
 *
 * الهيكل:
 *   server.js              ← نقطة الدخول
 *   src/config/index.js    ← الإعدادات والثوابت
 *   src/config/database.js ← قاعدة البيانات
 *   src/utils/             ← دوال مساعدة
 *   src/services/          ← خدمات خارجية (Email, Trendyol)
 *   src/middlewares/       ← صلاحيات وحماية
 *   src/views/layout.js    ← القالب الرئيسي
 *   src/jobs/              ← المهام المجدولة
 *   public/                ← CSS, JS, Images
 */

// ===== تحميل متغيرات البيئة =====
try {
  require("fs").readFileSync(".env", "utf8").split("\n").forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const idx = trimmed.indexOf("=");
    if (idx < 0) return;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (key && !process.env[key]) process.env[key] = val;
  });
} catch (_) { /* .env غير موجود في الإنتاج */ }

// ===== الاستيرادات الأساسية =====
const express = require("express");
const session = require("express-session");
const path = require("path");
const fs = require("fs");

// ===== الإعدادات =====
const {
  PORT, HOST, SESSION_SECRET, IS_PROD, RUN_BACKGROUND_JOBS,
  COMPANY_NAME, COMPANY_TAGLINE,
} = require("./src/config");

// ===== قاعدة البيانات =====
const db = require("./src/config/database");

// ===== الخدمات =====
const { sendEmail } = require("./src/services/emailService");

// ===== الدوال المساعدة =====
const { escapeHtml, formatMoney } = require("./src/utils/helpers");
const {
  todayLocalYMD, currentMonth, monthInfo, ksaNowInfo,
  formatTime, minutesToHoursText, isWorkingDay,
  parseStoredDateTime, toWallDateTimeString, getClientDateTime,
  tyOrderTime, tyOrderTotal,
} = require("./src/utils/dateUtils");

// ===== Middleware =====
const {
  requireLogin, requireAdmin, requireManager, requireAccountant,
  requireReportAccess, sameOriginCsrfGuard, loginPostLimiter,
  clearLoginFailures, registerLoginFailure, isLoginLocked,
  signLeaveAction, verifyLeaveAction, buildPublicUrl,
  passwordValidationError, getUserReportPermissions, canUserViewReport,
} = require("./src/middlewares/auth");

// ===== القالب =====
const { pageLayout } = require("./src/views/layout");

// ===== المهام المجدولة =====
const { registerJobs, startBackgroundJobs } = require("./src/jobs/backgroundJobs");

// ===== إنشاء التطبيق =====
const app = express();

// ===== إعداد الجلسات =====
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: IS_PROD,
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000, // 24 ساعة
    sameSite: "lax",
  },
}));

// ===== Middleware الأساسية =====
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(sameOriginCsrfGuard);

// ===== الملفات الثابتة =====
app.use("/css", express.static(path.join(__dirname, "public/css")));
app.use("/js", express.static(path.join(__dirname, "public/js")));
app.use("/images", express.static(path.join(__dirname, "public/images")));
app.use("/static", express.static(path.join(__dirname, "public/images")));

// ===== PWA Manifest =====
app.get("/manifest.webmanifest", (_req, res) => {
  res.json({
    name: COMPANY_NAME,
    short_name: "HRMS",
    start_url: "/",
    display: "standalone",
    background_color: "#06264a",
    theme_color: "#06264a",
    icons: [
      { src: "/static/logo.png", sizes: "192x192", type: "image/png" },
      { src: "/static/logo.png", sizes: "512x512", type: "image/png" },
    ],
  });
});

// ===== Service Worker =====
app.get("/sw.js", (_req, res) => {
  res.setHeader("Content-Type", "application/javascript");
  res.send(`
    self.addEventListener("install", () => self.skipWaiting());
    self.addEventListener("activate", () => self.clients.claim());
    self.addEventListener("fetch", (e) => {
      if (e.request.method !== "GET") return;
      e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    });
  `);
});

// ===== تحميل الكود الأصلي (مؤقتاً حتى اكتمال الفصل) =====
// ملاحظة: هذا الملف يستورد الكود الأصلي المحسّن ويضيف عليه التحسينات الجديدة
// في المرحلة النهائية سيتم استبدال هذا بـ routes منفصلة

// ===== دوال مساعدة للتطبيق =====

function unreadMessagesCount(userId) {
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE to_user_id = ? AND is_read = 0").get(userId);
    return row ? row.c : 0;
  } catch (_) { return 0; }
}

function unreadNotificationsCount(userId) {
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0").get(userId);
    return row ? row.c : 0;
  } catch (_) { return 0; }
}

function createNotification({ userId, title, content, type = "info", link = "" }) {
  if (!userId || !title) return;
  try {
    db.prepare(`
      INSERT INTO notifications (user_id, title, content, type, link, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?)
    `).run(userId, String(title).slice(0, 200), String(content || "").slice(0, 2000),
           String(type).slice(0, 20), String(link).slice(0, 400), new Date().toISOString());
  } catch (_) {}
}

function layoutForUser(title, content, req) {
  const user = req && req.session ? req.session.user : null;
  const opts = { user };
  if (user) {
    opts.unreadMessages = unreadMessagesCount(user.id);
    opts.unreadNotifications = unreadNotificationsCount(user.id);
    if (user.role === "employee") {
      opts.reportPermissions = getUserReportPermissions(user.id);
    }
  }
  return pageLayout(title, content, opts);
}

function getAppSetting(key) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
  return row ? row.value : null;
}

function setAppSetting(key, value) {
  db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value ?? ""));
}

function appendQueryFlag(base, key, value) {
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

// ===== مسار الصفحة الرئيسية =====
app.get("/", (req, res) => {
  if (req.session.user) {
    return res.redirect(req.session.user.role === "employee" ? "/employee" : "/admin");
  }
  res.redirect("/login");
});

// ===== مسار تسجيل الدخول =====
app.get("/login", (req, res) => {
  if (req.session.user) {
    return res.redirect(req.session.user.role === "employee" ? "/employee" : "/admin");
  }

  const error = req.query.error;
  const errorMessages = {
    invalid: "اسم المستخدم أو كلمة المرور غير صحيحة",
    locked: "تم تأمين الحساب مؤقتاً بسبب محاولات متكررة",
    required: "يرجى إدخال اسم المستخدم وكلمة المرور",
  };

  const errorHtml = error && errorMessages[error]
    ? `<div class="alert alert-danger">${errorMessages[error]}</div>`
    : "";

  res.send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>تسجيل الدخول — ${escapeHtml(COMPANY_NAME)}</title>
  <link rel="icon" type="image/png" href="/static/logo.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/css/app.css" />
  <script>(function(){try{var t=localStorage.getItem("theme");if(!t)t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.setAttribute("data-theme",t);}catch(_){}})();</script>
</head>
<body>
<div class="login-page">
  <div class="login-card">
    <div class="login-logo">
      <img src="/static/logo.png" alt="شعار الشركة" onerror="this.style.display='none'" />
      <div class="login-title">${escapeHtml(COMPANY_NAME)}</div>
      <div class="login-subtitle">${escapeHtml(COMPANY_TAGLINE)}</div>
    </div>

    ${errorHtml}

    <form method="POST" action="/login">
      <div class="form-group">
        <label class="form-label">اسم المستخدم</label>
        <input type="text" name="username" class="form-control" placeholder="أدخل اسم المستخدم"
               autocomplete="username" autofocus required />
      </div>
      <div class="form-group">
        <label class="form-label">كلمة المرور</label>
        <input type="password" name="password" class="form-control" placeholder="أدخل كلمة المرور"
               autocomplete="current-password" required />
      </div>
      <button type="submit" class="btn btn-primary w-full mt-12" style="padding:12px">
        تسجيل الدخول
      </button>
    </form>

    <div style="text-align:center;margin-top:20px">
      <button id="theme-toggle" class="btn btn-ghost btn-sm">🌙 تبديل الوضع الليلي</button>
    </div>
  </div>
</div>
<script src="/js/app.js"></script>
</body>
</html>`);
});

// ===== معالجة تسجيل الدخول =====
app.post("/login", loginPostLimiter, async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) return res.redirect("/login?error=required");
  if (isLoginLocked(username)) return res.redirect("/login?error=locked");

  const bcrypt = require("bcryptjs");
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);

  if (!user || !bcrypt.compareSync(password, user.password)) {
    registerLoginFailure(username);
    return res.redirect("/login?error=invalid");
  }

  clearLoginFailures(username);

  req.session.user = {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    salary: user.salary,
  };

  // تسجيل الدخول في السجل
  try {
    db.prepare(`
      INSERT INTO login_logs (user_id, name, username, role, logged_at, ip, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(user.id, user.name, user.username, user.role, new Date().toISOString(),
           (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "",
           (req.headers["user-agent"] || "").slice(0, 400));
  } catch (_) {}

  res.redirect(user.role === "employee" ? "/employee" : "/admin");
});

// ===== تسجيل الخروج =====
app.get("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/login"));
});

// ===== API: عدد الطلبات الجديدة =====
app.get("/employee/trendyol-new-orders-count", requireLogin, (req, res) => {
  if (!req.session.user || req.session.user.role !== "employee") {
    return res.status(403).json({ error: "forbidden" });
  }
  res.json({ count: global.latestTrendyolNewOrdersCount || 0 });
});

// ===== API: قراءة الإشعارات =====
app.post("/notifications/:id/read", requireLogin, (req, res) => {
  db.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?")
    .run(req.params.id, req.session.user.id);
  res.json({ ok: true });
});

app.post("/notifications/read-all", requireLogin, (req, res) => {
  db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ?")
    .run(req.session.user.id);
  res.json({ ok: true });
});

// ===== تصدير الدوال المساعدة للاستخدام في الملفات الأخرى =====
module.exports = {
  app, db, layoutForUser, pageLayout, escapeHtml, formatMoney,
  getAppSetting, setAppSetting, appendQueryFlag,
  createNotification, unreadMessagesCount, unreadNotificationsCount,
  requireLogin, requireAdmin, requireManager, requireAccountant,
  requireReportAccess, buildPublicUrl,
};

// ===== تشغيل الخادم =====
app.listen(PORT, HOST, () => {
  console.log(`\n🚀 HRMS App v2.0 يعمل على http://${HOST}:${PORT}`);
  console.log(`   الشركة: ${COMPANY_NAME}`);
  console.log(`   البيئة: ${process.env.NODE_ENV || "development"}`);
  console.log(`   قاعدة البيانات: ${process.env.DB_PATH || "./data/attendance.db"}\n`);
});
