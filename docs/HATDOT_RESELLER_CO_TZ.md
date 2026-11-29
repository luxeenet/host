# HatDot — Reseller.co.tz API Integration Guide & Checklist

**Platform:** HatDot by Luxeenet  
**Registrar Provider:** Reseller.co.tz (`https://reseller.co.tz/api/v1`)  
**Alongside:** Spaceship External API (`https://spaceship.dev/api/v1`)

---

## 1. Architecture Overview

HatDot uses a **provider-independent domain registrar layer** (`packages/server/src/services/domain-providers/`):

- `DomainRegistrarProvider` (`types.ts`) — common contract for all registrars
- `SpaceshipProvider` (`spaceship-provider.ts`) — Spaceship API v1 adapter
- `ResellerCoTzProvider` (`reseller-co-tz-provider.ts`) — Reseller.co.tz API v1 adapter
- `DomainProviderResolver` (`resolver.ts`) — TLD-based routing & existing-domain provider lock
- `domain-reseller.ts` — unified `DomainRegistrarService` for search, pricing, checkout, SonicPesa verification, idempotent fulfillment, and sync/reconciliation

Customers use a single HatDot-branded dashboard (`/dashboard/domains/register`, `/dashboard/domains/manage`, `/dashboard/domains/[domain]`).

---

## 2. API Setup & IP Whitelisting

1. Log in to your **Reseller.co.tz** portal and generate your **Domain Reseller API Key**.
2. **IP Whitelisting (Mandatory):**
   - Reseller.co.tz rejects requests from non-whitelisted server IPs with `HTTP 403`.
   - In HatDot Admin (`/admin/domains` → **Registrar Providers**), HatDot displays **Outbound IP to Whitelist** (detected via `https://api.ipify.org`).
   - Add your HatDot server's public outbound IPv4 (and IPv6 if applicable) to the **API IP Whitelist** inside your Reseller.co.tz portal.
3. **Authentication Header:**
   - Every domain API call sends `X-API-KEY: <encrypted-key>` from the HatDot backend only (never from the browser).
   - Note: Do **not** use an SMS Bearer token (`Authorization: Bearer ...`) for domain endpoints.

---

## 3. Credentials & Environment Configuration

Credentials can be configured either via the Admin UI (`/admin/domains`, stored **AES-256-GCM encrypted** in `paas_platform_setting`) or via environment variables:

```env
RESELLER_CO_TZ_ENABLED=true
RESELLER_CO_TZ_API_KEY=your_reseller_co_tz_api_key
RESELLER_CO_TZ_BASE_URL=https://reseller.co.tz/api/v1
RESELLER_CO_TZ_DEFAULT_NS1=ns1.reseller.co.tz
RESELLER_CO_TZ_DEFAULT_NS2=ns2.reseller.co.tz
```

Use **Test Reseller.co.tz** in `/admin/domains` (`GET /domains?per_page=1`, zero cost) to verify both your `X-API-KEY` and server IP whitelist.

---

## 4. Supported Operations & Limitations

| Operation | Reseller.co.tz Endpoint | Notes |
| --- | --- | --- |
| Availability & Catalog Price | `POST /domains/check` | Returns `available`, `bookable`, `reserved`, `premium`, and TZS pricing |
| Register Domain | `POST /domains/register` | Non-idempotent; HatDot checks `GET /domains/{domain}` on timeout/5xx before failing |
| Renew Domain | `POST /domains/{domain}/renew` | Reads `GET /domains/{domain}` first; checks `POST /domains/{domain}/sync` on timeout |
| Transfer Domain | `POST /domains/{domain}/transfer` | Accepts `auth_code` (never logged or echoed) |
| Domain Info & Sync | `GET /domains/{domain}`, `POST /domains/{domain}/sync` | Non-billable status/expiry sync |
| Nameservers & Glue | `GET`/`POST /domains/{domain}/nameservers`, `/child-nameservers` | Supports 2–10 nameservers |
| DNS Records | `POST /domains/{domain}/dns/provision`, `GET /domains/{domain}/dns`, `POST/PUT/DELETE /domains/{domain}/dns/records` | Requires DNS addon provisioned first (auto-enabled on register or via **Enable Managed DNS** button) |
| WHOIS Contacts | `GET`/`POST /domains/{domain}/whois` | ISO 3166-1 alpha-2 country codes (`TZ`, `KE`, `ZA`, etc.) |
| Transfer Lock | `GET`/`PUT /domains/{domain}/lock` | Supported where extension allows |
| WHOIS Privacy | `GET`/`PUT /domains/{domain}/privacy` | **Known limitation:** `.tz` extensions do **not** support WHOIS privacy; HatDot automatically disables the toggle for `.tz` domains |
| EPP / Auth Code | `POST`/`PUT /domains/{domain}/epp-code` | Never stored or logged in plaintext |
| Auto-Renew Toggle | *Not exposed via Reseller.co.tz API* | Capability marked unsupported (`supportsAutoRenewToggle: false`) |

---

## 5. Supported TLDs & Provider Routing

- **Built-in Default Routing:** `.co.tz`, `.tz`, `.or.tz`, `.ac.tz`, `.go.tz`, `.ne.tz`, `.me.tz`, `.sc.tz`, `.tv.tz` route to `reseller_co_tz` automatically unless overridden by an exact TLD rule in `/admin/domains` → **Pricing & TLD Routing**.
- **Existing Domains:** Every `domain_order` and `customer_domain` stores its `provider` (`spaceship` or `reseller_co_tz`). Renewals and management operations always use the domain's stored provider and never silently switch registrars.

---

## 6. Payment Safety, Retries & Reconciliation

- Retail prices are always calculated server-side (supporting both `USD` wholesale from Spaceship and `TZS` wholesale from Reseller.co.tz).
- Registration/renewal/transfer **never** executes before SonicPesa payment verification (`verifyAndFulfillDomainOrderPayment` or `POST /api/webhooks/sonicpesa`).
- Atomic DB status claims (`pending_payment` / `payment_processing` / `paid` / `failed` → `registering`) prevent duplicate purchases from concurrent webhooks.
- Because `POST /domains/register` and `POST /domains/{domain}/renew` are **non-idempotent** at Reseller.co.tz, timeouts/5xx responses trigger a state check (`GET /domains/{domain}` or `POST /domains/{domain}/sync`) before marking failure.
- Background synchronization & reconciliation (`runDomainSyncAndReconciliation`) refreshes status/expiry and compares Reseller.co.tz portfolio records against HatDot's database.

---

## 7. Implementation & Verification Checklist

- [x] Inspect Spaceship integration & official Reseller.co.tz API v1 docs (`https://reseller.co.tz/api-docs`)
- [x] Non-destructive additive DB migration (`0209_hatdot_multi_registrar_reseller_co_tz.sql`)
- [x] `DomainRegistrarProvider` interface, `SpaceshipProvider`, `ResellerCoTzProvider`, `DomainProviderResolver`
- [x] AES-256-GCM encrypted Reseller.co.tz `X-API-KEY` settings + outbound IP hint
- [x] Timeout-safe registration/renewal + atomic webhook fulfillment
- [x] Admin UI (`/admin/domains`) & capability-aware Customer UI (`/dashboard/domains/[domain]`)
- [x] Automated unit & mocked provider tests (`__test__/domains/domain-reseller.test.ts` & `__test__/domains/reseller-co-tz.test.ts`)
- [x] TypeScript typecheck (`tsc --noEmit`) and production build verification

