import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatCount } from '@/lib/format'

export function PaginationBar({
  page,
  pages,
  total,
  hasMore,
  onPageChange,
}: {
  page: number
  pages?: number
  total?: number
  hasMore?: boolean
  onPageChange: (page: number) => void
}) {
  const canNext = hasMore ?? (pages !== undefined && page < pages)
  if (page <= 1 && !canNext) {
    return total !== undefined ? (
      <p className="py-3 text-sm text-muted-foreground">{formatCount(total)} total</p>
    ) : null
  }

  return (
    <div className="flex items-center justify-between gap-4 py-3 text-sm text-muted-foreground">
      <span>
        Page {page}
        {pages ? ` of ${pages}` : ''}
        {total !== undefined ? ` · ${formatCount(total)} total` : ''}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft />
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={!canNext} onClick={() => onPageChange(page + 1)}>
          Next
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
