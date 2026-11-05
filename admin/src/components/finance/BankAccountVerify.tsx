import { BadgeCheck, ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { api } from '@/lib/api'
import { formatDateTime, personName } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { BankAccount, BankResolution, NameCheck, PersonRef } from '@/types/admin'

const NAME_CHECK: Record<NameCheck, { label: string; className: string }> = {
  match: { label: 'Names match', className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  partial: { label: 'Partly matches', className: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' },
  mismatch: { label: "Names don't match", className: 'bg-red-500/15 text-red-700 dark:text-red-400' },
  unknown: { label: 'No name to compare', className: 'bg-muted text-muted-foreground' },
}

export function NameCheckBadge({ value, prefix }: { value: NameCheck; prefix?: string }) {
  const v = NAME_CHECK[value]
  return (
    <Badge variant="secondary" className={cn('border-transparent', v.className)}>
      {prefix ? `${prefix}: ` : ''}
      {v.label}
    </Badge>
  )
}

export function VerifiedBadge({ verified }: { verified: boolean }) {
  return verified ? (
    <Badge variant="secondary" className="gap-1 border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
      <BadgeCheck className="size-3" /> Verified
    </Badge>
  ) : (
    <Badge variant="secondary" className="gap-1 border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-400">
      <ShieldAlert className="size-3" /> Unverified
    </Badge>
  )
}

/**
 * One payout account with the verify flow: look it up with the bank, compare
 * the bank's name with what the owner typed and their profile, then verify.
 */
export function BankAccountVerify({
  walletId,
  account,
  invalidate,
}: {
  walletId: string
  account: BankAccount
  invalidate: unknown[][]
}) {
  const [resolution, setResolution] = useState<BankResolution | null>(null)
  const base = `/api/admin/wallets/${walletId}/bank-accounts/${account._id}`

  const resolve = useAdminMutation({
    mutationFn: () => api<{ data: BankResolution }>(`${base}/resolve`, { method: 'POST' }).then((r) => r.data),
    success: (d) => `Bank says: ${d.resolvedName}`,
    onSuccess: setResolution,
  })
  const setVerified = useAdminMutation({
    mutationFn: (verified: boolean) => api(`${base}/verification`, { method: 'PUT', body: { verified } }),
    invalidate,
    onSuccess: () => setResolution(null),
  })

  return (
    <div className="grid gap-3 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium">
            {account.accountName}
            {account.isDefault && <span className="ml-2 text-xs text-muted-foreground">(default)</span>}
          </div>
          <div className="text-muted-foreground">
            {account.bankName} · <span className="font-mono">{account.accountNumber}</span>
          </div>
        </div>
        <VerifiedBadge verified={account.isVerified} />
      </div>

      {account.isVerified && (
        <p className="text-xs text-muted-foreground">
          Bank name “{account.verifiedName}” · verified {formatDateTime(account.verifiedAt)}
          {account.verifiedBy && typeof account.verifiedBy === 'object' ? ` by ${personName(account.verifiedBy as PersonRef)}` : ''}
        </p>
      )}

      {resolution && (
        <div className="grid gap-2 rounded-md bg-muted p-3">
          <div>
            The bank says this account belongs to <span className="font-semibold">{resolution.resolvedName}</span>.
          </div>
          <div className="flex flex-wrap gap-1.5">
            <NameCheckBadge value={resolution.matchesStoredName} prefix={`vs “${resolution.storedName}”`} />
            {resolution.ownerName && <NameCheckBadge value={resolution.matchesOwner} prefix={`vs profile “${resolution.ownerName}”`} />}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!account.bankCode ? (
          <p className="text-xs text-muted-foreground">No bank code on file, so it can't be checked. Ask the owner to re-add it.</p>
        ) : (
          <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate()}>
            {resolve.isPending ? 'Checking…' : 'Check with bank'}
          </Button>
        )}
        {resolution && !account.isVerified && (
          <Button size="sm" disabled={setVerified.isPending} onClick={() => setVerified.mutate(true)}>
            Mark verified
          </Button>
        )}
        {account.isVerified && (
          <Button size="sm" variant="ghost" disabled={setVerified.isPending} onClick={() => setVerified.mutate(false)}>
            Remove verification
          </Button>
        )}
      </div>
    </div>
  )
}
