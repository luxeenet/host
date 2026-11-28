# HatDot VPS Hosting — Architecture & Implementation Reference

**Platform:** HatDot by Luxeenet  
**Product Module:** HatDot VPS Hosting  
**Initial Infrastructure Provider:** Spaceship (Manually Provisioned)  
**Status:** Active Implementation  

---

## 1. Architecture Overview

HatDot VPS Hosting is an independent, multi-tenant product module inside HatDot, logically and operationally isolated from HatDot's existing managed application hosting (Docker Swarm, GitHub builds, Traefik app routing, and deployment queues).

- **Frontend:** Next.js Pages Router (`apps/dokploy/pages/dashboard/vps/*` for customers, `apps/dokploy/pages/admin/vps/*` for administrators), using existing Shadcn UI + Tailwind CSS theme tokens (full Light & Dark mode support).
- **Backend API:** tRPC routers (`vps` for customers, `vpsAdmin` for platform administrators) registered in `apps/dokploy/server/api/root.ts`, plus Next.js webhook/API endpoints (`/api/webhooks/sonicpesa`, `/api/vps/metrics/ingest`).
- **Database:** PostgreSQL with Drizzle ORM (`packages/server/src/db/schema/vps.ts`), migrated via `apps/dokploy/drizzle/0206_hatdot_vps_hosting.sql`.
- **Credential Security:** AES-256-GCM envelope encryption (`packages/server/src/services/vps-credential-crypto.ts`), SHA-256 hashed single-use reveal tokens with 10-minute TTL, atomic consumption, `Cache-Control: no-store`, and zero plaintext storage.
- **Payments:** Reuses HatDot's existing `PaymentProvider` & `SonicPesaService` (`packages/server/src/services/sonicpesa.ts`) with server-side verification and idempotency keys.

---

## 2. Database Schema

All VPS tables use the `vps_` prefix to avoid any collision with existing `paas_` or Dokploy tables:

- `vps_plan`: Package catalog (CPU, RAM, NVMe/SSD storage, bandwidth, network speed, multi-cycle pricing: monthly, quarterly, semiannual, annual, setup fee, renewal price, visibility, restrictions).
- `vps_plan_os`: Administrator-approved operating systems per package.
- `vps_order`: Customer VPS orders with idempotency keys, payment tracking, and strict state machine (`pending_payment` → `payment_processing` → `paid` → `pending_provisioning` → `provisioning` → `active` / `failed_provisioning` / `suspended` / `expired` / `cancellation_requested` / `cancelled` / `refunded`).
- `vps_infrastructure`: Manually purchased Spaceship servers registered by admins, including 10-point security verification checklist, provider cost (admin-only), IPv4/IPv6, SSH port, and availability state (`unassigned`, `reserved`, `assigned`, `maintenance`, `archived`).
- `vps_instance`: Assigned customer VPS instances with unique `HD-VPS-XXXX` identifier, linked to `organizationId`, `userId`, `orderId`, `infrastructureId`, and `planId`.
- `vps_subscription`: Billing lifecycle (`active` → `past_due` → `grace_period` → `suspended` → `termination_review` → `terminated` / `cancelled`).
- `vps_credential`: AES-256-GCM encrypted root credentials, key version, single-use reveal token hash, expiry, atomic consumption tracking, and rotation state.
- `vps_ssh_key`: Customer SSH public keys (validated format; private keys strictly rejected).
- `vps_operation`: Background/admin-assisted operations (`restart`, `shutdown`, `power_on`, `reinstall`, `backup`, `restore`, `credential_rotate`, `suspend`, `reactivate`) with idempotency keys and status tracking.
- `vps_backup`: Backup records, retention, encryption flag, size, and restore history.
- `vps_monitoring_metric`: Authenticated monitoring metrics (CPU, RAM, disk, network, uptime, power state).
- `vps_audit_log`: Immutable audit trail for all sensitive actions (never logs passwords or keys).
- `vps_setting`: Configurable grace period, suspension policy, terms of service, and currency defaults.

---

## 3. Authorization Rules

- **Customer (`protectedProcedure`):** Every query and mutation enforces `organizationId = ctx.session.activeOrganizationId` (and `userId` where applicable). Customer A can never read, operate on, or reveal credentials for Customer B's VPS or orders (IDOR protection).
- **Platform Administrator (`platformAdminProcedure`):** Requires `ctx.user.isPlatformAdmin === true`. Controls package catalog, inventory registration, security checklist verification, transactional VPS assignment, credential registration/rotation, admin-assisted operations, financial overview, and audit logs.
- **Provider Costs & Internal Notes:** Stripped from all customer-facing API responses.

---

## 4. VPS Order & Manual Provisioning Workflow

1. **Order Creation:** Customer selects package, OS, location, and billing cycle, accepts terms, and initiates payment (SonicPesa / M-Pesa / Tigo Pesa / Airtel Money / Halopesa / Manual).
2. **Server-Side Payment Verification:** Webhook (`/api/webhooks/sonicpesa`) or server-side `verifyOrderPayment` confirms payment idempotently and moves order to `paid` → `pending_provisioning`.
3. **Manual Purchase:** Admin purchases VPS on Spaceship.
4. **Infrastructure Registration:** Admin registers server details in `Admin → VPS Inventory` and stores encrypted initial root credentials.
5. **10-Point Security Checklist:** Admin confirms accessibility, OS, updates, root auth, firewall, SSH, specs, backup policy, credentials, and handover readiness.
6. **Transactional Assignment:** Admin assigns verified VPS to the paid order inside a database transaction (`db.transaction`), generating `HD-VPS-XXXX`, creating `vps_instance` and `vps_subscription`, marking order `active`, logging audit event, and notifying the customer.

---

## 5. Credential Security Model

- **At Rest:** Root passwords encrypted with AES-256-GCM (`enc:vps:v1:...`) using `ENCRYPTION_KEY` / `BETTER_AUTH_SECRET` outside PostgreSQL.
- **One-Time Reveal:** Customer requests a short-lived (10-minute) single-use reveal token. Token is stored as a SHA-256 hash. Consuming the token atomically marks `revealConsumedAt` and decrypts the password once. Responses set `Cache-Control: no-store`.
- **Rotation:** Customers can request credential rotation; admins can rotate credentials and issue a new one-time reveal token, invalidating all previous tokens.

---

## 6. Operations Model (Automated vs. Admin-Assisted)

Because Spaceship servers are initially provisioned manually without an automated hypervisor API:
- **Automated in HatDot:** Order & payment verification, subscription lifecycle & grace period transitions, credential encryption/one-time reveal, SSH key validation, audit logging, and authenticated agent metric ingestion.
- **Administrator-Assisted:** Power operations (`restart`, `shutdown`, `power_on`), `reinstall` (requires 2-step destructive confirmation), `backup` / `restore`, and `credential_rotate` create tracked `vps_operation` records queued for administrator execution and completion/failure reporting.

---

## 7. Implementation Checklist

- [x] Architecture & persistent documentation (`docs/HATDOT_VPS_HOSTING.md`)
- [x] Database schema (`packages/server/src/db/schema/vps.ts`) & migration (`0206_hatdot_vps_hosting.sql`)
- [x] Credential crypto, audit, provisioning, operations, and billing services
- [x] Customer & Admin tRPC routers + SonicPesa webhook integration
- [x] Customer VPS UI (`/dashboard/vps/*`) & Admin VPS UI (`/admin/vps/*`)
- [x] Navigation integration (`side.tsx` & `admin-layout.tsx`)
- [x] Automated unit, security (IDOR, replay, encryption), billing, and integration tests
- [x] TypeScript check, lint, and production build verification

