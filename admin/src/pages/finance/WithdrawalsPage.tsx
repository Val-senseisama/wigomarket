import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FilterBar, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { VerifiedBadge } from '@/components/finance/BankAccountVerify'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatCount, formatDate, formatDateTime, formatMoney, humanize, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import { WITHDRAWAL_STATUSES, type Pagination, type WithdrawalRow, type WithdrawalStats } from '@/types/admin'

const TAB_LABEL: Record<string, string> = {
  awaiting: 'Awaiting decision',
  in_transit: 'In transit',
  completed: 'Paid',
  cancelled: 'Rejected',
  failed: 'Failed',
  reversed: 'Reversed',
}
const STATUS_TONE: Record<string, string> = {
  awaiting: 'pending',
  in_transit: 'in_transit',
  completed: 'completed',
  cancelled: 'cancelled',
  failed: 'failed',
  reversed: 'failed',
}

function Stats() {
  const { data } = useQuery({
    queryKey: ['admin', 'withdrawals', 'stats'],
    queryFn: () => api<{ data: WithdrawalStats }>('/api/admin/withdrawals/stats').then((r) => r.data),
  })
  if (!data) return null
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Last 30 days</CardTitle>
        <CardDescription>
          {formatDate(data.period.startDate)} – {formatDate(data.period.endDate)}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-3">
        <div>
          <div className="text-sm text-muted-foreground">Requests</div>
          <div className="text-2xl font-semibold tabular-nums">{formatCount(data.totals.totalCount)}</div>
        </div>
        <div>
          <div className="text-sm text-muted-foreground">Requested payouts</div>
          <div className="text-2xl font-semibold tabular-nums">{formatMoney(data.totals.totalAmount)}</div>
        </div>
        <div>
          <div className="text-sm text-muted-foreground">Fees</div>
          <div className="text-2xl font-semibold tabular-nums">{formatMoney(data.totals.totalFees)}</div>
        </div>
      </CardContent>
    </Card>
  )
}

interface ListResponse {
  withdrawals: WithdrawalRow[]
  pagination: Pagination
  counts: { awaiting: number; inTransit: number }
}

export default function WithdrawalsPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const status = get('status') || 'awaiting'
  const search = get('search')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'withdrawals', 'list', { status, search, page }],
    queryFn: () =>
      api<{ data: ListResponse }>(`/api/admin/withdrawals${qs({ status: status === 'all' ? '' : status, search, page, limit: 20 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const rows = data?.withdrawals ?? []

  const invalidate = [['admin', 'withdrawals'], ['admin', 'overview'], ['admin', 'wallets'], ['admin', 'verifications']]
  const process = useAdminMutation({
    mutationFn: (v: { id: string; action: 'approve' | 'reject'; reason: string }) =>
      api(`/api/admin/withdrawals/${encodeURIComponent(v.id)}/process`, {
        method: 'POST',
        body: { action: v.action, reason: v.reason || undefined },
      }),
    invalidate,
  })
  const recheck = useAdminMutation({
    mutationFn: (id: string) => api<{ message: string }>(`/api/admin/withdrawals/${encodeURIComponent(id)}/recheck`, { method: 'POST' }),
    invalidate,
  })

  const approve = (w: WithdrawalRow) => {
    const d = w.destination
    confirm.ask(
      {
        title: `Pay out ${formatMoney(w.amount)}?`,
        description: (
          <span className="grid gap-2">
            <span>
              Sends {formatMoney(w.amount)} to {d ? `${d.accountName} · ${d.bankName} · ${d.accountNumber}` : 'the default bank account'} through the
              payment provider. This can't be undone.
            </span>
            {d && !d.isVerified && (
              <span className="flex items-start gap-2 rounded-md bg-amber-500/15 p-2 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                This account hasn't been verified with the bank. Check it on the wallet page first unless you're sure it's theirs.
              </span>
            )}
          </span>
        ),
        confirmLabel: 'Approve and pay out',
        reason: 'optional',
        reasonLabel: 'Note',
      },
      (reason) => process.mutateAsync({ id: w.transactionId, action: 'approve', reason }),
    )
  }

  const reject = (w: WithdrawalRow) =>
    confirm.ask(
      {
        title: 'Reject this withdrawal?',
        description: `${formatMoney(w.totalDeduction)} (amount plus fee) goes back to the owner's wallet.`,
        destructive: true,
        reason: 'required',
        confirmLabel: 'Reject and refund',
      },
      (reason) => process.mutateAsync({ id: w.transactionId, action: 'reject', reason }),
    )

  return (
    <>
      <PageHeader title="Withdrawals" description="Every wallet withdrawal, from request to payout." />
      <Stats />
      <Tabs value={status} onValueChange={(v) => set('status', v === 'awaiting' ? '' : v)} className="mb-4">
        <TabsList className="flex-wrap">
          {WITHDRAWAL_STATUSES.map((s) => (
            <TabsTrigger key={s} value={s}>
              {TAB_LABEL[s]}
              {data && s === 'awaiting' && <span className="ml-1 text-muted-foreground tabular-nums">{data.counts.awaiting}</span>}
              {data && s === 'in_transit' && <span className="ml-1 text-muted-foreground tabular-nums">{data.counts.inTransit}</span>}
            </TabsTrigger>
          ))}
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>
      <FilterBar>
        <SearchInput value={search} onChange={(v) => set('search', v)} placeholder="Owner name, email or phone" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Requested by</TableHead>
              <TableHead className="text-right">Payout</TableHead>
              <TableHead className="text-right">Fee</TableHead>
              <TableHead>Destination</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Requested</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={rows.length === 0} emptyText="No withdrawals here." />
            {rows.map((w) => (
              <TableRow key={w.transactionId}>
                <TableCell>
                  {w.walletId ? (
                    <Link to={`/wallets/${w.walletId}`} className="font-medium underline-offset-4 hover:underline">
                      {personName(w.user)}
                    </Link>
                  ) : (
                    <span className="font-medium">{personName(w.user)}</span>
                  )}
                  <div className="text-xs text-muted-foreground">
                    <Link to={`/ledger?txn=${encodeURIComponent(w.transactionId)}`} className="font-mono underline-offset-4 hover:underline">
                      {w.transactionId}
                    </Link>
                  </div>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(w.amount, w.currency)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(w.fee, w.currency)}</TableCell>
                <TableCell>
                  {w.destination ? (
                    <div className="grid gap-1">
                      <span className="text-sm">
                        {w.destination.bankName} · <span className="font-mono">{w.destination.accountNumber}</span>
                      </span>
                      <VerifiedBadge verified={w.destination.isVerified} />
                    </div>
                  ) : w.status === 'awaiting' ? (
                    <Badge variant="destructive">No bank account</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge status={STATUS_TONE[w.status]} label={TAB_LABEL[w.status] ?? humanize(w.status)} />
                  {w.payout?.providerStatus && <div className="mt-1 text-xs text-muted-foreground">{w.payout.providerStatus}</div>}
                  {w.notes && w.status !== 'awaiting' && <div className="mt-1 max-w-56 truncate text-xs text-muted-foreground" title={w.notes}>{w.notes}</div>}
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDateTime(w.createdAt)}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    {w.status === 'awaiting' && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => reject(w)}>
                          Reject
                        </Button>
                        <Button size="sm" disabled={!w.destination} onClick={() => approve(w)}>
                          Approve
                        </Button>
                      </>
                    )}
                    {w.status === 'in_transit' && (
                      <Button size="sm" variant="outline" disabled={recheck.isPending} onClick={() => recheck.mutate(w.transactionId)}>
                        <RefreshCw />
                        Re-check
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
      {confirm.dialog}
    </>
  )
}
