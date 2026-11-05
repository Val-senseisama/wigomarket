import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatCount, formatDate, formatDateTime, formatMoney, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import type { PendingWithdrawal, PendingWithdrawalList, WithdrawalStats } from '@/types/admin'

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
      <CardContent className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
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
        <div className="flex flex-wrap content-start gap-1.5">
          {data.statusBreakdown.map((s) => (
            <Badge key={s._id} variant="outline" className="gap-1">
              <StatusBadge status={s._id} /> {formatCount(s.count)}
            </Badge>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

export default function WithdrawalsPage() {
  const { page, setPage } = useListParams()
  const confirm = useConfirm()

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'withdrawals', 'pending', page],
    queryFn: () =>
      api<{ data: PendingWithdrawalList }>(`/api/admin/withdrawals/pending${qs({ page, limit: 20 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const rows = data?.withdrawals ?? []

  const process = useAdminMutation({
    mutationFn: (v: { id: string; action: 'approve' | 'reject'; reason: string }) =>
      api(`/api/admin/withdrawals/${encodeURIComponent(v.id)}/process`, {
        method: 'POST',
        body: { action: v.action, reason: v.reason || undefined },
      }),
    invalidate: [['admin', 'withdrawals'], ['admin', 'overview'], ['admin', 'wallets']],
  })

  const approve = (w: PendingWithdrawal) =>
    confirm.ask(
      {
        title: `Pay out ${formatMoney(w.amount)}?`,
        description: `This sends ${formatMoney(w.amount)} to ${personName(w.user)}'s default bank account through the payment provider. It cannot be undone.`,
        confirmLabel: 'Approve and pay out',
        reason: 'optional',
        reasonLabel: 'Note',
      },
      (reason) => process.mutateAsync({ id: w.transactionId, action: 'approve', reason }),
    )

  const reject = (w: PendingWithdrawal) =>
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
      <PageHeader title="Withdrawals" description="Wallet withdrawals waiting for an admin decision." />
      <Stats />
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Requested by</TableHead>
              <TableHead className="text-right">Payout</TableHead>
              <TableHead className="text-right">Fee</TableHead>
              <TableHead className="text-right">Deducted</TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>Requested</TableHead>
              <TableHead className="text-right">Decision</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={rows.length === 0} emptyText="No withdrawals are waiting for a decision." />
            {rows.map((w) => (
              <TableRow key={w.transactionId}>
                <TableCell>
                  <div className="font-medium">{personName(w.user)}</div>
                  <div className="text-xs text-muted-foreground">{w.user?.email}</div>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(w.amount)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(w.fee)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(w.totalDeduction)}</TableCell>
                <TableCell>
                  <Link to={`/ledger?txn=${encodeURIComponent(w.transactionId)}`} className="underline-offset-4 hover:underline">
                    <code className="text-xs">{w.reference || w.transactionId}</code>
                  </Link>
                  {w.payout?.status && (
                    <div className="mt-1">
                      <StatusBadge status={w.payout.status} label={`Payout ${w.payout.status.replace(/_/g, ' ')}`} />
                    </div>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDateTime(w.createdAt)}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="outline" onClick={() => reject(w)}>
                      Reject
                    </Button>
                    <Button size="sm" onClick={() => approve(w)}>
                      Approve
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && (
        <PaginationBar
          page={data.pagination.currentPage}
          total={data.pagination.totalWithdrawals}
          hasMore={data.pagination.hasMore}
          onPageChange={setPage}
        />
      )}
      {confirm.dialog}
    </>
  )
}
