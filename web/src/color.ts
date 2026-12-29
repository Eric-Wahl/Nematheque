import type { LCH } from './api'

export const FAMILY_SWATCH: Record<string, string> = {
  red: '#d93636', orange: '#f28322', yellow: '#f2cc30', green: '#3fa34d', teal: '#23a8a8', blue: '#2f62d9', purple: '#7c45c9',
  pink: '#ec7fb0', brown: '#7a4b2a', beige: '#d9c3a0', white: '#ffffff', grey: '#8c8c8c', black: '#161616',
}

/** One flat colour, a smooth gradient, or one slice per colour. */
export function paint(colors: string[], smooth: boolean, linear = false): string {
  if (colors.length < 2) return colors[0] ?? '#888'
  const kind = linear ? 'linear-gradient(90deg,' : 'conic-gradient('
  if (smooth) return `${kind}${linear ? colors.join(',') : [...colors, colors[0]].join(',')})`
  const step = 100 / colors.length
  return `${kind}${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(',')})`
}

function toRgb({ l, c, h }: LCH): number[] {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ]
}

/** Closest displayable colour with the same lightness and hue. */
export function lchToHex(color: LCH): string {
  let c = color.c
  let rgb = toRgb({ ...color, c })
  while (c > 0 && rgb.some((v) => v < -0.001 || v > 1.001)) {
    c = Math.max(0, c - 0.005)
    rgb = toRgb({ ...color, c })
  }
  return (
    '#' +
    rgb
      .map((v) => {
        const x = Math.min(1, Math.max(0, v))
        const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
        return Math.round(s * 255).toString(16).padStart(2, '0')
      })
      .join('')
  )
}

export function hexToLch(hex: string): LCH {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const L = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const M = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const S = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const A = 1.9779984951 * L - 2.428592205 * M + 0.4505937099 * S
  const B = 0.0259040371 * L + 0.7827717662 * M - 0.808675766 * S
  return { l: 0.2104542553 * L + 0.793617785 * M - 0.0040720468 * S, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
}

/** Same weighting as the catalog search on the server. */
export function distance(x: LCH, y: LCH): number {
  const rad = Math.PI / 180
  return (
    0.5 * (x.l - y.l) ** 2 +
    (x.c * Math.cos(x.h * rad) - y.c * Math.cos(y.h * rad)) ** 2 +
    (x.c * Math.sin(x.h * rad) - y.c * Math.sin(y.h * rad)) ** 2
  )
}

export const isNeutral = (c: LCH) => c.c < 0.04
export const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)

export const HARMONIES = {
  Complementary: [180],
  Triadic: [120, 240],
  Analogous: [32, 328],
} as const
export type Harmony = keyof typeof HARMONIES

/** Hue sweep first, then neutrals from light to dark. Mirrors SortKey on the server. */
export function colorKey(c: LCH): number {
  if (c.c < 0.03 || c.l < 0.26 || (c.l > 0.93 && c.c < 0.04)) return 1000 + (1 - c.l) * 100
  return Math.floor(((c.h - 15 + 360) % 360) / 12) * 12 + (1 - c.l)
}
