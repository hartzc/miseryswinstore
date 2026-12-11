import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env.js";

export type Mail = { to: string; subject: string; html: string; text: string };

/**
 * Como os e-mails saem:
 * - smtp: envia de verdade (Gmail, Brevo, Resend, Outlook... qualquer SMTP)
 * - preview: sem SMTP configurado, salva o HTML em tmp/emails para você abrir no navegador
 * - memory: nos testes, guarda em `outbox`
 */
export const mailer: { mode: "smtp" | "preview" | "memory"; outbox: Mail[] } = {
  mode: env.NODE_ENV === "test" ? "memory" : env.SMTP_HOST ? "smtp" : "preview",
  outbox: [],
};

let transport: Transporter | null = null;
function smtp() {
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465, // 465 = TLS direto; 587 = STARTTLS
    requireTLS: env.SMTP_PORT !== 465, // nunca manda senha/dados sem criptografia
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return transport;
}

export async function sendMail(mail: Mail) {
  if (mailer.mode === "memory") {
    mailer.outbox.push(mail);
    return;
  }
  if (mailer.mode === "preview") {
    const dir = path.resolve("tmp", "emails");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.html`);
    await writeFile(file, `<!-- para: ${mail.to} | assunto: ${mail.subject} -->\n${mail.html}`);
    console.log(`E-mail (pré-visualização) para ${mail.to}: ${file}`);
    return;
  }
  await smtp().sendMail({ from: env.MAIL_FROM, ...mail });
}
