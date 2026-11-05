import { Badge } from '@/components/ui/badge'
import { humanize } from '@/lib/format'
import { cn } from '@/lib/utils'

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const TONES: Record<string, Tone> = {
  active: 'success',
  approved: 'success',
  delivered: 'success',
  settled: 'success',
  resolved: 'success',
  success: 'success',
  completed: 'success',
  paid: 'success',
  pending: 'warning',
  requested: 'warning',
  open: 'warning',
  escalated: 'warning',
  needs_review: 'warning',
  in_progress: 'info',
  confirmed: 'info',
  preparing: 'info',
  pickUpReady: 'info',
  inTransit: 'info',
  in_transit: 'info',
  processing: 'info',
  provider_succeeded: 'info',
  blocked: 'danger',
  suspended: 'danger',
  rejected: 'danger',
  cancelled: 'danger',
  declined: 'danger',
  failed: 'danger',
  frozen: 'danger',
  closed: 'neutral',
  withdrawn: 'neutral',
}

const TONE_CLASSES: Record<Tone, string> = {
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  warning: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  danger: 'bg-red-500/15 text-red-700 dark:text-red-400',
  info: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  neutral: 'bg-muted text-muted-foreground',
}

export function StatusBadge({ status, label }: { status: string | null | undefined; label?: string }) {
  const tone = (status && TONES[status]) || 'neutral'
  return (
    <Badge variant="secondary" className={cn('border-transparent', TONE_CLASSES[tone])}>
      {label ?? humanize(status)}
    </Badge>
  )
}
