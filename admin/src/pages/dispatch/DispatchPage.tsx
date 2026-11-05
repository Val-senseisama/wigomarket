import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, XCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDate, formatMoney, humanize, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import {
  DISPATCH_DOCS,
  DISPATCH_STATUSES,
  type DispatchDocType,
  type DispatchProfile,
  type Paged,
  type PersonRef,
} from '@/types/admin'

const docsVerified = (p: DispatchProfile) =>
  DISPATCH_DOCS.filter((d) => p.documents?.[d.key]?.verified).length

const vehicleLabel = (p: DispatchProfile) => {
  const v = p.vehicleInfo
  if (!v?.type) return '—'
  const desc = [v.color, v.make, v.model].filter(Boolean).join(' ')
  return `${humanize(v.type)}${desc ? ` · ${desc}` : ''}${v.plateNumber ? ` (${v.plateNumber})` : ''}`
}

export default function DispatchPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const filters = { status: get('status'), search: get('search'), page }
  const selectedId = get('profile')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'dispatch', filters],
    queryFn: () => api<Paged<'profiles', DispatchProfile>>(`/api/admin/dispatch-profiles${qs({ ...filters, limit: 20 })}`),
    placeholderData: keepPreviousData,
  })
  const profiles = data?.data.profiles ?? []

  // Fetched by id so deep links (?profile=…) work for riders not on this page.
  // The list row is shown instantly, then refreshed from the server.
  const listRow = profiles.find((p) => p._id === selectedId)
  const { data: selected = null, error: selectedError } = useQuery({
    queryKey: ['admin', 'dispatch', 'detail', selectedId],
    queryFn: () => api<{ data: DispatchProfile }>(`/api/admin/dispatch-profiles/${selectedId}`).then((r) => r.data),
    enabled: !!selectedId,
    initialData: listRow,
    initialDataUpdatedAt: 0,
  })

  const invalidate = [['admin', 'dispatch'], ['admin', 'overview']]
  const act = useAdminMutation({
    mutationFn: (v: { id: string; action: 'approve' | 'reject' | 'suspend'; reason: string }) =>
      api(`/api/admin/dispatch-profiles/${v.id}/${v.action}`, {
        method: 'PUT',
        body: v.action === 'approve' ? {} : { reason: v.reason || undefined },
      }),
    invalidate,
  })
  const verifyDoc = useAdminMutation({
    mutationFn: (v: { id: string; docType: DispatchDocType; verified: boolean }) =>
      api(`/api/admin/dispatch-profiles/${v.id}/documents/${v.docType}/verify`, {
        method: 'PUT',
        body: { verified: v.verified },
      }),
    invalidate,
  })

  const openProfile = (id: string | null) => set('profile', id, { resetPage: false })

  return (
    <>
      <PageHeader title="Dispatch riders" description="Review rider documents and approve them for deliveries." />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Name, email, phone or plate" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={DISPATCH_STATUSES} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rider</TableHead>
              <TableHead>Vehicle</TableHead>
              <TableHead>Onboarding</TableHead>
              <TableHead>Docs verified</TableHead>
              <TableHead>Availability</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Applied</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={profiles.length === 0} emptyText="No riders match this filter." />
            {profiles.map((p) => {
              const user = p.user as PersonRef | null
              return (
                <TableRow key={p._id} className="cursor-pointer" onClick={() => openProfile(p._id)}>
                  <TableCell>
                    <div className="font-medium">{personName(user)}</div>
                    <div className="text-xs text-muted-foreground">{user?.email}</div>
                  </TableCell>
                  <TableCell>{vehicleLabel(p)}</TableCell>
                  <TableCell>{p.setupLevel !== undefined ? `Step ${p.setupLevel} of 3` : '—'}</TableCell>
                  <TableCell className="tabular-nums">{docsVerified(p)} / 3</TableCell>
                  <TableCell>{humanize(p.availability?.status)}</TableCell>
                  <TableCell>
                    <StatusBadge status={p.status} />
                  </TableCell>
                  <TableCell>{formatDate(p.createdAt)}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selectedId} onOpenChange={(open) => !open && openProfile(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {!selected && (
            <SheetHeader>
              <SheetTitle>Rider</SheetTitle>
              <SheetDescription>{selectedError ? errorMessage(selectedError) : 'Loading…'}</SheetDescription>
            </SheetHeader>
          )}
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{personName(selected.user as PersonRef)}</SheetTitle>
                <SheetDescription className="flex items-center gap-2">
                  <StatusBadge status={selected.status} />
                  {selected.isActive ? 'Can take deliveries' : 'Not taking deliveries'}
                </SheetDescription>
              </SheetHeader>
              <div className="grid gap-6 px-4 pb-6">
                <div className="flex flex-wrap gap-2">
                  {selected.status !== 'approved' && (
                    <Button
                      disabled={(selected.setupLevel ?? 0) < 3}
                      title={(selected.setupLevel ?? 0) < 3 ? 'Rider has not finished onboarding' : undefined}
                      onClick={() =>
                        confirm.ask(
                          { title: 'Approve this rider?', description: 'They will be able to accept deliveries.', confirmLabel: 'Approve' },
                          (reason) => act.mutateAsync({ id: selected._id, action: 'approve', reason }),
                        )
                      }
                    >
                      Approve
                    </Button>
                  )}
                  {selected.status === 'pending' && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        confirm.ask(
                          { title: 'Reject this application?', destructive: true, reason: 'optional', confirmLabel: 'Reject' },
                          (reason) => act.mutateAsync({ id: selected._id, action: 'reject', reason }),
                        )
                      }
                    >
                      Reject
                    </Button>
                  )}
                  {selected.status === 'approved' && (
                    <Button
                      variant="destructive"
                      onClick={() =>
                        confirm.ask(
                          {
                            title: 'Suspend this rider?',
                            description: 'They go offline immediately and stop receiving delivery requests.',
                            destructive: true,
                            reason: 'optional',
                            confirmLabel: 'Suspend',
                          },
                          (reason) => act.mutateAsync({ id: selected._id, action: 'suspend', reason }),
                        )
                      }
                    >
                      Suspend
                    </Button>
                  )}
                  {(selected.setupLevel ?? 0) < 3 && selected.status !== 'approved' && (
                    <p className="w-full text-sm text-muted-foreground">
                      Approval unlocks once the rider uploads all documents and payment details (step {selected.setupLevel ?? 0} of 3).
                    </p>
                  )}
                </div>

                <section className="grid gap-3">
                  <h3 className="font-medium">Documents</h3>
                  {DISPATCH_DOCS.map(({ key, label }) => {
                    const doc = selected.documents?.[key]
                    return (
                      <div key={key} className="flex items-start justify-between gap-3 rounded-md border p-3">
                        <div className="min-w-0 text-sm">
                          <div className="flex items-center gap-1.5 font-medium">
                            {doc?.verified ? (
                              <CheckCircle2 className="size-4 text-emerald-600" />
                            ) : (
                              <XCircle className="size-4 text-muted-foreground" />
                            )}
                            {label}
                          </div>
                          <div className="text-muted-foreground">
                            {doc?.number || 'No number'}
                            {doc?.expiryDate ? ` · expires ${formatDate(doc.expiryDate)}` : ''}
                          </div>
                          {doc?.image ? (
                            <a
                              href={doc.image}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-1 inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                            >
                              View image <ExternalLink className="size-3" />
                            </a>
                          ) : (
                            <div className="mt-1 text-muted-foreground">Not uploaded</div>
                          )}
                        </div>
                        {doc?.image && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={verifyDoc.isPending}
                            onClick={() => verifyDoc.mutate({ id: selected._id, docType: key, verified: !doc.verified })}
                          >
                            {doc.verified ? 'Unverify' : 'Verify'}
                          </Button>
                        )}
                      </div>
                    )
                  })}
                </section>

                <Separator />

                <DetailList className="sm:grid-cols-[8rem_1fr]">
                  <DetailItem label="Email">{(selected.user as PersonRef)?.email}</DetailItem>
                  <DetailItem label="Phone">{(selected.user as PersonRef)?.mobile}</DetailItem>
                  <DetailItem label="Vehicle">{vehicleLabel(selected)}</DetailItem>
                  <DetailItem label="Payout account">
                    {selected.paymentInfo?.accountNumber
                      ? `${selected.paymentInfo.accountName ?? ''} · ${selected.paymentInfo.bankName ?? ''} · ${selected.paymentInfo.accountNumber}`
                      : '—'}
                  </DetailItem>
                  <DetailItem label="Deliveries">{selected.earnings?.totalDeliveries ?? 0}</DetailItem>
                  <DetailItem label="Earnings">{formatMoney(selected.earnings?.totalEarnings ?? 0)}</DetailItem>
                  <DetailItem label="Rating">
                    {selected.rating?.totalReviews
                      ? `${selected.rating.average?.toFixed(1)} (${selected.rating.totalReviews} reviews)`
                      : 'No reviews'}
                  </DetailItem>
                  <DetailItem label="Account">
                    {refId(selected.user as PersonRef) ? (
                      <Link className="underline underline-offset-4" to={`/users/${refId(selected.user as PersonRef)}`}>
                        View user
                      </Link>
                    ) : (
                      '—'
                    )}
                  </DetailItem>
                </DetailList>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
      {confirm.dialog}
    </>
  )
}
