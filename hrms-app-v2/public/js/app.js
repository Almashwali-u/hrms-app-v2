/**
 * HRMS App — Main JavaScript v2.0
 * يشمل: Toast Notifications + Dark Mode + Sidebar + AJAX helpers + Charts init
 */

// ===== Dark Mode =====
(function () {
  try {
    var t = localStorage.getItem("theme");
    if (!t) t = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", t);
  } catch (_) {}
})();

document.addEventListener("DOMContentLoaded", function () {

  // ===== Dark Mode Toggle =====
  const themeToggle = document.getElementById("theme-toggle");
  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      const current = document.documentElement.getAttribute("data-theme");
      const next = current === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("theme", next); } catch (_) {}
      themeToggle.textContent = next === "dark" ? "☀️" : "🌙";
    });
    const current = document.documentElement.getAttribute("data-theme");
    themeToggle.textContent = current === "dark" ? "☀️" : "🌙";
  }

  // ===== Mobile Sidebar Toggle =====
  const sidebarToggle = document.getElementById("sidebar-toggle");
  const sidebar = document.querySelector(".sidebar");
  const overlay = document.getElementById("sidebar-overlay");

  if (sidebarToggle && sidebar) {
    sidebarToggle.addEventListener("click", function () {
      sidebar.classList.toggle("open");
      if (overlay) overlay.classList.toggle("active");
    });
  }

  if (overlay) {
    overlay.addEventListener("click", function () {
      if (sidebar) sidebar.classList.remove("open");
      overlay.classList.remove("active");
    });
  }

  // ===== Active Nav Item =====
  const currentPath = window.location.pathname;
  document.querySelectorAll(".nav-item").forEach(function (item) {
    const href = item.getAttribute("href");
    if (href && currentPath === href) {
      item.classList.add("active");
    } else if (href && href !== "/" && currentPath.startsWith(href)) {
      item.classList.add("active");
    }
  });

  // ===== Auto-dismiss alerts =====
  document.querySelectorAll(".alert[data-auto-dismiss]").forEach(function (el) {
    const delay = parseInt(el.dataset.autoDismiss) || 4000;
    setTimeout(function () {
      el.style.transition = "opacity 0.5s";
      el.style.opacity = "0";
      setTimeout(function () { el.remove(); }, 500);
    }, delay);
  });

  // ===== Confirm Delete =====
  document.querySelectorAll("[data-confirm]").forEach(function (el) {
    el.addEventListener("click", function (e) {
      const msg = el.dataset.confirm || "هل أنت متأكد؟";
      if (!confirm(msg)) e.preventDefault();
    });
  });

  // ===== Print Button =====
  document.querySelectorAll(".btn-print").forEach(function (btn) {
    btn.addEventListener("click", function () { window.print(); });
  });

  // ===== Initialize Charts if present =====
  if (typeof Chart !== "undefined") {
    initCharts();
  }

  // ===== Show URL-based toasts =====
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get("saved") === "1") showToast("تم الحفظ بنجاح", "success");
  if (urlParams.get("deleted") === "1") showToast("تم الحذف بنجاح", "success");
  if (urlParams.get("error") === "1") showToast("حدث خطأ، حاول مرة أخرى", "error");
  if (urlParams.get("sync") === "1") showToast("تم المزامنة بنجاح", "success");
  if (urlParams.get("sync_error") === "1") showToast("فشل في المزامنة", "error");

});

// ===== Toast Notification System =====
window.showToast = function (message, type = "info", duration = 4000) {
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    document.body.appendChild(container);
  }

  const icons = { success: "✅", error: "❌", warning: "⚠️", info: "ℹ️" };

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || "ℹ️"}</span>
    <span class="toast-msg">${message}</span>
    <span class="toast-close" onclick="dismissToast(this.parentElement)">✕</span>
  `;

  container.appendChild(toast);

  setTimeout(function () { dismissToast(toast); }, duration);
  return toast;
};

window.dismissToast = function (toast) {
  if (!toast) return;
  toast.classList.add("hiding");
  setTimeout(function () { toast.remove(); }, 300);
};

// ===== AJAX Helper =====
window.ajaxPost = async function (url, data = {}) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return await res.json();
  } catch (err) {
    console.error("[AJAX ERROR]", err);
    return { error: err.message };
  }
};

// ===== Charts Initialization =====
function initCharts() {
  // ضبط الإعدادات الافتراضية لـ Chart.js
  Chart.defaults.font.family = "'Cairo', 'Segoe UI', Arial, sans-serif";
  Chart.defaults.font.size = 13;
  Chart.defaults.color = getComputedStyle(document.documentElement).getPropertyValue("--text-muted").trim() || "#64748b";

  // تهيئة مخطط المبيعات اليومية إن وُجد
  const salesCtx = document.getElementById("salesChart");
  if (salesCtx && salesCtx.dataset.values) {
    try {
      const labels = JSON.parse(salesCtx.dataset.labels || "[]");
      const values1 = JSON.parse(salesCtx.dataset.values || "[]");
      const values2 = JSON.parse(salesCtx.dataset.values2 || "[]");

      new Chart(salesCtx, {
        type: "line",
        data: {
          labels: labels,
          datasets: [
            {
              label: salesCtx.dataset.label1 || "ترينديول",
              data: values1,
              borderColor: "#14b8a6",
              backgroundColor: "rgba(20,184,166,0.1)",
              borderWidth: 2.5,
              pointRadius: 4,
              pointHoverRadius: 6,
              fill: true,
              tension: 0.4,
            },
            ...(values2.length ? [{
              label: salesCtx.dataset.label2 || "المتجر الثاني",
              data: values2,
              borderColor: "#6366f1",
              backgroundColor: "rgba(99,102,241,0.08)",
              borderWidth: 2.5,
              pointRadius: 4,
              pointHoverRadius: 6,
              fill: true,
              tension: 0.4,
            }] : []),
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: "top" },
            tooltip: {
              callbacks: {
                label: (ctx) => ` ${ctx.dataset.label}: ${Number(ctx.raw).toLocaleString("ar")} ر.س`,
              },
            },
          },
          scales: {
            y: {
              beginAtZero: true,
              grid: { color: "rgba(100,116,139,0.1)" },
              ticks: {
                callback: (v) => Number(v).toLocaleString("ar"),
              },
            },
            x: {
              grid: { display: false },
            },
          },
        },
      });
    } catch (e) { console.error("[CHART ERROR]", e); }
  }

  // تهيئة مخطط الحضور الدائري إن وُجد
  const attendanceCtx = document.getElementById("attendanceChart");
  if (attendanceCtx && attendanceCtx.dataset.values) {
    try {
      const values = JSON.parse(attendanceCtx.dataset.values);
      const labels = JSON.parse(attendanceCtx.dataset.labels || '["حضر","غياب","إجازة"]');

      new Chart(attendanceCtx, {
        type: "doughnut",
        data: {
          labels: labels,
          datasets: [{
            data: values,
            backgroundColor: ["#14b8a6", "#ef4444", "#f59e0b"],
            borderWidth: 0,
            hoverOffset: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: "bottom" },
            tooltip: {
              callbacks: {
                label: (ctx) => ` ${ctx.label}: ${ctx.raw} موظف`,
              },
            },
          },
          cutout: "65%",
        },
      });
    } catch (e) { console.error("[ATTENDANCE CHART ERROR]", e); }
  }

  // تهيئة مخطط الأرباح الشريطي إن وُجد
  const profitCtx = document.getElementById("profitChart");
  if (profitCtx && profitCtx.dataset.values) {
    try {
      const labels = JSON.parse(profitCtx.dataset.labels || "[]");
      const values = JSON.parse(profitCtx.dataset.values || "[]");

      new Chart(profitCtx, {
        type: "bar",
        data: {
          labels: labels,
          datasets: [{
            label: "الربح الشهري",
            data: values,
            backgroundColor: values.map(v => v >= 0 ? "rgba(20,184,166,0.8)" : "rgba(239,68,68,0.8)"),
            borderRadius: 6,
            borderSkipped: false,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => ` الربح: ${Number(ctx.raw).toLocaleString("ar")} ر.س`,
              },
            },
          },
          scales: {
            y: {
              grid: { color: "rgba(100,116,139,0.1)" },
              ticks: { callback: (v) => Number(v).toLocaleString("ar") },
            },
            x: { grid: { display: false } },
          },
        },
      });
    } catch (e) { console.error("[PROFIT CHART ERROR]", e); }
  }
}

// ===== Live Clock =====
function updateLiveClock() {
  const el = document.getElementById("live-clock");
  if (!el) return;
  const now = new Date();
  const h = String(now.getHours()).padStart(2, "0");
  const m = String(now.getMinutes()).padStart(2, "0");
  const s = String(now.getSeconds()).padStart(2, "0");
  el.textContent = `${h}:${m}:${s}`;
}

setInterval(updateLiveClock, 1000);
updateLiveClock();

// ===== Trendyol New Orders Count =====
function refreshTrendyolOrdersCount() {
  const el = document.getElementById("trendyol-new-orders-count");
  if (!el) return;
  fetch("/employee/trendyol-new-orders-count")
    .then(r => r.json())
    .then(data => {
      if (data.count != null) {
        el.textContent = data.count > 0 ? `${data.count} طلب جديد` : "لا طلبات جديدة";
        el.style.color = data.count > 0 ? "var(--success-text)" : "var(--text-muted)";
      }
    })
    .catch(() => {});
}

setInterval(refreshTrendyolOrdersCount, 2 * 60 * 1000);
refreshTrendyolOrdersCount();
