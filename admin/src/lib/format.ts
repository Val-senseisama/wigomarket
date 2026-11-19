const naira = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' })
const count = new Intl.NumberFormat('en-NG')

export const formatNaira = (amount: number) => naira.format(amount)
export const formatCount = (n: number) => count.format(n)

/** "pending_approval" → "Pending approval" */
export function humanize(value: string | null | undefined) {
  if (!value) return 'Unknown'
  const s = value.replace(/[_-]+/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const dateTime = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
const dateOnly = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium' })

export function formatDateTime(value: string | Date | null | undefined) {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : dateTime.format(d)
}

export function formatDate(value: string | Date | null | undefined) {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : dateOnly.format(d)
}

export function formatMoney(amount: number | null | undefined, currency = 'NGN') {
  if (amount === null || amount === undefined) return '—'
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency }).format(amount)
  } catch {
    return `${currency} ${amount}`
  }
}

interface Named {
  fullName?: string
  firstname?: string
  lastname?: string
  email?: string
}

/** Display name for a populated user ref (or the raw id when not populated). */
export function personName(p: Named | string | null | undefined) {
  if (!p) return '—'
  if (typeof p === 'string') return p
  return p.fullName || [p.firstname, p.lastname].filter(Boolean).join(' ') || p.email || '—'
}

export function refId(p: { _id: string } | string | null | undefined) {
  if (!p) return null
  return typeof p === 'string' ? p : p._id
}
