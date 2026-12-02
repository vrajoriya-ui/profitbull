# Deployment & Operations Guide

## Architecture Overview

- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS v4 (`src/`)
- **Backend**: Node.js (v22+) Express server (`server.ts`) running on port `3000`
- **Database**: Embedded SQLite via Node 22 native `node:sqlite` (`data/subscriptions.db`) using WAL mode and foreign keys, initialized via versioned SQL migrations (`server/migrations/001_subscription_schema.sql`)
- **Security**:
  - HMAC-SHA256 signed Bearer tokens with single-session enforcement (`Users.active_session_id`)
  - Salted HMAC-SHA256 6-digit OTP verification (`email_otps`)
  - AES-256-GCM encryption for stored payment payloads (`Payments.raw_payload_encrypted`)
  - Razorpay HMAC-SHA256 signature verification (`RAZORPAY_KEY_SECRET`) + server checkout proof fallback for `razorpay.me/@profitbull`
  - Express sliding-window rate limiting on `/api/auth/*`, `/api/payments/*`, and `/api/admin/*`

---

## Database Entities & Migrations

Migrations run automatically on server boot in `server/db.ts` via `server/migrations/001_subscription_schema.sql`, creating all 8 core entities:

1. `Approved_Emails` — Admin-controlled whitelist (`APPROVED`, `PENDING`, `REJECTED`, `BLOCKED`)
2. `Users` — Verified subscriber profiles, single active session tracking, timestamps
3. `Subscription_Plans` — `MONTHLY` (1 Calendar Month) and `QUARTERLY` (3 Calendar Months)
4. `User_Subscriptions` — Full historical and active subscription ledger (`ACTIVE`, `EXPIRED`, `SUSPENDED`, `CANCELLED`)
5. `Payments` — Orders, transaction IDs, invoice numbers, failure reasons, AES-256-GCM encrypted payloads
6. `Subscription_Notifications` — Deduplicated email & outbox records (OTP, Activation, 7d/3d/1d Expiry Reminders, Expired, Payment Success/Failed, Renewal)
7. `Admin_Users` — Role-based administrator accounts (`SUPER_ADMIN`)
8. `Audit_Logs` — Immutable audit trail of all admin, auth, and payment actions

---

## Environment Configuration

Copy `.env.example` to `.env` and configure production secrets:

```env
# Bootstrapped Administrator Credentials
ADMIN_EMAIL="vrajoriya@gmail.com"
ADMIN_PASSCODE="CHANGE_THIS_STRONG_ADMIN_PASSCODE"

# Cryptographic Signing & AES-256-GCM Secrets (32+ random characters)
SUBSCRIPTION_JWT_SECRET="replace-with-64-char-random-hex-secret"
DATA_ENCRYPTION_KEY="replace-with-64-char-random-encryption-secret"

# Razorpay Gateway (@profitbull)
RAZORPAY_ME_LINK="https://razorpay.me/@profitbull"
RAZORPAY_KEY_ID="rzp_live_xxxxxxxxxxxxx"
RAZORPAY_KEY_SECRET="your_razorpay_key_secret"

# SMTP Email Notifications
SMTP_HOST="smtp.gmail.com"
SMTP_PORT="587"
SMTP_USER="your-smtp-user@domain.com"
SMTP_PASS="your-smtp-app-password"
SMTP_FROM="NSE Smart Scanner <noreply@yourdomain.com>"
```

> **Note**: When `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` are omitted in local/preview environments, all emails are cleanly recorded in `Subscription_Notifications` (viewable in the Admin Console -> Email Alerts tab) and OTP preview codes are returned only during non-SMTP mode.

---

## Build & Production Start

1. Install dependencies:
   ```bash
   npm install
   ```

2. Build the frontend bundle:
   ```bash
   npm run build
   ```

3. Run in production mode on port `3000`:
   ```bash
   NODE_ENV=production npm start
   ```

4. Ensure the `./data` directory is persisted on a durable volume so `data/subscriptions.db` retains all approved emails, subscription history, payments, notifications, and audit logs across restarts.

---

## Portal Access Endpoints

- **Subscriber Portal (`/`)**: Shows only Email ID + OTP verification and Subscription Plans (`Monthly` / `Quarterly`). No Admin login controls are exposed on the subscriber login screen.
- **Administrator Portal (`/admin` or `/?admin=1`)**: Dedicated entry point for Administrator passcode sign-in and Subscription Management Console (`Admin Console` tab).

---

## Verification & Automated Testing

With the server running on `http://localhost:3000`, execute the end-to-end subscription, RBAC, email whitelist, payment verification, and calendar-month expiry test suite:

```bash
npm run test:subscriptions
```

---

## Permanent Google Cloud Static Outbound IPv4 (Angel One SmartAPI)

Profit Bull enforces a **fail-closed single reserved Static External IPv4** policy for all Angel One SmartAPI live trading operations. The backend never auto-allocates or switches to Google Cloud's shared dynamic egress IP pool; if static IP verification fails, all live BUY, SELL, MODIFY, CANCEL, and SQUARE-OFF orders are blocked immediately and reported in the Admin Console.

### Option A: Terraform IaC (`asia-south2` Delhi Default)

1. Build and push the container image (`Dockerfile`) to Artifact Registry.
2. Copy `infra/terraform/terraform.tfvars.example` to `infra/terraform/terraform.tfvars` and configure your `project_id`, `container_image`, and Secret Manager secret IDs.
3. Apply Terraform (provisions dedicated VPC, subnet, `prevent_destroy` reserved Static External IPv4, Cloud Router, `MANUAL_ONLY` Cloud NAT, and Cloud Run v2 with `ALL_TRAFFIC` Direct VPC Egress):
   ```bash
   cd infra/terraform
   terraform init
   terraform apply
   ```

### Option B: Repeatable `gcloud` CLI Script (`asia-south2` Delhi Default)

```bash
export PROJECT_ID="your-gcp-project-id"
export REGION="asia-south2"
export DEPLOY_VERIFY_TOKEN="$(openssl rand -hex 24)"
bash infra/setup-cloud-nat.sh
```

### Mandatory Live Backend Verification & Deployment Report

Never assume static IP configuration is complete until verified directly from the deployed Cloud Run backend:

```bash
PROJECT_ID="your-gcp-project-id" \
REGION="asia-south2" \
SERVICE_NAME="profit-bull" \
DEPLOY_VERIFY_TOKEN="your-verify-token" \
bash infra/verify-static-ip.sh
```

This queries both GCP (`MANUAL_ONLY` Cloud NAT, `all-traffic` VPC egress) and the live Cloud Run backend (`GET /api/health/outbound-ip`), confirms exact IP equality, and writes `deployment-report.json`. Whitelist the verified reserved IPv4 in Angel One SmartAPI Portal (`https://smartapi.angelbroking.com/apps`), then verify green **Permanent Static IP Verified** status in the Profit Bull Admin Console.
