import { hexToLch } from './color'

/**
 * What a finish adds over the colour of a spool. Shared by the page (CSS) and the
 * pictures (canvas), so both always look the same.
 *
 * sheen: light around the disc, as [turn, strength]. Above 0 is white, below is black.
 * path:  a texture on a 100 x 100 disc, filled, or stroked when `line` is set. It is white,
 *        or black once the colour is lighter than `lightFrom`.
 * pits:  a second texture that is always black, for a rough surface.
 */
type Look = { sheen?: [number, number][]; path?: string; pits?: string; line?: number; alpha?: number; lightFrom?: number }

const range = (n: number) => Array.from({ length: n }, (_, i) => i)

const checks = range(36)
  .filter((i) => (i + Math.floor(i / 6)) % 2)
  .map((i) => `M${((i % 6) * 50) / 3} ${(Math.floor(i / 6) * 50) / 3}h16.67v16.67h-16.67z`)
  .join('')

// Always the same sequence, so a finish never changes between two visits.
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One mark per cell of an n x n grid, each at a random place in its cell: even, but never regular. */
function scatter(n: number, seed: number, mark: (x: number, y: number, roll: () => number) => string) {
  const roll = dice(seed)
  return range(n * n)
    .map((i) => mark((((i % n) + roll()) * 100) / n, ((Math.floor(i / n) + roll()) * 100) / n, roll))
    .join('')
}
const at = (v: number) => Math.round(v * 10) / 10

// Short chopped fibers, in every direction.
const fibers = (n: number, seed: number, length: number) =>
  scatter(n, seed, (x, y, roll) => {
    const turn = roll() * Math.PI
    const size = length * (0.4 + roll())
    return `M${at(x)} ${at(y)}l${at(Math.cos(turn) * size)} ${at(Math.sin(turn) * size)}`
  })

// Each vein is a closed shape, so it swells and thins out like the real thing.
const veins =
  'M-2 40C12 34 20 20 34 17S58 10 68 -2L74 -2C62 14 50 17 37 22S16 41 -2 46z' +
  'M8 88C22 82 24 66 38 62S62 60 72 46S88 30 102 27L102 30C90 34 84 42 76 51S56 66 42 67S28 86 8 88z' +
  'M44 102C52 92 62 92 70 84S86 66 102 64L102 69C88 71 82 80 74 88S58 96 50 102z' +
  'M70 50C78 56 80 62 79 74C76 66 76 60 68 53z'

// Mostly dust, with a few larger flakes.
const glints = scatter(11, 7, (x, y, roll) => {
  const r = at(0.5 + roll() ** 4 * 1.3)
  return `M${at(x)} ${at(y - r)}l${r} ${r}l${-r} ${r}l${-r} ${-r}z`
})

// The first match wins: what the plastic is made of says more than how it shines.
const LOOKS: [string, Look][] = [
  ['carbon fiber', { path: fibers(17, 3, 2.6), pits: fibers(17, 11, 2.6), line: 1.3, alpha: 0.26 }],
  ['glass fiber', { path: fibers(12, 5, 4.5), line: 0.9, alpha: 0.26 }],
  ['translucent', { path: checks, alpha: 0.2 }],
  ['marble', { path: veins, alpha: 0.34 }],
  ['sparkle', { path: glints, alpha: 0.58, lightFrom: 0.9 }],
  ['wood', { path: 'M0 14Q30 6 55 14T100 12M0 28Q25 20 50 27T100 26M0 42Q20 36 40 40M60 40Q80 44 100 40M0 57Q20 62 40 59M60 59Q80 54 100 57M0 72Q30 80 55 73T100 74M0 86Q30 92 55 87T100 88', line: 2.2, alpha: 0.24 }],
  ['silk', { sheen: [[0, 0], [0.11, 0.5], [0.24, 0], [0.36, -0.2], [0.5, 0], [0.61, 0.5], [0.74, 0], [0.86, -0.2], [1, 0]] }],
  ['metal', {
    sheen: [[0, 0.05], [0.06, -0.1], [0.12, 0.3], [0.18, -0.06], [0.3, 0.08], [0.4, -0.12], [0.5, 0.05], [0.56, -0.1], [0.62, 0.3], [0.68, -0.06], [0.8, 0.08], [0.9, -0.12], [1, 0.05]],
    path: [19, 23.5, 27, 32, 35.5, 40, 44.5].map((r) => `M${50 - r} 50a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`).join(''), line: 0.8, alpha: 0.08,
  }],
]

const lookOf = (finishes?: string[]) => (finishes?.length ? LOOKS.find(([name]) => finishes.includes(name)) : undefined)
const shade = (v: number) => (v < 0 ? `rgba(0,0,0,${-v})` : `rgba(255,255,255,${v})`)

/** Black shows more than white at the same strength, so it is used thinner. */
function inkFor({ alpha = 1, lightFrom = 0.72 }: Look, colors: string[]) {
  const light = colors.reduce((sum, c) => sum + hexToLch(c).l, 0) / colors.length
  return light > lightFrom ? { ink: 'black', opacity: alpha * 0.7 } : { ink: 'white', opacity: alpha }
}

const made = new Map<string, string>()

/** CSS background layers to put in front of the colour. Empty for a plain finish. */
export function finishLayers(finishes: string[] | undefined, colors: string[]): string {
  const found = lookOf(finishes)
  if (!found) return ''
  const [name, look] = found
  const { sheen, path, pits, line } = look
  const { ink, opacity } = inkFor(look, colors)
  const key = `${name}-${ink}`
  let css = made.get(key)
  if (css === undefined) {
    css = ''
    if (path) {
      const shape = (d: string, color: string) => `<path d='${d}' ${line ? `fill='none' stroke='${color}' stroke-width='${line}'` : `fill='${color}'`} opacity='${opacity}'/>`
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>${shape(path, ink)}${pits ? shape(pits, 'black') : ''}</svg>`
      // Kept once on the page: a texture is long, and a rack can hold many spools of it.
      const id = `--${key.replace(' ', '-')}`
      document.documentElement.style.setProperty(id, `url("data:image/svg+xml,${encodeURIComponent(svg)}")`)
      css += `var(${id}) center/100% 100%,`
    }
    if (sheen) css += `conic-gradient(${sheen.map(([turn, v]) => `${shade(v)} ${turn * 100}%`).join(',')}),`
    made.set(key, css)
  }
  return css
}

/** The same look on a canvas, over a disc that is already painted. */
export function drawFinish(c: CanvasRenderingContext2D, x: number, y: number, r: number, finishes: string[] | undefined, colors: string[]) {
  const found = lookOf(finishes)
  if (!found) return
  const { sheen, path, pits, line } = found[1]
  c.save()
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.clip()
  if (sheen) {
    const light = c.createConicGradient(-Math.PI / 2, x, y)
    for (const [turn, v] of sheen) light.addColorStop(turn, shade(v))
    c.fillStyle = light
    c.fillRect(x - r, y - r, r * 2, r * 2)
  }
  if (path) {
    c.translate(x - r, y - r)
    c.scale(r / 50, r / 50)
    const { ink, opacity } = inkFor(found[1], colors)
    c.globalAlpha = opacity
    c.fillStyle = c.strokeStyle = ink
    c.lineWidth = line ?? 1
    if (line) c.stroke(new Path2D(path))
    else c.fill(new Path2D(path))
    if (pits) {
      c.strokeStyle = '#000'
      c.stroke(new Path2D(pits))
    }
  }
  c.restore()
}
