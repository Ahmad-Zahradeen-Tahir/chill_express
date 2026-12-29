# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

Requires Node 24 and PostgreSQL 14+. Settings live in `.env.local` (copy `.env.example`).

```bash
npm run dev                                      # dev server on :3000
npm run typecheck
npm run lint
npm run build                                    # standalone production build; `npm start` serves it
npm run demo:setup                               # migrate + seed (seed is a no-op if branches exist)
npm run db:generate                              # new migration after editing src/server/db/schema
npm run db:migrate
npm run db:reseed                                # WIPES ALL DATA, then reseeds

npm test                                         # all unit tests (Vitest, no database needed)
npx vitest run tests/unit/pricing.test.ts        # one file
npx vitest run -t "part of test name"            # by name

npm run test:e2e                                 # Playwright; see below
npx playwright test tests/e2e/security.spec.ts   # one file
npx playwright test -g "part of test name"       # by name
```

E2E tests need the app already running on :3000 with seeded data and `PAYMENTS_DRIVER=dev-sim`. They run serially and write to the local database (orders, staff accounts, menu changes).

For local payments use `PAYMENTS_DRIVER=dev-sim` with any non-empty `DEV_SIM_SECRET`. A production build also needs `ALLOW_SIMULATED_PAYMENTS=true`, which must never be set on the live server. Demo accounts and their password are in `README.md`.

`drizzle.config.ts` and the `db:*` / `reconcile` scripts always read `.env.local`. Only `scripts/start-prod.sh` honours `ENV_FILE`.

## Architecture

One Next.js App Router app over one PostgreSQL database (Drizzle), with three interfaces: customer site (`src/app/(customer)`), staff portal (`src/app/staff`) and CEO dashboard (`src/app/admin`). The UI calls server actions in `src/app/actions`; `src/app/api` holds routes for auth, Paystack, cron, report downloads, uploads and new-order polling. Both are thin wrappers: business rules belong in `src/server/services`.

### Money and pricing
- All amounts are integer kobo (`src/lib/money.ts`).
- Clients send only product ids, option ids and quantities. `services/pricing-core.ts` (pure, unit tested) computes every price; prices in the browser cart are display only.
- `order_item` snapshots names, options and prices. When an order is modified, untouched lines keep their snapshot price and new lines use the live catalog.

### Payments (`services/payments.ts`)
- `confirmPayment()` is the only place a payment becomes `SUCCESS`. The browser callback, webhook, cron reconciliation and staff re-check all use it. It always re-verifies with the provider and requires the exact amount in NGN.
- It must stay idempotent: the callback and webhook race for the same payment, and a conditional update decides the winner.
- The webhook acknowledges even when processing fails, and ignores duplicate deliveries. Reconciliation is what recovers missed payments, and it only looks at `INITIALIZED` rows.
- Paystack and the simulator implement the same `PaymentProvider` interface (`src/server/paystack/provider.ts`).

### Order lifecycle
`AWAITING_PAYMENT → PENDING_APPROVAL → CONFIRMED → PREPARING → READY_FOR_PICKUP | OUT_FOR_DELIVERY → COMPLETED`

- `services/order-state.ts` defines the legal transitions and staff actions. Only `performStaffAction` checks them with `canTransition`; `payments.ts`, `modifyOrder` and `withdrawModification` set statuses directly, so keep them in step with that table.
- Status updates are conditional on the status that was read, so concurrent staff actions fail instead of overwriting each other. Each change also writes `order_status_history`.
- A modification that raises the total stores the proposed order in `order_modification.after` and holds the order in `AWAITING_ADDITIONAL_PAYMENT`, with the earlier status in `statusBeforeHold`. It is applied when the extra payment is verified. Same or lower totals apply immediately.
- By design there is no reject, cancel or refund. Duplicate or unmatched payments raise a staff alert for manual handling.
- Unpaid orders never appear to staff (`STAFF_VISIBLE_STATUSES`). They expire after 60 minutes, but a late verified payment still releases them.

### Authorization
- Every staff action or route must call `requirePermission(permission, { branchId })` from `src/server/auth/guard.ts`; pages use `requireStaffPage`. The admin layout only checks that the user is staff, so each admin page must check its own permission.
- Permissions are role defaults in `auth/permissions.ts` plus per-user overrides. The `role_permission` table is only a mirror for reporting. `branchIds === null` means all branches (central manager and CEO).
- Staff queries must be scoped to the user's branches (`staffOrderWhere`, `analyticsScope`).
- Guests reach an order through a hashed tracking token, a lookup cookie (reference + phone) or their account; see `services/tracking.ts`.

### Cross-cutting
- `audit()`, `notifyStaff()` and `messageCustomer()` take the transaction, so call them inside the one that makes the change.
- Staff notifications target a permission and branch, not individual users. Customer email and WhatsApp have no provider: messages are recorded as `NOT_CONFIGURED`, and the UI must not claim they were sent.
- Live updates are polling (`AutoRefresh`, `NewOrderPopups`), not websockets.
- Business days and opening hours use Africa/Lagos (UTC+1, no DST), not server time.
- Sales figures count verified payments by `verified_at`; order counts use `created_at`. Seeded orders have `is_demo = true` and can be excluded.
- Business details not yet supplied (branch addresses, hours, email, some photos) are deliberately blank or placeholders. Don't invent them.
