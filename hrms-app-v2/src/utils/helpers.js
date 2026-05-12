"use strict";

function escapeHtml(str) {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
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
  return employeeEmailOf(emp);
}

function parseNotifyUserIds(str) {
  if (!str) return [];
  return String(str)
    .split(/[,\s]+/)
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
}

function normalizeStoreKey(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (s === "second" || s === "second_store" || s === "secondstore") return "second";
  return "trendyol";
}

function csvRow(cells) {
  return cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");
}

module.exports = {
  escapeHtml, formatMoney, deviceNameFromUserAgent,
  employeeEmailOf, alertEmailOf, parseNotifyUserIds,
  normalizeStoreKey, csvRow,
};
