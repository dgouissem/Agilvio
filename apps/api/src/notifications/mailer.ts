import { Inject, Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import type { AppConfig } from '../config.js';
import { APP_CONFIG } from '../tokens.js';

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one email. Tests replace it with a fake that keeps what it was given. */
export interface Mailer {
  send(email: Email): Promise<void>;
}

/** Any standard SMTP server (Mailpit locally). */
@Injectable()
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD ?? '' } : undefined,
    });
  }

  async send(email: Email) {
    await this.transport.sendMail({ from: this.config.MAIL_FROM, ...email });
  }
}
