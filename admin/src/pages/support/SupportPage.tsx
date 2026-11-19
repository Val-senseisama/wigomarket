import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime, humanize, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import { SUPPORT_STATUSES, type SupportList, type SupportRequest, type SupportStatus } from '@/types/admin'

const RESPONSE_MAX = 2000

function ReplyForm({ request }: { request: SupportRequest }) {
  const [response, setResponse] = useState('')
  const [status, setStatus] = useState<SupportStatus>(request.status)

  const update = useAdminMutation({
    mutationFn: (body: { response?: string; status?: SupportStatus }) =>
      api(`/api/admin/support-requests/${encodeURIComponent(request.reference)}`, { method: 'PUT', body }),
    invalidate: [['admin', 'support']],
    success: (_d) => (response.trim() ? `Reply emailed to ${request.email}` : 'Support request updated'),
    onSuccess: () => setResponse(''),
  })

  const text = response.trim()
  const statusChanged = status !== request.status

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!text && !statusChanged) return
    update.mutate({ ...(text ? { response: text } : {}), ...(statusChanged ? { status } : {}) })
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3">
      <div className="grid gap-2">
        <Label htmlFor="support-reply">{request.response ? 'Replace reply' : 'Reply'}</Label>
        <Textarea
          id="support-reply"
          rows={5}
          maxLength={RESPONSE_MAX}
          value={response}
          onChange={(e) => setResponse(e.target.value)}
          placeholder={`Emailed to ${request.email}`}
        />
        <span className="text-right text-xs text-muted-foreground">
          {response.length} / {RESPONSE_MAX}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-2">
          <Label>Status</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as SupportStatus)}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORT_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {humanize(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" disabled={(!text && !statusChanged) || update.isPending}>
          {update.isPending ? 'Saving…' : text ? 'Send reply' : 'Update status'}
        </Button>
      </div>
      {text && !statusChanged && request.status === 'open' && (
        <p className="text-xs text-muted-foreground">Replying moves an open request to “In progress”.</p>
      )}
    </form>
  )
}

export default function SupportPage() {
  const { get, set, page, setPage } = useListParams()
  const filters = { status: get('status'), search: get('search'), page }
  const selectedRef = get('ref')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'support', filters],
    queryFn: () => api<{ data: SupportList }>(`/api/admin/support-requests${qs({ ...filters, limit: 20 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const requests = data?.requests ?? []
  const selected = requests.find((r) => r.reference === selectedRef) ?? null

  return (
    <>
      <PageHeader
        title="Support requests"
        description={data ? `${data.counts.open} open · ${data.counts.inProgress} in progress` : 'Messages sent to WigoMarket support.'}
      />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Reference, name or email" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={SUPPORT_STATUSES} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Reference</TableHead>
              <TableHead>From</TableHead>
              <TableHead>Message</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Received</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={5} isPending={isPending} error={error} isEmpty={requests.length === 0} emptyText="No support requests match these filters." />
            {requests.map((r) => (
              <TableRow key={r._id} className="cursor-pointer" onClick={() => set('ref', r.reference, { resetPage: false })}>
                <TableCell>
                  <code className="text-xs">{r.reference}</code>
                </TableCell>
                <TableCell>
                  <div className="font-medium">
                    {r.firstName} {r.lastName}
                  </div>
                  <div className="text-xs text-muted-foreground">{r.email}</div>
                </TableCell>
                <TableCell className="max-w-md truncate">{r.message}</TableCell>
                <TableCell>
                  <StatusBadge status={r.status} />
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDateTime(r.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selected} onOpenChange={(open) => !open && set('ref', null, { resetPage: false })}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{selected.reference}</SheetTitle>
                <SheetDescription className="flex items-center gap-2">
                  <StatusBadge status={selected.status} /> {formatDateTime(selected.createdAt)}
                </SheetDescription>
              </SheetHeader>
              <div className="grid gap-6 px-4 pb-6">
                <DetailList className="sm:grid-cols-[7rem_1fr]">
                  <DetailItem label="Name">
                    {selected.firstName} {selected.lastName}
                  </DetailItem>
                  <DetailItem label="Email">{selected.email}</DetailItem>
                  <DetailItem label="Phone">{selected.phone}</DetailItem>
                  <DetailItem label="Account">{selected.user ? personName(selected.user) : 'Guest'}</DetailItem>
                </DetailList>
                <section className="grid gap-2">
                  <h3 className="font-medium">Message</h3>
                  <p className="text-sm whitespace-pre-wrap">{selected.message}</p>
                </section>
                {selected.response && (
                  <section className="grid gap-2 rounded-md bg-muted p-3">
                    <h3 className="text-sm font-medium">
                      Reply from {personName(selected.respondedBy)} · {formatDateTime(selected.respondedAt)}
                    </h3>
                    <p className="text-sm whitespace-pre-wrap">{selected.response}</p>
                  </section>
                )}
                <Separator />
                <ReplyForm key={`${selected._id}-${selected.status}-${selected.respondedAt}`} request={selected} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
