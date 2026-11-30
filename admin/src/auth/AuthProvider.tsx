import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ApiError, api, setUnauthorizedHandler } from '@/lib/api'
import { clearSession, loadSession, saveSession } from '@/lib/session'
import type { CurrentUser, LoginResponse, MeResponse } from '@/types/api'

interface AuthContextValue {
  user: CurrentUser | null
  /** True while restoring a session from storage on first load. */
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

async function fetchAdmin(): Promise<CurrentUser> {
  const me = await api<MeResponse>('/api/user/me')
  if (!me.data.roles.includes('admin')) {
    throw new ApiError(403, 'This account does not have admin access.')
  }
  // /api/admin/* requires the admin role to be the *active* role.
  if (me.data.activeRole !== 'admin') {
    await api('/api/user/change-role', { method: 'PUT', body: { role: 'admin' } })
  }
  return me.data.user
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [user, setUser] = useState<CurrentUser | null>(null)
  const [loading, setLoading] = useState(() => loadSession() !== null)

  const reset = useCallback(() => {
    clearSession()
    setUser(null)
    queryClient.clear()
  }, [queryClient])

  useEffect(() => {
    setUnauthorizedHandler(reset)
    return () => setUnauthorizedHandler(null)
  }, [reset])

  // Restore an existing session on reload.
  useEffect(() => {
    if (!loadSession()) return
    fetchAdmin()
      .then(setUser)
      .catch(reset)
      .finally(() => setLoading(false))
  }, [reset])

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api<LoginResponse>('/api/user/login', {
        method: 'POST',
        body: { email, password },
        anonymous: true,
      })
      if (!res.role.includes('admin')) {
        throw new ApiError(403, 'This account does not have admin access.')
      }
      saveSession({
        token: res.token,
        refreshToken: res.refreshToken,
        tokenExpiresAt: res.tokenExpiresAt,
      })
      try {
        setUser(await fetchAdmin())
      } catch (err) {
        reset()
        throw err
      }
    },
    [reset],
  )

  const logout = useCallback(async () => {
    try {
      // Revokes this device's session server-side.
      await api('/api/user/logout', {
        method: 'POST',
        body: { refreshToken: loadSession()?.refreshToken ?? '' },
      })
    } catch {
      // Clearing the local session is what matters.
    }
    reset()
  }, [reset])

  const value = useMemo(() => ({ user, loading, login, logout }), [user, loading, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
