import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Spool } from './api'
import { colorKey } from './color'
import { g, kg, maker, open, title } from './store'
import { Segmented, Spin } from './ui'

// One slice per spool: as wide as the spool is big, as long as it is full.
const INNER = 62
const OUTER = 100
const TURN = Math.PI * 2

type Mode = 'color' | 'material' | 'brand'
type Slice = { from: number; to: number }
type Group = Slice & { name: string }

const brandOf = (s: Spool) => maker(s) || 'Other brands'

function arrange(list: Spool[], mode: Mode) {
  const sorted = list.slice().sort((a, b) => colorKey(a.lch) - colorKey(b.lch) || a.id - b.id)
  const groups = new Map<string, Spool[]>()
  for (const s of sorted) {
    const k = mode === 'color' ? '' : mode === 'material' ? s.filament.material : brandOf(s)
    groups.set(k, [...(groups.get(k) ?? []), s])
  }
  const size = (l: Spool[]) => l.reduce((n, s) => n + s.initial_g, 0)
  const ordered = [...groups].sort((a, b) => size(b[1]) - size(a[1]))
  const pause = ordered.length > 1 ? Math.min(0.05, 1.2 / ordered.length) : 0
  const unit = (TURN - pause * ordered.length) / size(list)
  const slices = new Map<number, Slice>()
  const labels: Group[] = []
  let at = pause / 2
  for (const [name, members] of ordered) {
    const from = at
    for (const s of members) slices.set(s.id, { from: at, to: (at += s.initial_g * unit) })
    if (name) labels.push({ name, from, to: at })
    at += pause
  }
  return { slices, labels }
}

const point = (r: number, a: number) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`

function sector({ from, to }: Slice, r0: number, r1: number) {
  const gap = Math.min(0.014, (to - from) * 0.22) / 2
  const [a, b] = [from + gap, Math.max(from + gap, Math.min(to - gap, from + TURN - 0.001))]
  const big = b - a > Math.PI ? 1 : 0
  return `M${point(r0, a)}L${point(r1, a)}A${r1} ${r1} 0 ${big} 1 ${point(r1, b)}L${point(r0, b)}A${r0} ${r0} 0 ${big} 0 ${point(r0, a)}Z`
}

/** Text runs along the ring, and is turned around in the lower half so that it is never upside down. */
function textArc({ from, to }: Slice) {
  const mid = (from + to) / 2
  const low = mid > Math.PI / 2 && mid < Math.PI * 1.5
  const r = low ? OUTER + 10.5 : OUTER + 6
  const big = to - from > Math.PI ? 1 : 0
  const end = Math.min(to, from + TURN - 0.001)
  return low ? `M${point(r, end)}A${r} ${r} 0 ${big} 0 ${point(r, from)}` : `M${point(r, from)}A${r} ${r} 0 ${big} 1 ${point(r, end)}`
}

const still = matchMedia('(prefers-reduced-motion: reduce)')

export function Wheel({ spools }: { spools: Spool[] }) {
  const [mode, setMode] = useState<Mode>('color')
  const [picked, setPicked] = useState<number | null>(null)
  const [seen, setSeen] = useState(false)
  const svg = useRef<SVGSVGElement>(null)
  const shown = useRef(new Map<number, Slice>()) // where each slice is right now
  const open_ = useRef(0) // 0 closed, 1 fully grown

  const list = useMemo(() => spools.filter((s) => s.remaining_g > 0), [spools])
  const { slices, labels } = useMemo(() => arrange(list, mode), [list, mode])
  const order = useMemo(() => [...slices].sort((a, b) => a[1].from - b[1].from).map(([id]) => id), [slices])
  const spool = list.find((s) => s.id === picked)
  const total = list.reduce((n, s) => n + s.remaining_g, 0)

  // It grows when it comes into view, not before.
  useEffect(() => {
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && (setSeen(true), io.disconnect()), { threshold: 0.25 })
    io.observe(svg.current!)
    return () => io.disconnect()
  }, [])

  useLayoutEffect(() => {
    const byId = new Map(list.map((s) => [s.id, s]))
    const start = new Map([...slices].map(([id, s]) => [id, shown.current.get(id) ?? s]))
    const grown = open_.current
    const draw = (t: number) => {
      const ease = 1 - (1 - t) ** 4
      open_.current = seen ? grown + (1 - grown) * ease : 0
      for (const el of svg.current!.querySelectorAll<SVGGElement>('[data-id]')) {
        const id = Number(el.dataset.id)
        const s = byId.get(id)
        const a = start.get(id)
        const b = slices.get(id)
        if (!s || !a || !b) continue
        const now = { from: a.from + (b.from - a.from) * ease, to: a.to + (b.to - a.to) * ease }
        shown.current.set(id, now)
        // The slices open one after the other around the wheel.
        const wave = Math.min(1, Math.max(0, open_.current * 1.6 - (now.from / TURN) * 0.6))
        const reach = Math.max(2.5, (OUTER - INNER) * Math.min(1, s.remaining_g / s.initial_g)) * wave
        el.children[0].setAttribute('d', sector(now, INNER, OUTER))
        s.colors.forEach((_, i, all) => el.children[i + 1]?.setAttribute('d', sector(now, INNER + (reach * i) / all.length, INNER + (reach * (i + 1)) / all.length)))
      }
    }
    if (still.matches || !seen) return draw(1)
    let frame = 0
    let begin = 0
    const length = grown < 1 ? 1300 : 750
    const tick = (now: number) => {
      begin ||= now
      const t = Math.min(1, (now - begin) / length)
      draw(t)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    draw(0)
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [slices, list, seen])

  const under = (e: PointerEvent | MouseEvent): number | null => {
    const box = svg.current!.getBoundingClientRect()
    const view = svg.current!.viewBox.baseVal.width
    const x = ((e.clientX - box.left) / box.width - 0.5) * view
    const y = ((e.clientY - box.top) / box.height - 0.5) * view
    const r = Math.hypot(x, y)
    if (r < INNER - 6 || r > OUTER + 8) return null
    const a = (Math.atan2(x, -y) + TURN) % TURN
    return order.find((id) => a >= slices.get(id)!.from && a < slices.get(id)!.to) ?? null
  }

  const step = (by: number) => setPicked(order[(order.indexOf(picked ?? -1) + by + order.length + (picked === null && by < 0 ? 1 : 0)) % order.length])

  return (
    <div class="wheel">
      <Segmented
        label="Arrange the wheel by"
        value={mode}
        onValue={setMode}
        options={[
          { value: 'color', label: 'Color' },
          { value: 'material', label: 'Material' },
          { value: 'brand', label: 'Brand' },
        ]}
      />
      <div class="dial">
        <svg
          ref={svg}
          viewBox="-114 -114 228 228"
          class={spool ? 'picking' : ''}
          tabIndex={0}
          role="group"
          aria-label={`${list.length} spools arranged by ${mode}. Use the arrow keys to go through them and Enter to open one.`}
          onPointerMove={(e) => (e.pointerType === 'mouse' || e.buttons) && setPicked(under(e))}
          onPointerDown={(e) => e.pointerType !== 'mouse' && setPicked(under(e))}
          onPointerLeave={(e) => e.pointerType === 'mouse' && setPicked(null)}
          onClick={(e) => {
            // A finger picks first, and opens from the middle.
            const id = under(e)
            if (id !== null && (e as unknown as PointerEvent).pointerType === 'mouse') open({ kind: 'spool', id })
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') step(1)
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') step(-1)
            else if (e.key === 'Enter' && spool) open({ kind: 'spool', id: spool.id })
            else return
            e.preventDefault()
          }}
        >
          {list.map((s) => (
            <g key={s.id} data-id={s.id} class={s.id === picked ? 'on' : ''}>
              <path class="track" />
              {s.colors.map((c, i) => (
                <path key={i} fill={c} />
              ))}
            </g>
          ))}
          <g key={mode} class="names" aria-hidden="true">
            {labels.map((l, i) => {
              // Only names that fit over their own slices.
              if ((l.to - l.from) * OUTER < l.name.length * 4.8 + 3) return null
              return (
                <g key={l.name}>
                  <path id={`arc-${i}`} d={textArc(l)} fill="none" />
                  <text>
                    <textPath href={`#arc-${i}`} startOffset="50%">
                      {l.name}
                    </textPath>
                  </text>
                </g>
              )
            })}
          </g>
        </svg>
        <div class="hub" aria-live="polite">
          {spool ? (
            <button type="button" onClick={() => open({ kind: 'spool', id: spool.id })}>
              <Spin colors={spool.colors} finishes={spool.filament.finishes} size={52} />
              <strong>{spool.color_name}</strong>
              <small>{[title(spool), maker(spool)].filter(Boolean).join(', ')}</small>
              <span>{g(spool.remaining_g)}</span>
            </button>
          ) : (
            <p>
              <strong class="sum">{kg(total)}</strong>
              <small>
                {list.length} {list.length === 1 ? 'spool' : 'spools'}
              </small>
            </p>
          )}
        </div>
      </div>
      <p class="hint">Each slice is a spool. The longer it is, the more is left.</p>
    </div>
  )
}
