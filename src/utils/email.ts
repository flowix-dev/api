import nodemailer from "nodemailer";

export interface SendPasswordResetEmailParams {
  to: string;
  resetToken: string;
  firstName: string;
}

export interface PasswordResetEmailHtmlParams {
  firstName: string;
  resetUrl: string;
}

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
}

export interface MailTransport {
  sendMail(message: MailMessage): Promise<unknown>;
}

let transportOverride: MailTransport | null = null;
let defaultTransport: MailTransport | null = null;

function getDefaultTransport(): MailTransport {
  if (!defaultTransport) {
    defaultTransport = nodemailer.createTransport({
      host: process.env.SMTP_HOST || "smtp.ethereal.email",
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === "true",
      auth: {
        user: process.env.SMTP_USER || "",
        pass: process.env.SMTP_PASS || "",
      },
    });
  }
  return defaultTransport;
}

export function setMailTransport(transport: MailTransport | null): void {
  transportOverride = transport;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildPasswordResetEmailHtml({
  firstName,
  resetUrl,
}: PasswordResetEmailHtmlParams): string {
  const safeFirstName = escapeHtml(firstName);
  const safeResetUrl = escapeHtml(resetUrl);
  return `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
        <h2>Password Reset</h2>
        <p>Hi ${safeFirstName},</p>
        <p>We received a request to reset your password. Click the button below to set a new password:</p>
        <a href="${safeResetUrl}" 
           style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: #fff; text-decoration: none; border-radius: 6px; margin: 16px 0;">
          Reset Password
        </a>
        <p style="color: #6b7280; font-size: 14px;">
          This link will expire in 1 hour. If you didn't request this, you can safely ignore this email.
        </p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">
          Flowix — ${new Date().getFullYear()}
        </p>
      </div>
    `;
}

export async function sendPasswordResetEmail({
  to,
  resetToken,
  firstName,
}: SendPasswordResetEmailParams): Promise<void> {
  const resetUrl = `${process.env.FRONTEND_URL || "http://localhost:3000"}/reset-password?token=${resetToken}`;
  const transport = transportOverride ?? getDefaultTransport();

  await transport.sendMail({
    from: `"Flowix" <${process.env.SMTP_FROM || "noreply@flowix.com"}>`,
    to,
    subject: "Password Reset Request",
    html: buildPasswordResetEmailHtml({ firstName, resetUrl }),
  });
}
