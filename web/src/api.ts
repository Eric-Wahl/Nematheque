export type LCH = { l: number; c: number; h: number }

export type Filament = {
  id: number
  uid: string
  brand: string
  material: string
  type: string
  name: string
  colors: string[]
  finishes?: string[]
  density?: number
  diameter?: number
  weight_g?: number
  spool_g?: number
  nozzle_min?: number
  nozzle_max?: number
  bed_min?: number
  bed_max?: number
  chamber_min?: number
  chamber_max?: number
  dry_temp?: number
  dry_hours?: number
  fan_min?: number
  fan_max?: number
  speed_max?: number
  flow_max?: number
  td?: number
  discontinued?: boolean
  families: string[]
  lch: LCH
}

type Tinted = { filament: Filament; label: string; color_name: string; colors: string[]; families: string[]; lch: LCH }

export type Spool = Tinted & {
  id: number
  code: string
  initial_g: number
  remaining_g: number
  spool_g: number | null
  spool_g_auto: boolean
  rack_id: number | null
  slot: number | null
  loaded: boolean
  notes: string
  created_at: string
  updated_at: string
  last_used_at: string | null
  weighed_at: string | null
}

export type PrintedFrom = { id: number; spool_id: number | null; name: string; brand: string; color_name: string; colors: string[]; finishes: string[]; grams: number; taken_g: number }
export type Print = { id: number; title: string; description: string; url: string; failed: boolean; printed_at: string; created_at: string; spools: PrintedFrom[] }

export type Wish = Tinted & { id: number; quantity: number; priority: number; url: string; notes: string; price: number | null; created_at: string }
export type Label = { spool_id: number; url: string; qr_size: number; qr_path: string }
export type Rack = { id: number; name: string; rows: number; cols: number; hidden?: number[]; position: number }
export type User = { id: number; username: string; role: 'admin' | 'user'; disabled: boolean; created_at: string; two_factor: boolean; scan_opens: 'print' | 'weigh'; print_history: boolean }
export type TwoFactor = { available: boolean; enabled: boolean; recovery_codes: number }
export type TwoFactorSetup = { secret: string; uri: string; qr_size: number; qr_path: string }
export type RecoveryCodes = { codes: string[] }
export type Instance = { version: string; setup_required: boolean; registration_open: boolean }
export type Facets = { brands: string[]; materials: string[]; finishes: string[]; families: string[]; version: string; total: number }
export type Share = { id: number; title: string; note: string; show_weight: boolean; url: string; count: number; expires_at: string | null; created_at: string }
export type Token = { id: number; name: string; can_write: boolean; created_at: string; last_used_at: string | null; secret?: string }
export type Export = { app: string; format: number; exported_at: string; catalog: { edited?: boolean; hidden?: boolean }[]; racks: unknown[]; spools: unknown[]; wishlist: unknown[]; prints?: unknown[] }
export type ImportResult = { spools: number; racks: number; wishes: number; prints: number; catalog: number; generic: number }
export type SharedItem = {
  number: number
  brand: string
  material: string
  type: string
  color_name: string
  colors: string[]
  finishes: string[]
  families: string[]
  remaining_g?: number
  initial_g?: number
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public reason = '') {
    super(message)
  }
}

let onSignedOut = () => {}
export const whenSignedOut = (fn: () => void) => (onSignedOut = fn)

export async function api<T = void>(method: string, path: string, body?: unknown, headers?: (h: Headers) => void): Promise<T> {
  let res: Response
  try {
    res = await fetch('/api/v1' + path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'The server cannot be reached. Check your connection')
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onSignedOut()
    throw new ApiError(res.status, data?.error ?? 'Something went wrong', data?.reason)
  }
  headers?.(res.headers)
  return data as T
}

export const get = <T,>(path: string) => api<T>('GET', path)
