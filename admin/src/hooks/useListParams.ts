import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * List filters stored in the URL, so a filtered view survives reloads and can
 * be shared. Changing a filter resets `page` to 1 unless `resetPage: false`
 * (used for UI state like which row's panel is open).
 */
export function useListParams() {
  const [params, setParams] = useSearchParams()

  const get = useCallback((key: string) => params.get(key) ?? '', [params])
  const page = Math.max(1, Number(params.get('page')) || 1)

  const set = useCallback(
    (key: string, value: string | null, { resetPage = key !== 'page' } = {}) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          if (value) next.set(key, value)
          else next.delete(key)
          if (resetPage) next.delete('page')
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const setPage = useCallback((p: number) => set('page', p > 1 ? String(p) : null), [set])

  return { get, set, page, setPage }
}
