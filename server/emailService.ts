import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { getDb } from './db';

export type NotificationType =
  | 'ACTIVATED'
  | 'EXPIRING_7D'
  | 'EXPIRING_3D'
  | 'EXPIRING_1D'
  | 'EXPIRED'
  | 'PAYMENT_SUCCESS'
  | 'PAYMENT_FAILED'
  | 'RENEWED'
  | 'OTP';

interface SendNotificationInput {
  userId?: string | null;
  email: string;
  subscriptionId?: string | null;
  type: NotificationType;
  subject: string;
  body: string;
  dedupKey?: string;
}

class EmailService {
  private getTransporter() {
    const host = process.env.SMTP_HOST;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const port = Number(process.env.SMTP_PORT || 587);
    if (!host || !user || !pass) {
      return null;
    }
    return nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
  }

  public isSmtpConfigured(): boolean {
    return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  }

  public async sendNotification(input: SendNotificationInput): Promise<{
    recorded: boolean;
    channel: 'SMTP' | 'OUTBOX_LOG';
    deliveryStatus: 'SENT' | 'LOGGED' | 'FAILED';
  }> {
    const db = getDb();
    const cleanEmail = input.email.trim().toLowerCase();

    // Prevent duplicate automated reminder / lifecycle emails
    if (input.dedupKey) {
      const existing = db
        .prepare('SELECT id FROM Subscription_Notifications WHERE dedup_key = ?')
        .get(input.dedupKey) as { id: string } | undefined;
      if (existing) {
        return { recorded: false, channel: 'OUTBOX_LOG', deliveryStatus: 'LOGGED' };
      }
    }

    const transporter = this.getTransporter();
    let channel: 'SMTP' | 'OUTBOX_LOG' = 'OUTBOX_LOG';
    let deliveryStatus: 'SENT' | 'LOGGED' | 'FAILED' = 'LOGGED';
    let errorMessage: string | null = null;

    if (transporter) {
      channel = 'SMTP';
      try {
        await transporter.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to: cleanEmail,
          subject: input.subject,
          text: input.body,
        });
        deliveryStatus = 'SENT';
      } catch (err: any) {
        deliveryStatus = 'FAILED';
        errorMessage = err?.message || 'SMTP delivery failed';
        console.error(`[EmailService] Failed sending ${input.type} to ${cleanEmail}:`, errorMessage);
      }
    }

    const id = `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const sentAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO Subscription_Notifications
       (id, user_id, email, subscription_id, notification_type, subject, body, channel, delivery_status, error_message, dedup_key, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.userId || null,
      cleanEmail,
      input.subscriptionId || null,
      input.type,
      input.subject,
      input.body,
      channel,
      deliveryStatus,
      errorMessage,
      input.dedupKey || null,
      sentAt
    );

    return { recorded: true, channel, deliveryStatus };
  }

  public async sendOtpEmail(email: string, otp: string) {
    return this.sendNotification({
      email,
      type: 'OTP',
      subject: 'NSE Smart Scanner — Your Email Verification OTP',
      body: `Your one-time verification code is ${otp}. It expires in 10 minutes. Never share this code with anyone.`,
    });
  }

  public async sendActivationEmail(params: {
    userId: string;
    email: string;
    subscriptionId: string;
    planName: string;
    startDate: string;
    expiryDate: string;
    transactionId: string;
    isRenewal: boolean;
  }) {
    const type: NotificationType = params.isRenewal ? 'RENEWED' : 'ACTIVATED';
    const actionLabel = params.isRenewal ? 'Renewed' : 'Activated';
    return this.sendNotification({
      userId: params.userId,
      email: params.email,
      subscriptionId: params.subscriptionId,
      type,
      subject: `NSE Smart Scanner — Subscription ${actionLabel} (${params.planName})`,
      body: [
        `Your ${params.planName} has been ${actionLabel.toLowerCase()} successfully.`,
        `Start Date: ${params.startDate.slice(0, 10)}`,
        `Expiry Date: ${params.expiryDate.slice(0, 10)}`,
        `Transaction ID: ${params.transactionId}`,
        `Thank you for subscribing to NSE Smart Intraday Scanner.`,
      ].join('\n'),
      dedupKey: `${type}:${params.subscriptionId}:${params.expiryDate}`,
    });
  }

  public async sendPaymentReceiptEmail(params: {
    userId: string;
    email: string;
    planName: string;
    amountInr: number;
    transactionId: string;
    invoiceNumber: string;
    success: boolean;
    reason?: string;
  }) {
    const type: NotificationType = params.success ? 'PAYMENT_SUCCESS' : 'PAYMENT_FAILED';
    return this.sendNotification({
      userId: params.userId,
      email: params.email,
      type,
      subject: params.success
        ? `Payment Successful — Invoice ${params.invoiceNumber} (₹${params.amountInr})`
        : `Payment Failed — ${params.planName}`,
      body: params.success
        ? `Payment of ₹${params.amountInr} for ${params.planName} succeeded.\nInvoice: ${params.invoiceNumber}\nTransaction ID: ${params.transactionId}`
        : `Payment of ₹${params.amountInr} for ${params.planName} failed (${params.reason || 'Verification failed'}). No subscription was activated.`,
      dedupKey: `${type}:${params.invoiceNumber}:${params.transactionId || 'none'}`,
    });
  }

  public async sendExpiryAlertEmail(params: {
    userId: string;
    email: string;
    subscriptionId: string;
    planName: string;
    expiryDate: string;
    alertType: 'EXPIRING_7D' | 'EXPIRING_3D' | 'EXPIRING_1D' | 'EXPIRED';
  }) {
    const map: Record<typeof params.alertType, { subject: string; line: string }> = {
      EXPIRING_7D: {
        subject: `Reminder: Your ${params.planName} expires in 7 days`,
        line: `Your ${params.planName} will expire in 7 days on ${params.expiryDate.slice(0, 10)}. Renew early to avoid interruption.`,
      },
      EXPIRING_3D: {
        subject: `Urgent: Your ${params.planName} expires in 3 days`,
        line: `Your ${params.planName} expires in 3 days on ${params.expiryDate.slice(0, 10)}. Please renew via razorpay.me/@profitbull.`,
      },
      EXPIRING_1D: {
        subject: `Final Notice: Your ${params.planName} expires tomorrow`,
        line: `Your ${params.planName} expires tomorrow (${params.expiryDate.slice(0, 10)}). Renew today to keep terminal access.`,
      },
      EXPIRED: {
        subject: `Expired: Your ${params.planName} has ended`,
        line: `Your ${params.planName} expired on ${params.expiryDate.slice(0, 10)}. Access is now restricted to the Renewal page until renewed.`,
      },
    };

    const msg = map[params.alertType];
    return this.sendNotification({
      userId: params.userId,
      email: params.email,
      subscriptionId: params.subscriptionId,
      type: params.alertType,
      subject: msg.subject,
      body: msg.line,
      dedupKey: `${params.alertType}:${params.subscriptionId}:${params.expiryDate.slice(0, 10)}`,
    });
  }
}

export const emailService = new EmailService();
