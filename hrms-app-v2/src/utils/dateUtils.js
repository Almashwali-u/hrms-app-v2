"use strict";

const { WALL_TIME_RE, DATE_RE, TIME_ONLY_RE } = require("../config");

const pad = (n) => String(n).padStart(2, "0");

function todayLocalYMD() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayDate() {
  return todayLocalYMD();
}

function formatDateTime(date) {
  return date.toISOString();
}

function toWallDateTimeString(date) {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function parseStoredDateTime(value, dateText) {
  if (!value) return null;
  const text = String(value).trim();

  if (WALL_TIME_RE.test(text)) return new Date(text);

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
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = `${date}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return { date, now };
}

function formatTime(value) {
  if (!value) return "-";

  let h, m;

  if (typeof value === "string" && TIME_ONLY_RE.test(value)) {
    const pieces = value.split(":");
    h = parseInt(pieces[0], 10);
    m = parseInt(pieces[1], 10);
  } else {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "-";
    h = parsed.getHours();
    m = parsed.getMinutes();
  }

  const period = h >= 12 ? "م" : "ص";
  let displayH = h % 12;
  if (displayH === 0) displayH = 12;
  return `${pad(displayH)}:${pad(m)} ${period}`;
}

function minutesBetween(start, end) {
  return Math.max(0, Math.round((end - start) / 60000));
}

function minutesToHoursText(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} ساعة و ${m} دقيقة`;
}

function isWorkingDay(d) {
  return d.getDay() !== 5; // الجمعة إجازة
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function monthInfo(monthStr) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthStr || "");
  const now = new Date();
  let year, month;

  if (match) {
    year = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
  } else {
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }

  const firstDay = `${year}-${pad(month)}-01`;
  const lastDate = new Date(year, month, 0).getDate();
  const lastDay = `${year}-${pad(month)}-${pad(lastDate)}`;

  let endDay;
  if (year === now.getFullYear() && month === now.getMonth() + 1) {
    endDay = now.getDate();
  } else if (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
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
    year, month,
    label: `${year}-${pad(month)}`,
    firstDay, lastDay,
    workingDaysTotal, workingDaysElapsed, lastDate,
  };
}

function ksaNowInfo() {
  const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    timeText: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    day: d.getUTCDay(),
  };
}

// ===== دوال تاريخ Trendyol =====
function tyDateAt(dateStr, timeStr) {
  return new Date(`${dateStr}T${timeStr}`);
}

function tyDateText(date) {
  return date.toISOString().slice(0, 10);
}

function tyAddDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function tyOrderTime(order) {
  const t = order.orderDate || order.createdDate || order.lastModifiedDate || 0;
  return typeof t === "number" ? t : new Date(t).getTime();
}

function tyOrderTotal(order) {
  if (order.totalPrice != null) return Number(order.totalPrice);
  const lines = order.lines || [];
  return lines.reduce((s, l) => s + Number(l.price || l.amount || l.totalPrice || 0) * Number(l.quantity || 1), 0);
}

function tyMoney(n) {
  return (Number(n) || 0).toFixed(2);
}

module.exports = {
  todayLocalYMD, todayDate, formatDateTime, toWallDateTimeString,
  parseStoredDateTime, normalizeStoredDateTime, getClientDateTime,
  formatTime, minutesBetween, minutesToHoursText, isWorkingDay,
  currentMonth, monthInfo, ksaNowInfo,
  tyDateAt, tyDateText, tyAddDays, tyOrderTime, tyOrderTotal, tyMoney,
};
