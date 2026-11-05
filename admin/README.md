# WigoMarket Admin Portal

React 19 + TypeScript + Vite, styled with Tailwind v4 and shadcn/ui (Radix, Nova preset).

## Run it

```bash
npm install
cp .env.example .env.local   # optional
npm run dev                  # http://localhost:5173
```

Start the backend from the repo root as usual (it listens on `PORT` from the root `.env`). In dev the
Vite server proxies `/api` to it, so requests are same-origin and the refresh cookie works.

Sign in with an account that has the `admin` role. After login the portal switches the
account's active role to `admin` (`PUT /api/user/change-role`), because every
`/api/admin/*` route requires it.

## Env

| Variable              | Purpose                                                                  |
| --------------------- | ------------------------------------------------------------------------ |
| `VITE_API_URL`        | API base URL for production builds. Leave empty in dev to use the proxy. |
| `VITE_DEV_API_TARGET` | Where the dev proxy forwards `/api` (default: `PORT` from the repo-root `.env`, else 5001). |

## Sections

| Page              | Route          | What admins do there                                                       |
| ----------------- | -------------- | -------------------------------------------------------------------------- |
| Overview          | `/`            | Work queues and platform counts                                            |
| Verification      | `/verification`| Queue counts; check payout bank accounts with the bank and verify them     |
| Users             | `/users/:id`   | Roles, status, delete (anonymise); links to orders, wallet, ledger         |
| Stores            | `/stores/:id`  | Approve/suspend, owner NIN, product and order counts                       |
| Orders            | `/orders/:id`  | Status override, message the buyer, scoped by store or buyer               |
| Dispatch riders   | `/dispatch`    | Verify documents, approve/reject/suspend                                   |
| Products          | `/products`    | Take a listing down (seller can't undo) or restore it                      |
| Categories        | `/categories`  | Create/edit/delete (refused while it has products or subcategories)        |
| Reviews           | `/reviews`     | Hide/restore product reviews and rider ratings; see reports                |
| Wallets           | `/wallets/:id` | Status, limits, bank accounts, reconcile, manual credit/debit              |
| Withdrawals       | `/withdrawals` | Approve/reject, history by status, re-check in-transit payouts             |
| Refund requests   | `/refunds`     | Decide escalations, resolve provider outcomes                              |
| Ledger            | `/ledger`      | Browse transactions, reverse internal ones, download the VAT report       |
| Wallet drift      | `/drifts`      | Wallets whose balance doesn't match the ledger; investigate and close      |
| Bill payments     | `/bill-payments` | Airtime/data/power/TV purchases                                          |
| Support requests  | `/support`     | Reply and set status                                                       |
| Audit log / App logs | `/audit-logs`, `/app-logs` | Who did what; server logs                                   |

List filters and the open side panel live in the URL query string, so filtered views
survive reloads and can be shared.

## Layout

```
src/
  auth/               AuthProvider (login, logout, session restore), RequireAuth guard
  lib/api.ts          fetch wrapper: bearer token, refresh-on-401, ApiError
  lib/session.ts      token storage (sessionStorage)
  lib/format.ts       money/date/name formatting
  hooks/              useListParams (URL filters), useAdminMutation (toasts + cache), useConfirm
  components/ui/      shadcn components; add more with `npx shadcn@latest add <name>`
  components/common/  page header, filters, pagination, status badge, confirm dialog
  components/layout/  sidebar shell + nav config (nav.ts)
  pages/              one folder per section
  types/              response types mirroring the backend controllers
```

Every write goes through a confirm dialog (with a reason field where the backend
records one) and refreshes the affected lists when it succeeds.
