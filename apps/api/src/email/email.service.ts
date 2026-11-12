import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Sends plain transactional email over SMTP (Mailpit in dev, test and CI).
 * Bodies can hold a one-time link token, so they are never logged: failures log the subject and an error code only.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    const production = config.get<string>('NODE_ENV') === 'production';
    const host = config.get<string>('SMTP_HOST') ?? (production ? undefined : 'localhost');
    const from =
      config.get<string>('EMAIL_FROM') ?? (production ? undefined : 'UPI Gateway <no-reply@upi-gateway.local>');
    if (!host || !from) throw new Error('SMTP_HOST and EMAIL_FROM must be set in production.');

    const user = config.get<string>('SMTP_USER');
    const pass = config.get<string>('SMTP_PASS');
    this.from = from;
    this.transport = createTransport({
      host,
      port: Number(config.get('SMTP_PORT') ?? 1025),
      secure: config.get<string>('SMTP_SECURE') === 'true',
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  /** Returns false (and logs) when sending fails, so a mail outage never breaks signup or a request. */
  async send(email: OutgoingEmail): Promise<boolean> {
    try {
      await this.transport.sendMail({ from: this.from, ...email });
      return true;
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'unknown';
      this.logger.error(`Could not send email "${email.subject}" (${code}).`);
      return false;
    }
  }
}
