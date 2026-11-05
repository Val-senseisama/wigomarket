import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Scale } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { BankAccountVerify } from '@/components/finance/BankAccountVerify'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, personName, refId } from '@/lib/format'
import type { WalletDetail } from '@/types/admin'

const newKey = () => crypto.randomUUID().replace(/-/g, '')

function AdjustmentForm({ walletId, currency, balance }: { walletId: string; currency: string; balance: number }) {
  const confirm = useConfirm()
  const [direction, setDirection] = useState<'credit' | 'debit'>('credit')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  // One key per intended adjustment: a retried or double-sent request is
  // applied once. A new key is drawn only after a success.
  const [idempotencyKey, setKey] = useState(newKey)

  const adjust = useAdminMutation({
    mutationFn: () =>
      api<{ message: string }>(`/api/admin/wallets/${walletId}/adjustments`, {
        method: 'POST',
        body: { direction, amount: Number(amount), reason: reason.trim(), idempotencyKey },
      }),
    invalidate: [['admin', 'wallets'], ['admin', 'ledger']],
    onSuccess: () => {
      setAmount('')
      setReason('')
      setKey(newKey())
    },
  })

  const value = Number(amount)
  const valid = amount.trim() !== '' && Number.isFinite(value) && value > 0 && /^\d+(\.\d{1,2})?$/.test(amount.trim()) && reason.trim()

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!valid) return
    const money = formatMoney(value, currency)
    confirm.ask(
      {
        title: direction === 'credit' ? `Credit ${money}?` : `Debit ${money}?`,
        description:
          direction === 'credit'
            ? `Adds ${money} to this wallet (booked as an operating expense). The owner can withdraw it.`
            : `Takes ${money} out of this wallet (booked as platform revenue). Balance after: ${formatMoney((Math.round(balance * 100) - Math.round(value * 100)) / 100, currency)}.`,
        destructive: direction === 'debit',
        confirmLabel: direction === 'credit' ? 'Credit wallet' : 'Debit wallet',
      },
      () => adjust.mutateAsync(),
    )
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3">
      <Tabs value={direction} onValueChange={(v) => setDirection(v as 'credit' | 'debit')}>
        <TabsList>
          <TabsTrigger value="credit">Credit</TabsTrigger>
          <TabsTrigger value="debit">Debit</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="grid gap-2">
        <Label htmlFor="adj-amount">Amount ({currency})</Label>
        <Input id="adj-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="adj-reason">Reason</Label>
        <Textarea id="adj-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Shown on the ledger entry and in the audit log" />
      </div>
      <div>
        <Button type="submit" variant={direction === 'debit' ? 'destructive' : 'default'} disabled={!valid || adjust.isPending}>
          {direction === 'credit' ? 'Credit wallet' : 'Debit wallet'}
        </Button>
      </div>
      {confirm.dialog}
    </form>
  )
}

export default function WalletDetailPage() {
  const { id = '' } = useParams()
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'wallets', id],
    queryFn: () => api<{ data: WalletDetail }>(`/api/admin/wallets/${id}`).then((r) => r.data),
  })

  const reconcile = useAdminMutation({
    mutationFn: () => api<{ message: string }>(`/api/admin/wallets/${id}/reconcile`, { method: 'POST' }),
    invalidate: [['admin', 'wallets', id], ['admin', 'drifts']],
  })

  if (isPending) return <Skeleton className="h-96" />
  if (error) return <p className="text-sm text-destructive">{errorMessage(error)}</p>

  const { wallet, reconciliation, pendingWithdrawals } = data
  const owner = wallet.user
  const ownerId = refId(owner)
  const money = (n: number | undefined) => formatMoney(n, wallet.currency)
  const drifting = reconciliation.driftKobo !== 0

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
        <Link to="/wallets">
          <ArrowLeft />
          Wallets
        </Link>
      </Button>
      <PageHeader
        title={personName(owner)}
        description={owner?.email}
        actions={
          <>
            <StatusBadge status={wallet.status} />
            {ownerId && (
              <Button variant="outline" size="sm" asChild>
                <Link to={`/ledger?userId=${ownerId}`}>Transactions</Link>
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid content-start gap-4 lg:col-span-2">
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader>
                <CardDescription>Balance</CardDescription>
                <CardTitle className="text-2xl tabular-nums">{money(wallet.balance)}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader>
                <CardDescription>Per the ledger</CardDescription>
                <CardTitle className={drifting ? 'text-2xl text-destructive tabular-nums' : 'text-2xl tabular-nums'}>
                  {money(reconciliation.ledgerBalance)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                {drifting ? (
                  <span className="text-destructive">Off by {money(reconciliation.driftKobo / 100)}</span>
                ) : (
                  <span className="text-muted-foreground">Matches the wallet</span>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardDescription>Pending withdrawals</CardDescription>
                <CardTitle className="text-2xl tabular-nums">{pendingWithdrawals}</CardTitle>
              </CardHeader>
              {pendingWithdrawals > 0 && (
                <CardContent className="text-sm">
                  <Link className="underline underline-offset-4" to={`/withdrawals?search=${encodeURIComponent(owner?.email ?? '')}`}>
                    View
                  </Link>
                </CardContent>
              )}
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Payout bank accounts</CardTitle>
              <CardDescription>Withdrawals are paid to the default account. Check it with the bank before approving.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {wallet.bankAccounts.length === 0 && <p className="text-sm text-muted-foreground">No bank accounts added.</p>}
              {wallet.bankAccounts.map((a) => (
                <BankAccountVerify key={a._id} walletId={wallet._id} account={a} invalidate={[['admin', 'wallets'], ['admin', 'bank-accounts'], ['admin', 'verifications'], ['admin', 'withdrawals']]} />
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList>
                <DetailItem label="Owner">
                  {ownerId ? (
                    <Link className="underline underline-offset-4" to={`/users/${ownerId}`}>
                      {personName(owner)}
                    </Link>
                  ) : (
                    '—'
                  )}
                </DetailItem>
                <DetailItem label="Daily limit">{money(wallet.limits?.dailyWithdrawal)}</DetailItem>
                <DetailItem label="Monthly limit">{money(wallet.limits?.monthlyWithdrawal)}</DetailItem>
                <DetailItem label="Minimum balance">{money(wallet.limits?.minimumBalance)}</DetailItem>
                <DetailItem label="Withdrawn today">{money(wallet.withdrawalStats?.dailyWithdrawn?.amount ?? 0)}</DetailItem>
                <DetailItem label="Withdrawn this month">{money(wallet.withdrawalStats?.monthlyWithdrawn?.amount ?? 0)}</DetailItem>
                <DetailItem label="Total earned">{money(wallet.metadata?.totalEarnings ?? 0)}</DetailItem>
                <DetailItem label="Last activity">{formatDateTime(wallet.metadata?.lastTransactionAt)}</DetailItem>
              </DetailList>
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Reconciliation</CardTitle>
              <CardDescription>Runs nightly at 02:00. Check this wallet now.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {reconciliation.openDrift && (
                <p>
                  Open drift record ({reconciliation.openDrift.status}), first seen {formatDateTime(reconciliation.openDrift.firstDetectedAt)}.{' '}
                  <Link className="underline underline-offset-4" to="/drifts">
                    Review
                  </Link>
                </p>
              )}
              <Button variant="outline" size="sm" disabled={reconcile.isPending} onClick={() => reconcile.mutate()}>
                <Scale />
                {reconcile.isPending ? 'Checking…' : 'Reconcile now'}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Manual adjustment</CardTitle>
              <CardDescription>Goodwill credits, correcting drift, recovering an overpayment. Booked to the ledger and audited.</CardDescription>
            </CardHeader>
            <CardContent>
              {wallet.status === 'active' ? (
                <AdjustmentForm walletId={wallet._id} currency={wallet.currency} balance={wallet.balance} />
              ) : (
                <p className="text-sm text-muted-foreground">Reactivate the wallet to adjust its balance.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  )
}
