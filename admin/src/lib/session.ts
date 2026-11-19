export interface Session {
  token: string
  refreshToken: string
  tokenExpiresAt: string
}

const KEY = 'wigo-admin-session'

// sessionStorage: the session ends when the tab closes, which suits an admin tool.
// The refresh token is kept here (not only in the backend's HTTP-only cookie)
// because that cookie is SameSite=Strict and won't be sent once the portal is
// hosted on a different site from the API.
export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

export function saveSession(session: Session) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session))
  } catch {
    // storage unavailable (private mode etc.) — session lives in memory only
  }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}
