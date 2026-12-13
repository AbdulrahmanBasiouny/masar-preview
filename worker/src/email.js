// email.js — Resend email sending (owner-approved provider, 2026-12-12).
//
// Honest no-op until configured: without RESEND_API_KEY + EMAIL_FROM
// (verified-domain sender, set after SPF/DKIM/DMARC DNS) nothing is
// sent and callers get { sent: false, reason: "not_configured" } — the
// user flow never breaks and never claims an email was sent.
// EMAIL_MOCK=1 forces mock mode for local dev. The API key comes from
// env secrets only, never code/Git/chat. Sending failures return a
// result object instead of throwing into registration/lead flows.

export function emailConfigured(env = {}) {
  return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}

export async function sendEmail(env, { to, subject, html, text }, fetchImpl) {
  if (env.EMAIL_MOCK === "1") return { sent: false, mock: true };
  if (!emailConfigured(env)) return { sent: false, reason: "not_configured" };
  const fetchFn = fetchImpl || env.__fetch || globalThis.fetch;
  try {
    const res = await fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, html, text }),
    });
    if (!res.ok) return { sent: false, reason: "provider_error", status: res.status };
    const data = await res.json().catch(() => ({}));
    return { sent: true, id: data.id || null };
  } catch {
    return { sent: false, reason: "network_error" };
  }
}

export async function sendPasswordResetEmail(env, trainee, token, fetchImpl) {
  const base = String(env.SITE_BASE_URL || "").replace(/\/$/, "");
  const link = `${base}/forgot-password.html?token=${encodeURIComponent(token)}`;
  return sendEmail(env, {
    to: trainee.email,
    subject: "استعادة كلمة المرور — أكاديمية مسار",
    text: `مرحبًا ${trainee.name || ""}،\nلتعيين كلمة مرور جديدة افتح الرابط التالي (صالح لمدة ساعة):\n${link}\nإذا لم تطلب ذلك، تجاهل هذه الرسالة.`,
    html: `<div dir="rtl" lang="ar"><p>مرحبًا ${trainee.name || ""}،</p><p>لتعيين كلمة مرور جديدة افتح الرابط التالي (صالح لمدة ساعة):</p><p><a href="${link}">${link}</a></p><p>إذا لم تطلب ذلك، تجاهل هذه الرسالة.</p></div>`,
  }, fetchImpl);
}

export async function sendLeadNotification(env, lead, fetchImpl) {
  const to = env.LEAD_NOTIFY_EMAIL;
  if (!to) return { sent: false, reason: "not_configured" };
  const kind = lead.source === "corporate" ? "استفسار شركات"
    : lead.source === "contact" ? "استفسار تواصل" : "عميل محتمل";
  const lines = [
    `النوع: ${kind}`,
    `الرقم المرجعي: ${lead.reference}`,
    `الاسم: ${lead.name}`,
    `الجوال: ${lead.phone}`,
    `البريد: ${lead.email}`,
    `البرنامج: ${lead.program_slug || "—"}`,
    lead.notes ? `الرسالة: ${lead.notes}` : null,
  ].filter(Boolean);
  return sendEmail(env, {
    to,
    subject: `${kind} جديد — ${lead.reference}`,
    text: lines.join("\n"),
    html: `<div dir="rtl" lang="ar">${lines.map((l) => `<p>${l}</p>`).join("")}</div>`,
  }, fetchImpl);
}
