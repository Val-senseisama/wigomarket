import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { DetailItem, DetailList, JsonBlock } from '@/components/common/Detail'
import { FilterBar, FilterSelect } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, humanize } from '@/lib/format'
import { qs } from '@/lib/query'
import { REFUND_STATUSES, type Refund, type RefundList } from '@/types/admin'

const NEEDS_ATTENTION = 'escalated,needs_review,failed'
const STATUS_OPTIONS = [
  { value: NEEDS_ATTENTION, label: 'Needs attention' },
  ...REFUND_STATUSES.map((s) => ({ value: s, label: humanize(s) })),
]

type Invalidate = Parameters<typeof useAdminMutation>[0]['invalidate']
const INVALIDATE: Invalidate = [['admin', 'refunds']]

/** "Mark as refunded" needs the provider's refund id when the request has none. */
function MarkRefundedDialog({ refund, open, onOpenChange }: { refund: Refund; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [providerRefundId, setProviderRefundId] = useState('')
  const [note, setNote] = useState('')
  const needsId = !refund.providerRefundId
  const resolve = useAdminMutation({
    mutationFn: () =>
      api(`/api/admin/refund-requests/${refund.id}/resolve`, {
        method: 'POST',
        body: { outcome: 'refunded', providerRefundId: providerRefundId.trim() || undefined, note: note.trim() || undefined },
      }),
    invalidate: INVALIDATE,
    success: 'Refund marked as refunded',
    onSuccess: () => onOpenChange(false),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => !resolve.isPending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark as refunded</DialogTitle>
          <DialogDescription>
            Only do this after confirming in the {refund.provider ?? 'payment provider'} dashboard that the buyer was refunded. The
            seller's wallet is then debited {formatMoney(refund.vendorAmount, refund.currency)}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="provider-refund-id">
            Provider refund ID{!needsId && <span className="text-muted-foreground"> (on file: {refund.providerRefundId})</span>}
          </Label>
          <Input id="provider-refund-id" value={providerRefundId} onChange={(e) => setProviderRefundId(e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="resolve-note">
            Note <span className="text-muted-foreground">(optional)</span>
          </Label>
          <Textarea id="resolve-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={resolve.isPending}>
            Cancel
          </Button>
          <Button disabled={(needsId && !providerRefundId.trim()) || resolve.isPending} onClick={() => resolve.mutate()}>
            {resolve.isPending ? 'Saving…' : 'Mark as refunded'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RefundDetail({ id }: { id: string }) {
  const confirm = useConfirm()
  const [markOpen, setMarkOpen] = useState(false)
  const { data: refund, isPending, error } = useQuery({
    queryKey: ['admin', 'refunds', 'detail', id],
    queryFn: () => api<{ data: { refund: Refund } }>(`/api/admin/refund-requests/${id}`).then((r) => r.data.refund),
  })

  const decide = useAdminMutation({
    mutationFn: (v: { decision: 'approve' | 'decline'; note: string }) =>
      api(`/api/admin/refund-requests/${id}/decision`, { method: 'POST', body: { decision: v.decision, note: v.note || undefined } }),
    invalidate: INVALIDATE,
    success: (r) => `Refund ${(r as { data?: { refund?: Refund } }).data?.refund?.statusLabel?.toLowerCase() ?? 'updated'}`,
  })
  const resolve = useAdminMutation({
    mutationFn: (v: { outcome: 'not_refunded' | 'retry'; note: string }) =>
      api(`/api/admin/refund-requests/${id}/resolve`, { method: 'POST', body: { outcome: v.outcome, note: v.note || undefined } }),
    invalidate: INVALIDATE,
    success: 'Refund updated',
  })

  if (isPending) return <Skeleton className="m-4 h-64" />
  if (error) return <p className="p-4 text-sm text-destructive">{errorMessage(error)}</p>

  const money = (n: number | undefined) => formatMoney(n, refund.currency)
  const actions = refund.allowedActions

  return (
    <>
      <SheetHeader>
        <SheetTitle>
          Refund {money(refund.amount)}
          {refund.orderNumber ? ` · ${refund.orderNumber}` : ''}
        </SheetTitle>
        <SheetDescription className="flex items-center gap-2">
          <StatusBadge status={refund.status} label={refund.statusLabel} />
        </SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-4 pb-6">
        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {actions.includes('approve') && (
              <Button
                onClick={() =>
                  confirm.ask(
                    {
                      title: `Approve ${money(refund.amount)} refund?`,
                      description: 'This is final. The buyer is refunded through the payment provider and the seller is debited.',
                      confirmLabel: 'Approve refund',
                      reason: 'optional',
                      reasonLabel: 'Note to the buyer',
                    },
                    (note) => decide.mutateAsync({ decision: 'approve', note }),
                  )
                }
              >
                Approve
              </Button>
            )}
            {actions.includes('decline') && (
              <Button
                variant="outline"
                onClick={() =>
                  confirm.ask(
                    {
                      title: 'Decline this refund?',
                      description: 'This is final; the buyer cannot escalate again.',
                      destructive: true,
                      confirmLabel: 'Decline',
                      reason: 'required',
                      reasonLabel: 'Note to the buyer',
                    },
                    (note) => decide.mutateAsync({ decision: 'decline', note }),
                  )
                }
              >
                Decline
              </Button>
            )}
            {actions.includes('resolve_refunded') && <Button onClick={() => setMarkOpen(true)}>Mark as refunded</Button>}
            {actions.includes('resolve_not_refunded') && !refund.providerRefundId && (
              <Button
                variant="outline"
                onClick={() =>
                  confirm.ask(
                    {
                      title: 'Mark as not refunded?',
                      description: 'Confirms the provider never refunded the buyer. The request moves to failed so it can be retried.',
                      reason: 'optional',
                      reasonLabel: 'Note',
                      confirmLabel: 'Mark not refunded',
                    },
                    (note) => resolve.mutateAsync({ outcome: 'not_refunded', note }),
                  )
                }
              >
                Not refunded
              </Button>
            )}
            {actions.includes('retry') && (
              <Button
                onClick={() =>
                  confirm.ask(
                    {
                      title: 'Retry the refund?',
                      description: `Sends the ${money(refund.amount)} refund to ${refund.provider ?? 'the payment provider'} again.`,
                      confirmLabel: 'Retry refund',
                    },
                    (note) => resolve.mutateAsync({ outcome: 'retry', note }),
                  )
                }
              >
                Retry refund
              </Button>
            )}
          </div>
        )}

        <DetailList className="sm:grid-cols-[9rem_1fr]">
          <DetailItem label="Order">
            {refund.orderId ? (
              <Link className="underline underline-offset-4" to={`/orders/${refund.orderId}`}>
                {refund.orderNumber ?? 'View order'}
              </Link>
            ) : (
              '—'
            )}
          </DetailItem>
          <DetailItem label="Buyer">
            {refund.buyer.id ? (
              <Link className="underline underline-offset-4" to={`/users/${refund.buyer.id}`}>
                {refund.buyer.name ?? 'View user'}
              </Link>
            ) : (
              refund.buyer.name
            )}
          </DetailItem>
          <DetailItem label="Store">{refund.store.name}</DetailItem>
          <DetailItem label="Reason">{refund.reasonLabel}</DetailItem>
          {refund.details && <DetailItem label="Buyer's details">{refund.details}</DetailItem>}
          <DetailItem label="Seller response">
            {refund.sellerResponse
              ? `${humanize(refund.sellerResponse.decision)}${refund.sellerResponse.note ? ` — “${refund.sellerResponse.note}”` : ''}`
              : 'None yet'}
          </DetailItem>
          <DetailItem label="Amount">{money(refund.amount)}</DetailItem>
          <DetailItem label="From seller">{money(refund.vendorAmount)}</DetailItem>
          <DetailItem label="From platform">{money(refund.platformAmount)}</DetailItem>
          <DetailItem label="Requested">{formatDateTime(refund.createdAt)}</DetailItem>
        </DetailList>

        <section className="grid gap-2">
          <h3 className="font-medium">Items</h3>
          <ul className="grid gap-1 text-sm">
            {refund.items.map((item, i) => (
              <li key={`${item.productId}-${i}`} className="flex justify-between gap-4">
                <span>
                  {item.quantity} × {item.title}
                </span>
                <span className="tabular-nums">{money(item.unitPrice * item.quantity)}</span>
              </li>
            ))}
          </ul>
        </section>

        <Separator />

        <section className="grid gap-2">
          <h3 className="font-medium">Payment provider</h3>
          <DetailList className="sm:grid-cols-[9rem_1fr]">
            <DetailItem label="Provider">{refund.provider}</DetailItem>
            <DetailItem label="Provider status">{refund.providerStatus}</DetailItem>
            <DetailItem label="Refund ID">{refund.providerRefundId}</DetailItem>
            <DetailItem label="Refund reference">{refund.providerRefundReference}</DetailItem>
            <DetailItem label="Attempts">{refund.attempts ?? 0}</DetailItem>
            {refund.lastError && (
              <DetailItem label="Last error">
                <span className="text-destructive">{refund.lastError}</span>
              </DetailItem>
            )}
          </DetailList>
          {!!refund.shortfalls?.length && (
            <>
              <h4 className="text-sm font-medium">Shortfalls</h4>
              <JsonBlock value={refund.shortfalls} />
            </>
          )}
        </section>

        <section className="grid gap-2">
          <h3 className="font-medium">History</h3>
          <ol className="grid gap-2 text-sm">
            {refund.history.map((h, i) => (
              <li key={i} className="flex items-start justify-between gap-4">
                <div>
                  <StatusBadge status={h.status} />
                  {h.note && <p className="mt-1 text-muted-foreground">{h.note}</p>}
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatDateTime(h.at)}
                  {h.role ? ` · ${h.role}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <MarkRefundedDialog refund={refund} open={markOpen} onOpenChange={setMarkOpen} />
      {confirm.dialog}
    </>
  )
}

export default function RefundsPage() {
  const { get, set, page, setPage } = useListParams()
  const status = get('status')
  const selectedId = get('refund')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'refunds', { status, page }],
    queryFn: () => api<{ data: RefundList }>(`/api/admin/refund-requests${qs({ status, page, limit: 20 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const refunds = data?.refunds ?? []

  return (
    <>
      <PageHeader
        title="Refund requests"
        description={
          data
            ? `${data.counts.escalated} escalated · ${data.counts.needsReview} need manual review · ${data.counts.failed} failed`
            : 'Buyer refund requests and their payouts.'
        }
      />
      <FilterBar>
        <FilterSelect label="Status" value={status} onChange={(v) => set('status', v)} options={STATUS_OPTIONS} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Buyer</TableHead>
              <TableHead>Store</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Requested</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={refunds.length === 0} emptyText="No refund requests match this filter." />
            {refunds.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => set('refund', r.id, { resetPage: false })}>
                <TableCell className="font-medium">{r.orderNumber ?? '—'}</TableCell>
                <TableCell>{r.buyer.name ?? '—'}</TableCell>
                <TableCell>{r.store.name ?? '—'}</TableCell>
                <TableCell>{r.reasonLabel}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(r.amount, r.currency)}</TableCell>
                <TableCell>
                  <StatusBadge status={r.status} label={r.statusLabel} />
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDateTime(r.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selectedId} onOpenChange={(open) => !open && set('refund', null, { resetPage: false })}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">{selectedId && <RefundDetail id={selectedId} />}</SheetContent>
      </Sheet>
    </>
  )
}
