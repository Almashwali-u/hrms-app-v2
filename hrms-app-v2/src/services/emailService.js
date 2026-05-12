"use strict";

const nodemailer = require("nodemailer");
const { SMTP_USER, SMTP_PASS, EMAIL_FROM } = require("../config");

const mailTransporter = nodemailer.createTransport({
  service: "gmail",
  auth: { user: SMTP_USER, pass: SMTP_PASS },
});

async function sendEmail({ to, subject, html }) {
  const recipients = Array.isArray(to) ? to.filter(Boolean) : [to].filter(Boolean);

  if (!SMTP_USER || !SMTP_PASS) {
    console.log(`[EMAIL DISABLED] No SMTP config | To: ${recipients.join(", ")} | Subject: ${subject}`);
    return { sent: false, reason: "missing_smtp_config" };
  }

  if (!recipients.length) return { sent: false, reason: "no_recipients" };

  try {
    await mailTransporter.sendMail({ from: EMAIL_FROM, to: recipients.join(","), subject, html });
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

module.exports = { sendEmail, sendEmailAsync };
