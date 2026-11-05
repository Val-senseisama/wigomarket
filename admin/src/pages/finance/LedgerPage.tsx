import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { FileDown, Undo2, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { DetailItem, DetailList, JsonBlock } from '@/components/common/Detail'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { useListParams } from '@/hooks/useListParams'
import { api, downloadFile } from '@/lib/api'
import { formatDateTime, formatMoney, humanize, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import type { LedgerDetail, LedgerList, LedgerTransaction, UserDetail } from '@/types/admin'

/** Distinct people on a transaction's entries. */
const parties = (t: LedgerTransaction) => {
  const seen = new Map<string, string>()
  for (const e of t.entries) {
    const id = refId(e.userId ?? null)
    if (id && !seen.has(id)) seen.set(id, personName(e.userId ?? null))
  }
  return [...seen.values()]
}

// Must match services/transactionReversalService REVERSIBLE_TYPES.
const REVERSIBLE_TYPES = ['system_adjustment', 'reconciliation']

function TransactionDetail({ id, onOpen }: { id: string; onOpen: (txn: string) => void }) {
  const confirm = useConfirm()
  const reverse = useAdminMutation({
    mutationFn: (reason: string) =>
      api<{ data: { reversal: { transactionId: string } } }>(`/api/admin/transactions/${encodeURIComponent(id)}/reverse`, {
        method: 'POST',
        body: { reason },
      }),
    invalidate: [['admin', 'ledger'], ['admin', 'wallets']],
    success: 'Transaction reversed',
    onSuccess: (r) => onOpen(r.data.reversal.transactionId),
  })
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'ledger', 'detail', id],
    queryFn: () => api<{ data: LedgerDetail }>(`/api/admin/transactions/${encodeURIComponent(id)}`).then((r) => r.data),
  })
  if (isPending) return <Skeleton className="m-4 h-64" />
  if (error) return <p className="p-4 text-sm text-destructive">{errorMessage(error)}</p>

  const { transaction: t, related } = data
  const money = (n: number | undefined) => formatMoney(n, t.currency)
  const originalId = typeof t.metadata?.originalTransactionId === 'string' ? t.metadata.originalTransactionId : null

  return (
    <>
      <SheetHeader>
        <SheetTitle className="font-mono text-base break-all">{t.transactionId}</SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-2">
          <StatusBadge status={t.status} /> {humanize(t.type)} · {money(t.totalAmount)}
        </SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-4 pb-6">
        {t.status === 'completed' && REVERSIBLE_TYPES.includes(t.type) && (
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                confirm.ask(
                  {
                    title: `Reverse ${money(t.totalAmount)}?`,
                    description: 'Books mirrored entries and moves the wallet balances back. The original stays on record, marked reversed.',
                    destructive: true,
                    reason: 'required',
                    confirmLabel: 'Reverse',
                  },
                  (reason) => reverse.mutateAsync(reason),
                )
              }
            >
              <Undo2 />
              Reverse
            </Button>
          </div>
        )}
        {confirm.dialog}
        <DetailList className="sm:grid-cols-[8rem_1fr]">
          <DetailItem label="Reference">
            <code className="text-xs break-all">{t.reference}</code>
          </DetailItem>
          <DetailItem label="Created">{formatDateTime(t.createdAt)}</DetailItem>
          <DetailItem label="Related to">
            {t.relatedEntity?.type === 'order' && t.relatedEntity.id ? (
              <Link className="underline underline-offset-4" to={`/orders/${t.relatedEntity.id}`}>
                Order
              </Link>
            ) : (
              humanize(t.relatedEntity?.type)
            )}
          </DetailItem>
          {originalId && (
            <DetailItem label="Offsets">
              <button type="button" className="font-mono text-xs underline underline-offset-4" onClick={() => onOpen(originalId)}>
                {originalId}
              </button>
            </DetailItem>
          )}
          {t.audit?.createdBy && <DetailItem label="Created by">{personName(t.audit.createdBy)}</DetailItem>}
          {t.audit?.approvedBy && (
            <DetailItem label="Approved by">
              {personName(t.audit.approvedBy)} · {formatDateTime(t.audit.approvedAt)}
            </DetailItem>
          )}
          {t.audit?.reversalReason && <DetailItem label="Reversal reason">{t.audit.reversalReason}</DetailItem>}
        </DetailList>

        <section className="grid gap-2">
          <h3 className="font-medium">Entries</h3>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead className="text-right">Debit</TableHead>
                  <TableHead className="text-right">Credit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.entries.map((e, i) => {
                  const uid = refId(e.userId ?? null)
                  return (
                    <TableRow key={e._id ?? i}>
                      <TableCell>
                        <code className="text-xs">{e.account}</code>
                        {uid && (
                          <div className="text-xs">
                            <Link className="underline-offset-4 hover:underline" to={`/users/${uid}`}>
                              {personName(e.userId ?? null)}
                            </Link>
                          </div>
                        )}
                        {e.description && <div className="text-xs text-muted-foreground">{e.description}</div>}
                      </TableCell>
                      <TableCell className="text-right align-top tabular-nums">{e.debit ? money(e.debit) : ''}</TableCell>
                      <TableCell className="text-right align-top tabular-nums">{e.credit ? money(e.credit) : ''}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </section>

        {related.length > 0 && (
          <section className="grid gap-2">
            <h3 className="font-medium">Offset by</h3>
            <ul className="grid gap-1 text-sm">
              {related.map((r) => (
                <li key={r.transactionId} className="flex items-center justify-between gap-3">
                  <button type="button" className="truncate font-mono text-xs underline underline-offset-4" onClick={() => onOpen(r.transactionId)}>
                    {r.transactionId}
                  </button>
                  <span className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={r.status} />
                    <span className="tabular-nums">{formatMoney(r.totalAmount, r.currency)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {t.payout?.status && (
          <section className="grid gap-2">
            <h3 className="font-medium">Payout</h3>
            <DetailList className="sm:grid-cols-[8rem_1fr]">
              <DetailItem label="Status">
                <StatusBadge status={t.payout.status} />
              </DetailItem>
              <DetailItem label="Provider">{t.payout.provider}</DetailItem>
              <DetailItem label="Reference">{t.payout.reference}</DetailItem>
              <DetailItem label="Provider status">{t.payout.providerStatus}</DetailItem>
              {t.payout.message && <DetailItem label="Message">{t.payout.message}</DetailItem>}
            </DetailList>
          </section>
        )}

        {(!!t.commission?.platformAmount || !!t.vat?.amount) && (
          <section className="grid gap-2">
            <h3 className="font-medium">Commission & VAT</h3>
            <DetailList className="sm:grid-cols-[8rem_1fr]">
              <DetailItem label="Platform">
                {money(t.commission?.platformAmount)}
                {t.commission?.platformRate ? ` (${t.commission.platformRate}%)` : ''}
              </DetailItem>
              <DetailItem label="Vendor">{money(t.commission?.vendorAmount)}</DetailItem>
              <DetailItem label="Dispatch">{money(t.commission?.dispatchAmount)}</DetailItem>
              <DetailItem label="VAT">
                {money(t.vat?.amount)}
                {t.vat?.rate ? ` (${t.vat.rate}%)` : ''}
              </DetailItem>
            </DetailList>
          </section>
        )}

        <Separator />
        <section className="grid gap-2">
          <h3 className="font-medium">Metadata</h3>
          <JsonBlock value={t.metadata} />
        </section>
      </div>
    </>
  )
}

export default function LedgerPage() {
  const { get, set, page, setPage } = useListParams()
  const filters = {
    type: get('type'),
    status: get('status'),
    account: get('account'),
    userId: get('userId'),
    orderId: get('orderId'),
    search: get('search'),
    dateFrom: get('from'),
    dateTo: get('to'),
    page,
  }
  const selected = get('txn')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'ledger', filters],
    queryFn: () => api<{ data: LedgerList }>(`/api/admin/transactions${qs({ ...filters, limit: 25 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const rows = data?.transactions ?? []
  const options = data?.filters ?? { types: [], statuses: [], accounts: [] }

  const userName = useQuery({
    queryKey: ['admin', 'users', filters.userId],
    queryFn: () => api<{ data: UserDetail }>(`/api/admin/users/${filters.userId}`).then((r) => r.data),
    enabled: !!filters.userId,
    select: (d) => d.user.fullName || d.user.email,
  }).data

  const openTxn = (txn: string | null) => set('txn', txn, { resetPage: false })

  const [downloading, setDownloading] = useState(false)
  const [vatError, setVatError] = useState<string | null>(null)
  async function downloadVat() {
    setDownloading(true)
    setVatError(null)
    try {
      await downloadFile(`/api/payment/vat-report${qs({ startDate: filters.dateFrom, endDate: filters.dateTo })}`, 'vat-report.pdf')
    } catch (err) {
      setVatError(errorMessage(err))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Ledger"
        description={vatError ?? 'Every double-entry transaction, newest first.'}
        actions={
          <Button variant="outline" size="sm" onClick={downloadVat} disabled={downloading} title="For the date range below; defaults to the last 30 days">
            <FileDown />
            {downloading ? 'Preparing…' : 'VAT report'}
          </Button>
        }
      />
      {(filters.userId || filters.orderId) && (
        <div className="mb-4 flex flex-wrap gap-2">
          {filters.userId && (
            <Badge variant="secondary" className="gap-1 py-1">
              User: {userName ?? '…'}
              <button type="button" aria-label="Clear user filter" onClick={() => set('userId', null)}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
          {filters.orderId && (
            <Badge variant="secondary" className="gap-1 py-1">
              Order: <Link to={`/orders/${filters.orderId}`}>{filters.orderId.slice(-6).toUpperCase()}</Link>
              <button type="button" aria-label="Clear order filter" onClick={() => set('orderId', null)}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
      )}
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Transaction ID or reference" />
        <FilterSelect label="Type" value={filters.type} onChange={(v) => set('type', v)} options={options.types} allLabel="All types" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={options.statuses} allLabel="All statuses" />
        <FilterSelect
          label="Account"
          value={filters.account}
          onChange={(v) => set('account', v)}
          options={options.accounts.map((a) => ({ value: a, label: a }))}
          allLabel="All accounts"
        />
        <Input type="date" aria-label="From" className="w-40" value={filters.dateFrom} onChange={(e) => set('from', e.target.value)} />
        <Input type="date" aria-label="To" className="w-40" value={filters.dateTo} onChange={(e) => set('to', e.target.value)} />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Transaction</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Parties</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={6} isPending={isPending} error={error} isEmpty={rows.length === 0} emptyText="No transactions match these filters." />
            {rows.map((t) => (
              <TableRow key={t._id} className="cursor-pointer" onClick={() => openTxn(t.transactionId)}>
                <TableCell className="whitespace-nowrap">{formatDateTime(t.createdAt)}</TableCell>
                <TableCell>
                  <code className="text-xs">{t.transactionId}</code>
                  <div className="max-w-56 truncate text-xs text-muted-foreground">{t.reference}</div>
                </TableCell>
                <TableCell>{humanize(t.type)}</TableCell>
                <TableCell className="max-w-48 truncate">{parties(t).join(', ') || '—'}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(t.totalAmount, t.currency)}</TableCell>
                <TableCell>
                  <StatusBadge status={t.status} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selected} onOpenChange={(open) => !open && openTxn(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {selected && <TransactionDetail key={selected} id={selected} onOpen={openTxn} />}
        </SheetContent>
      </Sheet>
    </>
  )
}
