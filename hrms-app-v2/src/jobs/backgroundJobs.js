"use strict";

/**
 * المهام المجدولة في الخلفية
 * تُشغَّل تلقائياً عند بدء الخادم إذا كان RUN_BACKGROUND_JOBS=1
 */

let _jobFunctions = null;

function registerJobs(fns) {
  _jobFunctions = fns;
}

function startBackgroundJobs() {
  if (!_jobFunctions) {
    console.error("[JOBS] لم يتم تسجيل دوال المهام بعد");
    return;
  }

  const {
    sendSalaryEmailsIfDue,
    sendNoCheckInEmailsIfDue,
    sendStoreLossOrderAlerts,
    sendStoreDailySalesReportIfDue,
    sendCombinedDailyReportIfDue,
    runDbBackupIfDue,
    sendMonthlyPayrollPreviewEmail,
    checkStoreSalesDropAlert,
  } = _jobFunctions;

  // ===== رواتب الموظفين (يوم 28 من كل شهر) =====
  setTimeout(() => {
    sendSalaryEmailsIfDue(false, false).catch((e) => console.error("[SALARY EMAIL AUTO ERROR]", e.message));
  }, 5000);
  setInterval(() => {
    sendSalaryEmailsIfDue(false, false).catch((e) => console.error("[SALARY EMAIL AUTO ERROR]", e.message));
  }, 6 * 60 * 60 * 1000);

  // ===== تنبيه عدم تسجيل الحضور (كل 5 دقائق) =====
  setTimeout(() => {
    sendNoCheckInEmailsIfDue(false, false).catch((e) => console.error("[NO CHECK-IN EMAIL AUTO ERROR]", e.message));
  }, 10000);
  setInterval(() => {
    sendNoCheckInEmailsIfDue(false, false).catch((e) => console.error("[NO CHECK-IN EMAIL AUTO ERROR]", e.message));
  }, 5 * 60 * 1000);

  // ===== تنبيهات الطلبات الخاسرة (كل 20 دقيقة) =====
  setTimeout(() => {
    sendStoreLossOrderAlerts("trendyol", false).catch((e) => console.error("[TRENDYOL LOSS ALERT AUTO ERROR]", e.message));
    sendStoreLossOrderAlerts("second", false).catch((e) => console.error("[SECOND STORE LOSS ALERT AUTO ERROR]", e.message));
  }, 20000);
  setInterval(() => {
    sendStoreLossOrderAlerts("trendyol", false).catch((e) => console.error("[TRENDYOL LOSS ALERT AUTO ERROR]", e.message));
    sendStoreLossOrderAlerts("second", false).catch((e) => console.error("[SECOND STORE LOSS ALERT AUTO ERROR]", e.message));
  }, 20 * 60 * 1000);

  // ===== التقرير اليومي لكل متجر (كل 15 دقيقة) =====
  setTimeout(() => {
    sendStoreDailySalesReportIfDue("trendyol", { force: false, reportMode: "closed_day" }).catch((e) => console.error("[TRENDYOL DAILY REPORT AUTO ERROR]", e.message));
    sendStoreDailySalesReportIfDue("second", { force: false, reportMode: "closed_day" }).catch((e) => console.error("[SECOND STORE DAILY REPORT AUTO ERROR]", e.message));
  }, 30000);
  setInterval(() => {
    sendStoreDailySalesReportIfDue("trendyol", { force: false, reportMode: "closed_day" }).catch((e) => console.error("[TRENDYOL DAILY REPORT AUTO ERROR]", e.message));
    sendStoreDailySalesReportIfDue("second", { force: false, reportMode: "closed_day" }).catch((e) => console.error("[SECOND STORE DAILY REPORT AUTO ERROR]", e.message));
  }, 15 * 60 * 1000);

  // ===== النسخ الاحتياطي التلقائي (كل ساعة) =====
  setTimeout(() => {
    runDbBackupIfDue(false).catch((e) => console.error("[AUTO BACKUP ERROR]", e.message));
  }, 40000);
  setInterval(() => {
    runDbBackupIfDue(false).catch((e) => console.error("[AUTO BACKUP ERROR]", e.message));
  }, 60 * 60 * 1000);

  // ===== ملخص الرواتب المتوقعة (يوم 25) =====
  setTimeout(() => {
    sendMonthlyPayrollPreviewEmail(false, false).catch((e) => console.error("[PAYROLL PREVIEW AUTO ERROR]", e.message));
  }, 50000);
  setInterval(() => {
    sendMonthlyPayrollPreviewEmail(false, false).catch((e) => console.error("[PAYROLL PREVIEW AUTO ERROR]", e.message));
  }, 6 * 60 * 60 * 1000);

  // ===== تنبيه هبوط المبيعات (كل ساعة) =====
  setTimeout(() => {
    checkStoreSalesDropAlert("trendyol", false).catch((e) => console.error("[SALES DROP ALERT TRENDYOL ERROR]", e.message));
    checkStoreSalesDropAlert("second", false).catch((e) => console.error("[SALES DROP ALERT SECOND ERROR]", e.message));
  }, 60000);
  setInterval(() => {
    checkStoreSalesDropAlert("trendyol", false).catch((e) => console.error("[SALES DROP ALERT TRENDYOL ERROR]", e.message));
    checkStoreSalesDropAlert("second", false).catch((e) => console.error("[SALES DROP ALERT SECOND ERROR]", e.message));
  }, 60 * 60 * 1000);

  // ===== التقرير الموحد للمتجرين مجتمعَين (كل 15 دقيقة) =====
  setTimeout(() => {
    sendCombinedDailyReportIfDue({ force: false, reportMode: "closed_day" }).catch((e) => console.error("[COMBINED DAILY REPORT AUTO ERROR]", e.message));
  }, 35000);
  setInterval(() => {
    sendCombinedDailyReportIfDue({ force: false, reportMode: "closed_day" }).catch((e) => console.error("[COMBINED DAILY REPORT AUTO ERROR]", e.message));
  }, 15 * 60 * 1000);

  console.log("[JOBS] ✅ تم تشغيل جميع المهام المجدولة");
}

module.exports = { registerJobs, startBackgroundJobs };
