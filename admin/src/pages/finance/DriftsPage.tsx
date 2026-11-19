import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FilterBar, FilterSelect } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import type { Pagination, WalletDrift } from '@/types/admin'

type Next = 'investigating' | 'resolved' | 'accepted'
const NEXT_LABEL: Record<Next, string> = { investigating: 'Investigating', resolved: 'Resolved', accepted: 'Accepted' }

function CloseDialog({ drift, onClose }: { drift: WalletDrift | null; onClose: () => void }) {
  const [status, setStatus] = useState<Next>('resolved')
  const [notes, setNotes] = useState('')
  const update = useAdminMutation({
    mutationFn: () => api(`/api/admin/wallet-drifts/${drift?._id}`, { method: 'PUT', body: { status, resolutionNotes: notes.trim() || undefined } }),
    invalidate: [['admin', 'drifts'], ['admin', 'wallets']],
    onSuccess: () => {
      setNotes('')
      onClose()
    },
  })
  const needsNotes = status !== 'investigating' && !notes.trim()

  return (
    <Dialog open={!!drift} onOpenChange={(o) => !o && !update.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Update drift</DialogTitle>
          <DialogDescription>
            Resolved: you fixed it (e.g. with an adjustment on the wallet page). Accepted: it's understood and no change is needed.
          </DialogDescription>
        </DialogHeader>
        <Tabs value={status} onValueChange={(v) => setStatus(v as Next)}>
          <TabsList>
            {(Object.keys(NEXT_LABEL) as Next[]).filter((s) => s !== drift?.status).map((s) => (
              <TabsTrigger key={s} value={s}>
                {NEXT_LABEL[s]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="grid gap-2">
          <Label htmlFor="drift-notes">Notes{status === 'investigating' && <span className="text-muted-foreground"> (optional)</span>}</Label>
          <Textarea id="drift-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button disabled={needsNotes || update.isPending} onClick={() => update.mutate()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default function DriftsPage() {
  const { get, set, page, setPage } = useListParams()
  const status = get('status')
  const [editing, setEditing] = useState<WalletDrift | null>(null)

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'drifts', { status, page }],
    queryFn: () =>
      api<{ data: { drifts: WalletDrift[]; pagination: Pagination; counts: { open: number; investigating: number } } }>(
        `/api/admin/wallet-drifts${qs({ status, page, limit: 20 })}`,
      ).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const drifts = data?.drifts ?? []

  return (
    <>
      <PageHeader
        title="Wallet drift"
        description={
          data
            ? `${data.counts.open} open · ${data.counts.investigating} investigating. Found when a wallet balance doesn't match its ledger entries.`
            : "Wallets whose balance doesn't match their ledger entries."
        }
      />
      <FilterBar>
        <FilterSelect label="Status" value={status} onChange={(v) => set('status', v)} options={['open', 'investigating', 'resolved', 'accepted']} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Owner</TableHead>
              <TableHead className="text-right">Wallet</TableHead>
              <TableHead className="text-right">Ledger</TableHead>
              <TableHead className="text-right">Difference</TableHead>
              <TableHead>Seen</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={drifts.length === 0} emptyText="No drift. Every wallet matches the ledger." />
            {drifts.map((d) => (
              <TableRow key={d._id}>
                <TableCell>
                  <Link to={`/wallets/${d.wallet}`} className="font-medium underline-offset-4 hover:underline">
                    {personName(d.user)}
                  </Link>
                  {d.resolutionNotes && <div className="max-w-64 truncate text-xs text-muted-foreground" title={d.resolutionNotes}>{d.resolutionNotes}</div>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(d.walletBalance)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(d.ledgerBalance)}</TableCell>
                <TableCell className="text-right font-medium text-destructive tabular-nums">{formatMoney(d.drift)}</TableCell>
                <TableCell className="text-xs whitespace-nowrap">
                  {formatDateTime(d.lastDetectedAt)}
                  <div className="text-muted-foreground">{d.occurrences}× since {formatDateTime(d.firstDetectedAt)}</div>
                </TableCell>
                <TableCell>
                  <StatusBadge status={d.status === 'open' ? 'pending' : d.status === 'investigating' ? 'in_progress' : 'resolved'} label={d.status} />
                </TableCell>
                <TableCell>
                  {(d.status === 'open' || d.status === 'investigating') && (
                    <Button size="sm" variant="outline" onClick={() => setEditing(d)}>
                      Update
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
      <CloseDialog key={editing?._id} drift={editing} onClose={() => setEditing(null)} />
    </>
  )
}
