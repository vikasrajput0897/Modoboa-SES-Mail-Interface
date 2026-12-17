# Modoboa & AWS SES Mail Dashboard & Domain Management Platform

A production-ready Next.js (App Router) control plane and webmail client that unifies **Modoboa** (inbound mail, Dovecot IMAPS, Postfix submission, mailbox/alias API v2) with **AWS SES v2** (Easy DKIM domain verification and outbound delivery).

## Core Architecture

- **Framework:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4
- **Database:** PostgreSQL via **Prisma ORM v7** (`prisma/schema.prisma`, `prisma.config.ts`, `lib/prisma.ts`, `db/audit.ts`, `@prisma/adapter-pg`)
- **Caching & Background Queues:** Redis (`ioredis` in `lib/redis.ts`) for IMAP folder/list caching, rate limiting (`lib/rate-limit.ts`), JWT logout revocation, and background DNS verification polling (`worker/dns-poller.ts`)
- **Service Clients:**
  - `lib/modoboa.ts` — Modoboa REST API v2 (`/api/v2/domains/`, `/api/v2/accounts/`, `/api/v2/aliases/`)
  - `lib/ses.ts` — AWS SES v2 (`CreateEmailIdentity`, `GetEmailIdentity`, `DeleteEmailIdentity`, `SendEmail`)
  - `lib/imap.ts` — `imapflow` + `mailparser` client for IMAPS port 993 (`INBOX`, `Sent`, `Drafts`, `Trash`, `Spam`, search, flags, attachments, `APPEND`)
  - `lib/mailer.ts` — Dual outbound sender (`SEND_MODE=postfix_relay` via Modoboa SMTP 587, or `SEND_MODE=ses_direct` via SES v2 Raw + IMAP `APPEND` to `Sent`)
  - `lib/crypto.ts` — AES-256-GCM credential vault (`ENCRYPTION_KEY`) and `scrypt` password hashing
  - `lib/sanitize.ts` — Server-side DOMPurify + JSDOM HTML sanitizer blocking remote tracking images by default (`data-blocked-src` + "Load images" toggle)

## Production Setup

1. Copy `.env.example` to `.env` and configure your real Modoboa API, IMAPS/SMTP, AWS SES, PostgreSQL, Redis, `ENCRYPTION_KEY`, and `AUTH_SECRET` values:

```bash
cp .env.example .env
```

2. Start PostgreSQL and Redis (or point `DATABASE_URL` / `REDIS_URL` to managed services):

```bash
docker compose up -d postgres redis
```

3. Install dependencies, generate the Prisma client, push/migrate the schema, and optionally seed an initial admin user:

```bash
npm install
npm run db:generate
npm run db:push
npm run db:seed
```

4. Build and start the production server and background DNS poller worker:

```bash
npm run build
npm run start
npm run worker:dns
```

Or run everything via Docker Compose:

```bash
docker compose up -d --build
```

Open `http://localhost:3000`. If no users exist yet in PostgreSQL, the UI presents a first-run administrator setup screen automatically.

## Verification & Testing

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
