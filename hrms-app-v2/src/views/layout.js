"use strict";

const { COMPANY_NAME, COMPANY_TAGLINE, REPORT_KEYS, REPORT_DEFINITIONS } = require("../config");
const { escapeHtml } = require("../utils/helpers");

/**
 * القالب الرئيسي للصفحات
 * @param {string} title - عنوان الصفحة
 * @param {string} content - محتوى الصفحة (HTML)
 * @param {object} opts - خيارات إضافية
 */
function pageLayout(title, content, opts = {}) {
  const user = opts.user || null;
  const unreadMessages = opts.unreadMessages || 0;
  const unreadNotifications = opts.unreadNotifications || 0;
  const isAdmin = user && (user.role === "admin" || user.role === "manager");
  const isEmployee = user && user.role === "employee";

  const userInitials = user
    ? (user.name || user.username || "U").slice(0, 2).toUpperCase()
    : "?";

  // بناء قائمة التنقل الجانبية
  const navItems = buildNavItems(user, opts);

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — ${escapeHtml(COMPANY_NAME)}</title>
  <meta name="theme-color" content="#06264a" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="HRMS" />
  <link rel="icon" type="image/png" href="/static/logo.png" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/static/logo.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@300;400;500;600;700;800;900&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/css/app.css" />
  <script>
    (function(){
      try {
        var t = localStorage.getItem("theme");
        if (!t) t = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", t);
      } catch(_){}
    })();
  </script>
  ${opts.extraHead || ""}
</head>
<body>

<!-- Sidebar Overlay (Mobile) -->
<div id="sidebar-overlay" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:99"
     onclick="document.querySelector('.sidebar').classList.remove('open');this.style.display='none'"></div>

<div class="app-wrapper">

  <!-- ===== Sidebar ===== -->
  <aside class="sidebar" id="sidebar">
    <!-- Brand -->
    <div class="sidebar-brand">
      <img src="/static/logo.png" alt="شعار الشركة" onerror="this.style.display='none'" />
      <div class="sidebar-brand-text">
        <span class="name">${escapeHtml(COMPANY_NAME)}</span>
        <span class="tagline">${escapeHtml(COMPANY_TAGLINE)}</span>
      </div>
    </div>

    <!-- Navigation -->
    <nav class="sidebar-nav">
      ${navItems}
    </nav>

    <!-- Sidebar Footer -->
    <div class="sidebar-footer">
      ${user ? `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
          <div class="user-avatar" style="width:34px;height:34px;font-size:0.8rem">${escapeHtml(userInitials)}</div>
          <div style="flex:1;overflow:hidden">
            <div style="font-size:0.82rem;font-weight:700;color:rgba(255,255,255,0.9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
              ${escapeHtml(user.name || user.username)}
            </div>
            <div style="font-size:0.72rem;color:rgba(255,255,255,0.5)">${escapeHtml(user.role || "")}</div>
          </div>
        </div>
        <a href="/logout" class="btn btn-outline" style="width:100%;color:rgba(255,255,255,0.7);border-color:rgba(255,255,255,0.2);font-size:0.82rem;justify-content:center">
          تسجيل الخروج
        </a>
      ` : ""}
    </div>
  </aside>

  <!-- ===== Main Content ===== -->
  <div class="main-content">

    <!-- Top Header -->
    <header class="top-header">
      <div style="display:flex;align-items:center;gap:12px">
        <button id="sidebar-toggle" class="btn btn-ghost btn-icon" style="display:none" aria-label="القائمة">
          ☰
        </button>
        <div class="header-title">${escapeHtml(title)}</div>
      </div>

      <div class="header-actions">
        <!-- Live Clock -->
        <span id="live-clock" style="font-size:0.85rem;color:var(--text-muted);font-weight:600;font-variant-numeric:tabular-nums"></span>

        <!-- Dark Mode Toggle -->
        <button id="theme-toggle" class="header-btn" title="تبديل الوضع الليلي">🌙</button>

        ${user ? `
          <!-- Notifications -->
          <a href="/notifications" class="header-btn" title="الإشعارات">
            🔔
            ${unreadNotifications > 0 ? `<span class="badge">${unreadNotifications > 9 ? "9+" : unreadNotifications}</span>` : ""}
          </a>

          <!-- Messages -->
          <a href="/messages" class="header-btn" title="الرسائل">
            ✉️
            ${unreadMessages > 0 ? `<span class="badge">${unreadMessages > 9 ? "9+" : unreadMessages}</span>` : ""}
          </a>

          <!-- User Avatar -->
          <div class="user-avatar" title="${escapeHtml(user.name || user.username)}">${escapeHtml(userInitials)}</div>
        ` : ""}
      </div>
    </header>

    <!-- Page Content -->
    <main class="page-content">
      ${content}
    </main>

    <!-- Footer -->
    <footer style="text-align:center;padding:16px 24px;color:var(--text-muted);font-size:0.78rem;border-top:1px solid var(--border)">
      ${escapeHtml(COMPANY_NAME)} &copy; ${new Date().getFullYear()}
    </footer>
  </div>
</div>

<!-- Toast Container -->
<div id="toast-container"></div>

<!-- Scripts -->
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
<script src="/js/app.js"></script>
<script>
  // Mobile sidebar toggle visibility
  if (window.innerWidth <= 768) {
    document.getElementById("sidebar-toggle").style.display = "flex";
  }
  window.addEventListener("resize", function() {
    const btn = document.getElementById("sidebar-toggle");
    if (btn) btn.style.display = window.innerWidth <= 768 ? "flex" : "none";
  });
</script>
${opts.extraScripts || ""}
</body>
</html>`;
}

/**
 * بناء قائمة التنقل الجانبية بناءً على دور المستخدم
 */
function buildNavItems(user, opts = {}) {
  if (!user) return "";

  const isAdmin = user.role === "admin";
  const isManager = user.role === "manager" || user.role === "admin";
  const isAccountant = ["admin", "manager", "accountant"].includes(user.role);
  const isEmployee = user.role === "employee";

  let html = "";

  if (isEmployee) {
    html += navSection("الموظف");
    html += navItem("/employee", "🏠", "الرئيسية");
    html += navItem("/employee/reports", "📊", "تقاريري");
    html += navItem("/notifications", "🔔", "الإشعارات");
    html += navItem("/messages", "✉️", "الرسائل");
    html += navItem("/employee/more", "⚙️", "الإعدادات");

    // تقارير مسموح بها
    if (opts.reportPermissions) {
      const perms = opts.reportPermissions;
      if (perms[REPORT_KEYS.TRENDYOL]) {
        html += navSection("المبيعات");
        html += navItem("/admin/trendyol-sales", "🛒", "مبيعات ترينديول");
      }
      if (perms[REPORT_KEYS.SECOND_STORE]) {
        html += navItem("/admin/second-store-sales", "🏪", "المتجر الثاني");
      }
    }
  }

  if (isManager) {
    html += navSection("الإدارة");
    html += navItem("/admin", "📋", "لوحة الموظفين");
    html += navItem("/admin/dashboard", "📊", "لوحة التحكم");
    html += navItem("/admin/attendance-report", "📅", "تقرير الحضور");
    html += navItem("/admin/salary-report", "💰", "تقرير الرواتب");
    html += navItem("/admin/messages", "✉️", "الرسائل");
    html += navItem("/admin/search", "🔍", "البحث");
  }

  if (isAdmin) {
    html += navSection("المبيعات");
    html += navItem("/admin/trendyol-sales", "🛒", "ترينديول");
    html += navItem("/admin/second-store-sales", "🏪", "المتجر الثاني");
    html += navItem("/admin/dashboard", "📈", "لوحة المبيعات");
    html += navItem("/admin/sales-comparison", "⚖️", "مقارنة المبيعات");
    html += navItem("/admin/monthly-comparison", "📆", "المقارنة الشهرية");
    html += navItem("/admin/sales-target", "🎯", "الأهداف");
    html += navItem("/admin/employee-rankings", "🏆", "تصنيف الموظفين");

    html += navSection("الموارد البشرية");
    html += navItem("/admin/salary-adjustments", "✏️", "تعديلات الرواتب");
    html += navItem("/admin/loans", "💳", "القروض");
    html += navItem("/admin/salary-slip", "🧾", "قسيمة الراتب");
    html += navItem("/admin/employees-import", "📥", "استيراد الموظفين");
    html += navItem("/admin/exports", "📤", "التصدير");

    html += navSection("النظام");
    html += navItem("/admin/employee-emails", "📧", "إعدادات الإيميل");
    html += navItem("/admin/report-permissions", "🔐", "الصلاحيات");
    html += navItem("/admin/download-db-backup", "💾", "النسخ الاحتياطي");
  }

  return html;
}

function navSection(title) {
  return `<div class="nav-section-title">${escapeHtml(title)}</div>`;
}

function navItem(href, icon, label, badge = 0) {
  return `<a href="${href}" class="nav-item">
    <span class="nav-icon">${icon}</span>
    <span>${escapeHtml(label)}</span>
    ${badge > 0 ? `<span class="nav-badge">${badge > 99 ? "99+" : badge}</span>` : ""}
  </a>`;
}

module.exports = { pageLayout, buildNavItems };
