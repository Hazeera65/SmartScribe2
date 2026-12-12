import fs from "node:fs";
import path from "node:path";

/**
 * Sends account email (verification and password reset).
 *
 * - SMTP_HOST configured: sends through that SMTP server (nodemailer).
 * - MAIL_OUTBOX_DIR configured: writes each message to a file there. This is for
 *   local testing only; the messages contain one-time links.
 * - Neither: throws. Links are never printed to logs.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export async function sendMail(message: MailMessage): Promise<void> {
  const outbox = process.env.MAIL_OUTBOX_DIR;
  if (outbox) {
    fs.mkdirSync(outbox, { recursive: true });
    const file = path.join(outbox, `${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...message, sentAt: new Date().toISOString() }, null, 2));
    return;
  }
  const host = process.env.SMTP_HOST;
  if (host) {
    const nodemailer = await import("nodemailer");
    const transport = nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: Number(process.env.SMTP_PORT ?? 587) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    });
    await transport.sendMail({
      from: process.env.MAIL_FROM ?? "SmartScribe <no-reply@localhost>",
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    return;
  }
  throw new Error("Email is not configured. Set SMTP_HOST (or MAIL_OUTBOX_DIR for local testing).");
}

export function appUrl(): string {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}
