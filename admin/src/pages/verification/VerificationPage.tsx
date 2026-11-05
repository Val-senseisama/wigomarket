import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { TableState } from '@/components/common/TableState'
import { BankAccountVerify, NameCheckBadge } from '@/components/finance/BankAccountVerify'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatCount, formatMoney, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import type { BankAccountRow, Pagination, VerificationSummary } from '@/types/admin'

function QueueCard({ to, label, count, hint }: { to: string; label: string; count: number; hint?: string }) {
  return (
    <Link to={to} className="flex items-center justify-between gap-4 rounded-lg border bg-card p-4 transition-colors hover:bg-muted/50">
      <div>
        <div className="text-sm text-muted-foreground">{label}</div>
        <div className={count > 0 ? 'text-2xl font-semibold tabular-nums' : 'text-2xl font-semibold text-muted-foreground tabular-nums'}>
          {formatCount(count)}
        </div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      <ChevronRight className="size-4 text-muted-foreground" />
    </Link>
  )
}

export default function VerificationPage() {
  const { get, set, page, setPage } = useListParams()
  const verified = get('verified') || 'false'
  const search = get('search')
  const selectedKey = get('account') // `${walletId}:${accountId}`

  const summary = useQuery({
    queryKey: ['admin', 'verifications'],
    queryFn: () => api<{ data: VerificationSummary }>('/api/admin/verifications').then((r) => r.data),
  }).data

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'bank-accounts', { verified, search, page }],
    queryFn: () =>
      api<{ data: { accounts: BankAccountRow[]; pagination: Pagination } }>(
        `/api/admin/bank-accounts${qs({ verified: verified === 'all' ? '' : verified, search, page, limit: 20 })}`,
      ).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const rows = data?.accounts ?? []
  const selected = rows.find((r) => `${r.walletId}:${r.account._id}` === selectedKey) ?? null

  return (
    <>
      <PageHeader title="Verification" description="Everything waiting for an admin to check: accounts, shops, riders and payout bank accounts." />
      {summary && (
        <div className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <QueueCard to="/stores?status=pending" label="Stores awaiting approval" count={summary.stores.pending} hint="Check the owner's NIN on the store page" />
          <QueueCard
            to="/dispatch?status=pending"
            label="Riders ready for review"
            count={summary.riders.ready}
            hint={`${formatCount(summary.riders.incomplete)} still onboarding · ${formatCount(summary.riders.unverifiedDocuments)} with unverified documents`}
          />
          <QueueCard to="/users?status=pending" label="Accounts not yet verified" count={summary.users.pending} hint="Haven't confirmed their email" />
          <QueueCard
            to="/withdrawals"
            label="Withdrawals to unverified accounts"
            count={summary.bankAccounts.withdrawalsAwaitingToUnverified}
            hint={`${formatCount(summary.bankAccounts.unverified)} of ${formatCount(summary.bankAccounts.total)} bank accounts unverified`}
          />
        </div>
      )}

      <h3 className="mb-3 text-lg font-semibold">Payout bank accounts</h3>
      <FilterBar>
        <SearchInput value={search} onChange={(v) => set('search', v)} placeholder="Owner, account number or name" />
        <FilterSelect
          label="Verification"
          value={verified === 'all' ? '' : verified}
          onChange={(v) => set('verified', v || 'all')}
          options={[
            { value: 'false', label: 'Unverified' },
            { value: 'true', label: 'Verified' },
          ]}
          allLabel="All accounts"
        />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Owner</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>Name on account</TableHead>
              <TableHead className="text-right">Wallet balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={4} isPending={isPending} error={error} isEmpty={rows.length === 0} emptyText="No bank accounts match." />
            {rows.map((r) => (
              <TableRow key={`${r.walletId}:${r.account._id}`} className="cursor-pointer" onClick={() => set('account', `${r.walletId}:${r.account._id}`, { resetPage: false })}>
                <TableCell>
                  <div className="font-medium">{personName(r.owner)}</div>
                  <div className="text-xs text-muted-foreground">{r.owner?.email}</div>
                </TableCell>
                <TableCell>
                  {r.account.bankName} · <span className="font-mono">{r.account.accountNumber}</span>
                  {r.account.isDefault && <span className="ml-1 text-xs text-muted-foreground">(default)</span>}
                </TableCell>
                <TableCell>
                  <div>{r.account.accountName}</div>
                  <NameCheckBadge value={r.nameCheck} prefix="vs profile" />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(r.balance, r.currency)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selected} onOpenChange={(open) => !open && set('account', null, { resetPage: false })}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{personName(selected.owner)}</SheetTitle>
                <SheetDescription>
                  Wallet balance {formatMoney(selected.balance, selected.currency)} ·{' '}
                  <Link className="underline underline-offset-4" to={`/wallets/${selected.walletId}`}>
                    Open wallet
                  </Link>
                </SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6">
                <BankAccountVerify
                  walletId={selected.walletId}
                  account={selected.account}
                  invalidate={[['admin', 'bank-accounts'], ['admin', 'verifications'], ['admin', 'wallets'], ['admin', 'withdrawals']]}
                />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
