export interface LoginResponse {
  _id: string
  status: string
  role: string[]
  activeRole: string
  token: string
  refreshToken: string
  tokenExpiresAt: string
}

export interface CurrentUser {
  _id: string
  firstname?: string
  lastname?: string
  email: string
  image?: string
}

export interface MeResponse {
  success: boolean
  data: {
    user: CurrentUser
    roles: string[]
    activeRole: string
  }
}

export interface StatusCount {
  _id: string | null
  count: number
}

export interface OverviewResponse {
  success: boolean
  data: {
    users: { byStatus: StatusCount[]; byRole: StatusCount[] }
    dispatchProfiles: { byStatus: StatusCount[] }
    stores: { byStatus: StatusCount[] }
    orders: { byStatus: StatusCount[]; today: number }
    withdrawals: {
      pending: number
      pendingAmount: number
      inTransit: number
      inTransitAmount: number
    }
  }
}
