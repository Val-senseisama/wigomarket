import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { MoreHorizontal } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatMoney, humanize, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import { WALLET_STATUSES, type Paged, type PersonRef, type Wallet, type WalletLimits, type WalletStatus } from '@/types/admin'

const LIMIT_FIELDS: { key: keyof WalletLimits; label: string }[] = [
  { key: 'dailyWithdrawal', label: 'Daily withdrawal limit' },
  { key: 'monthlyWithdrawal', label: 'Monthly withdrawal limit' },
  { key: 'minimumBalance', label: 'Minimum balance' },
]

function LimitsDialog({ wallet, onClose }: { wallet: Wallet | null; onClose: () => void }) {
  const [values, setValues] = useState<Record<keyof WalletLimits, string>>({
    dailyWithdrawal: '',
    monthlyWithdrawal: '',
    minimumBalance: '',
  })
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  if (wallet && loadedFor !== wallet._id) {
    setLoadedFor(wallet._id)
    setValues({
      dailyWithdrawal: String(wallet.limits?.dailyWithdrawal ?? ''),
      monthlyWithdrawal: String(wallet.limits?.monthlyWithdrawal ?? ''),
      minimumBalance: String(wallet.limits?.minimumBalance ?? ''),
    })
  }

  const save = useAdminMutation({
    mutationFn: (body: Partial<WalletLimits>) => api(`/api/admin/wallets/${wallet?._id}/limits`, { method: 'PUT', body }),
    invalidate: [['admin', 'wallets']],
    onSuccess: onClose,
  })

  const parsed = Object.fromEntries(
    LIMIT_FIELDS.map(({ key }) => [key, values[key].trim() === '' ? undefined : Number(values[key])]),
  ) as Partial<WalletLimits>
  const invalid = Object.values(parsed).some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))
  const changed = wallet
    ? (Object.keys(parsed) as (keyof WalletLimits)[]).filter((k) => parsed[k] !== undefined && parsed[k] !== wallet.limits?.[k])
    : []

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (invalid || changed.length === 0) return
    save.mutate(Object.fromEntries(changed.map((k) => [k, parsed[k]])))
  }

  return (
    <Dialog open={!!wallet} onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Withdrawal limits</DialogTitle>
            <DialogDescription>{wallet && personName(wallet.user as PersonRef)} · amounts in {wallet?.currency ?? 'NGN'}</DialogDescription>
          </DialogHeader>
          {LIMIT_FIELDS.map(({ key, label }) => (
            <div key={key} className="grid gap-2">
              <Label htmlFor={`limit-${key}`}>{label}</Label>
              <Input
                id={`limit-${key}`}
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={values[key]}
                onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              />
            </div>
          ))}
          {invalid && <p className="text-sm text-destructive">Limits must be non-negative numbers.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalid || changed.length === 0 || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save limits'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function WalletsPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const [editing, setEditing] = useState<Wallet | null>(null)
  const filters = { status: get('status'), search: get('search'), page }

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'wallets', filters],
    queryFn: () => api<Paged<'wallets', Wallet>>(`/api/admin/wallets${qs({ ...filters, limit: 20 })}`),
    placeholderData: keepPreviousData,
  })
  const wallets = data?.data.wallets ?? []

  const setStatus = useAdminMutation({
    mutationFn: (v: { id: string; status: WalletStatus; reason: string }) =>
      api(`/api/admin/wallets/${v.id}/status`, { method: 'PUT', body: { status: v.status, reason: v.reason || undefined } }),
    invalidate: [['admin', 'wallets']],
  })

  return (
    <>
      <PageHeader title="Wallets" description="Seller and rider wallets, sorted by balance." />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Owner name, email or phone" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={WALLET_STATUSES} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Owner</TableHead>
              <TableHead>Roles</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead className="text-right">Daily limit</TableHead>
              <TableHead className="text-right">Monthly limit</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={wallets.length === 0} emptyText="No wallets match this filter." />
            {wallets.map((w) => {
              const user = w.user as PersonRef | null
              const userId = refId(user)
              return (
                <TableRow key={w._id}>
                  <TableCell>
                    <Link className="font-medium underline-offset-4 hover:underline" to={`/wallets/${w._id}`}>
                      {personName(user)}
                    </Link>
                    <div className="text-xs text-muted-foreground">{user?.email}</div>
                  </TableCell>
                  <TableCell>{user?.role?.map(humanize).join(', ') || '—'}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatMoney(w.balance, w.currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(w.limits?.dailyWithdrawal, w.currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(w.limits?.monthlyWithdrawal, w.currency)}</TableCell>
                  <TableCell>
                    <StatusBadge status={w.status} />
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label="Wallet actions">
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem asChild>
                          <Link to={`/wallets/${w._id}`}>Open wallet</Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setEditing(w)}>Edit limits</DropdownMenuItem>
                        {userId && (
                          <DropdownMenuItem asChild>
                            <Link to={`/ledger?userId=${userId}`}>View transactions</Link>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>Set status</DropdownMenuLabel>
                        {WALLET_STATUSES.filter((s) => s !== w.status).map((s) => (
                          <DropdownMenuItem
                            key={s}
                            variant={s === 'active' ? 'default' : 'destructive'}
                            onSelect={() =>
                              confirm.ask(
                                {
                                  title: `${s === 'active' ? 'Reactivate' : humanize(s)} this wallet?`,
                                  description:
                                    s === 'active'
                                      ? 'The owner can withdraw again.'
                                      : 'The owner will not be able to withdraw while the wallet is not active.',
                                  destructive: s !== 'active',
                                  reason: s === 'active' ? 'optional' : 'required',
                                  confirmLabel: s === 'active' ? 'Reactivate' : humanize(s),
                                },
                                (reason) => setStatus.mutateAsync({ id: w._id, status: s, reason }),
                              )
                            }
                          >
                            {humanize(s)}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}
      <LimitsDialog wallet={editing} onClose={() => setEditing(null)} />
      {confirm.dialog}
    </>
  )
}
