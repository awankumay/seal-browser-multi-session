import nodemailer from 'nodemailer';
import type { Logger } from '../logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async send(mail) {
      await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text });
    },
  };
}

/**
 * Development fallback without SMTP: the message (including its one-time link) goes to the
 * server log. Config refuses this in production, because a log reader could take over accounts.
 */
export function logMailer(logger: Logger): Mailer {
  return {
    async send(mail) {
      logger.warn({ to: mail.to, subject: mail.subject }, `SMTP_URL not set; mail not sent:\n${mail.text}`);
    },
  };
}

/** Test helper: keeps sent mail in memory. */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  /** The first link to PUBLIC_URL in the newest mail to that address. */
  lastLink(to: string): string | null {
    const m = [...this.sent].reverse().find((x) => x.to === to);
    return m?.text.match(/https?:\/\/\S+/)?.[0] ?? null;
  }
}
