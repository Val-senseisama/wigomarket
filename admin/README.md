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

| Page              | Route          | Backend                                                         |
| ----------------- | -------------- | --------------------------------------------------------------- |
| Overview          | `/`            | `GET /api/admin/overview`                                       |
| Users             | `/users`, `/users/:id` | `/api/admin/users` (+ `/roles`, `/status`)              |
| Stores            | `/stores`, `/stores/:id` | `/api/admin/stores` (+ `/:id`, `/status`)             |
| Orders            | `/orders`, `/orders/:id` | `/api/admin/orders` (`?store=`, `?buyer=`), `PUT /api/order/:id/status`, `/contact` |
| Dispatch riders   | `/dispatch`    | `/api/admin/dispatch-profiles` (+ `/:id`; approve, reject, suspend, verify docs) |
| Wallets           | `/wallets`     | `/api/admin/wallets` (+ `/status`, `/limits`)                   |
| Withdrawals       | `/withdrawals` | `/api/admin/withdrawals/pending`, `/stats`, `/:id/process`      |
| Refund requests   | `/refunds`     | `/api/admin/refund-requests` (+ `/decision`, `/resolve`)        |
| Ledger            | `/ledger`      | `/api/admin/transactions` (+ `/:transactionId`), read-only      |
| Support requests  | `/support`     | `/api/admin/support-requests`                                   |
| Audit log         | `/audit-logs`  | `/api/admin/audit-logs`, `/summary`                             |
| App logs          | `/app-logs`    | `/api/admin/app-logs`                                           |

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
