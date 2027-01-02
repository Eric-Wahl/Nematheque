import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Pencil, Plus } from 'lucide-preact'
import { api, type Rack, type Spool } from './api'
import { matchText } from './inventory'
import { attempt, close, g, maker, open, putSpools, racks, refresh, setRacks, slotCount, slotName, smooth, spools, title, toast, type Sheet as SheetT } from './store'
import { Bar, Btn, Empty, SearchBox, Sheet, Skeletons, Spin, Stepper, Text, useBusy } from './ui'

// ---- drag and drop: mouse drags at once, touch after a short press ----

type Target = { rack: number | null; slot: number | null }
const drag = signal<{ spool: Spool; x: number; y: number } | null>(null)
const over = signal('')

const keyOf = (t: Target) => `${t.rack}:${t.slot}`

function targetAt(x: number, y: number): Target | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-rack]')
  if (!el) return null
  return { rack: el.dataset.rack === 'none' ? null : Number(el.dataset.rack), slot: el.dataset.slot ? Number(el.dataset.slot) : null }
}

export async function place(s: Spool, t: Target) {
  if (s.rack_id === t.rack && (t.slot === null || s.slot === t.slot)) return
  const before = spools.value
  // Show the result at once; the answer from the server confirms it.
  const other = t.rack === null || t.slot === null ? undefined : spools.value?.find((x) => x.rack_id === t.rack && x.slot === t.slot)
  if (t.rack === null || t.slot !== null) {
    putSpools([{ ...s, rack_id: t.rack, slot: t.slot }, ...(other ? [{ ...other, rack_id: s.rack_id, slot: s.slot }] : [])])
  }
  const done = await attempt(() => api<Spool[]>('PUT', `/spools/${s.id}/slot`, { rack_id: t.rack, slot: t.slot }))
  if (done) putSpools(done)
  else if (before) {
    spools.value = before
    refresh().catch(() => {})
  }
}

function useDrag(s: Spool) {
  const ref = useRef<HTMLButtonElement>(null)
  const latest = useRef(s)
  latest.current = s
  useEffect(() => {
    const el = ref.current!
    let start: { x: number; y: number; id: number } | null = null
    let timer = 0
    let scroller = 0
    let moved = false

    const lift = (x: number, y: number) => {
      moved = true
      drag.value = { spool: latest.current, x, y }
      navigator.vibrate?.(12)
      const edge = () => {
        const d = drag.value
        if (!d) return
        if (d.y < 90) scrollBy(0, -9)
        else if (d.y > innerHeight - 120) scrollBy(0, 9)
        scroller = requestAnimationFrame(edge)
      }
      scroller = requestAnimationFrame(edge)
    }
    const end = () => {
      clearTimeout(timer)
      cancelAnimationFrame(scroller)
      start = null
      drag.value = null
      over.value = ''
    }
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return
      moved = false
      start = { x: e.clientX, y: e.clientY, id: e.pointerId }
      if (e.pointerType !== 'mouse') timer = window.setTimeout(() => start && lift(start.x, start.y), 220)
    }
    const move = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return
      const far = Math.hypot(e.clientX - start.x, e.clientY - start.y)
      if (!drag.value) {
        if (e.pointerType === 'mouse' ? far > 5 : false) lift(e.clientX, e.clientY)
        else if (far > 8 && e.pointerType !== 'mouse') end() // a scroll, not a press
        return
      }
      drag.value = { ...drag.value, x: e.clientX, y: e.clientY }
      const t = targetAt(e.clientX, e.clientY)
      over.value = t ? keyOf(t) : ''
    }
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return
      const d = drag.value
      const t = d && targetAt(e.clientX, e.clientY)
      end()
      if (d && t) place(latest.current, t)
    }
    const cancel = () => start && end()
    // Once lifted, the page must stay still under the finger.
    const hold = (e: TouchEvent) => drag.value && e.preventDefault()
    const click = (e: MouseEvent) => {
      if (moved) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = false
      }
    }
    const menu = (e: Event) => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('click', click, true)
    el.addEventListener('contextmenu', menu)
    el.addEventListener('touchmove', hold, { passive: false })
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', cancel)
    return () => {
      end()
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('click', click, true)
      el.removeEventListener('contextmenu', menu)
      el.removeEventListener('touchmove', hold)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', cancel)
    }
  }, [])
  return ref
}

function Peg({ s, dim }: { s: Spool; dim: boolean }) {
  const ref = useDrag(s)
  const name = [title(s), s.color_name].filter(Boolean).join(', ')
  return (
    <button ref={ref} type="button" class={`peg ${dim ? 'dim' : ''} ${drag.value?.spool.id === s.id ? 'lifted' : ''}`} title={name} aria-label={`${name}, ${g(s.remaining_g)} left`} onClick={() => open({ kind: 'spool', id: s.id })}>
      <Spin colors={s.colors} finishes={s.filament.finishes} size={40} />
      <Bar colors={s.colors} smooth={smooth(s.filament)} value={s.remaining_g / s.initial_g} />
    </button>
  )
}

function RackCard({ rack, inside, shown }: { rack: Rack; inside: Spool[]; shown: Set<number> | null }) {
  const at = new Map(inside.map((s) => [s.slot, s]))
  return (
    <section class="rack">
      <header>
        <h2>{rack.name}</h2>
        <small>
          {inside.length} of {slotCount(rack)}
        </small>
        <i />
        <button type="button" class="icon" aria-label={`Edit ${rack.name}`} onClick={() => open({ kind: 'rack', rack })}>
          <Pencil />
        </button>
      </header>
      <div class="shelves">
        {Array.from({ length: rack.rows }, (_, r) => (
          <div key={r} class="shelf" style={{ gridTemplateColumns: `repeat(${rack.cols}, minmax(var(--slot), 76px))` }}>
            {Array.from({ length: rack.cols }, (_, c) => {
              const slot = r * rack.cols + c
              if (rack.hidden?.includes(slot)) return <div key={slot} class="slot" />
              const s = at.get(slot)
              return (
                <div key={slot} class={over.value === `${rack.id}:${slot}` ? 'slot over' : 'slot'} data-rack={rack.id} data-slot={slot}>
                  {s ? <Peg key={s.id} s={s} dim={!!shown && !shown.has(s.id)} /> : <button type="button" class="hole" aria-label={`Fill ${slotName(rack, slot)}`} onClick={() => open({ kind: 'slot', rack, slot })} />}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}

export function RackView({ shown }: { shown: Set<number> | null }) {
  const list = spools.value ?? []
  if (!racks.value) return <Skeletons n={3} />
  const loose = list.filter((s) => s.rack_id === null)
  const d = drag.value
  return (
    <div class="racks">
      {!racks.value.length && (
        <Empty title="No racks yet" text="Give a rack the same rows and slots as your shelf, then drag each spool where it really sits.">
          <Btn kind="main" onClick={() => open({ kind: 'rack' })}>
            Add a rack
          </Btn>
        </Empty>
      )}
      {!!loose.length && !!racks.value.length && (
        <section class="rack loose">
          <header>
            <h2>Not in a rack</h2>
            <small>{loose.length}</small>
          </header>
          <div class={`tray ${loose.length > 12 ? 'deep' : ''} ${over.value === 'null:null' ? 'over' : ''}`} data-rack="none">
            {loose.map((s) => (
              <Peg key={s.id} s={s} dim={!!shown && !shown.has(s.id)} />
            ))}
          </div>
        </section>
      )}
      {racks.value.map((r) => (
        <RackCard key={r.id} rack={r} inside={list.filter((s) => s.rack_id === r.id)} shown={shown} />
      ))}
      {!loose.length && !!racks.value.length && d && (
        <div class={over.value === 'null:null' ? 'tray drop over' : 'tray drop'} data-rack="none">
          Drop here to take it out of the rack
        </div>
      )}
      {!!racks.value.length && (
        <Btn onClick={() => open({ kind: 'rack' })}>
          <Plus /> Add a rack
        </Btn>
      )}
      {d && (
        <div class="dragged" style={{ transform: `translate(${d.x - 26}px, ${d.y - 26}px)` }}>
          <Spin colors={d.spool.colors} finishes={d.spool.filament.finishes} size={52} />
        </div>
      )}
    </div>
  )
}

export function RackSheet({ rack }: { rack?: Rack }) {
  const [name, setName] = useState(rack?.name ?? '')
  const [rows, setRows] = useState(rack?.rows ?? 3)
  const [cols, setCols] = useState(rack?.cols ?? 6)
  // By row and column, so that they stay in place while the size changes.
  const [hidden, setHidden] = useState(() => new Set(rack?.hidden?.map((i) => `${Math.floor(i / rack.cols)}:${i % rack.cols}`)))
  const [busy, run] = useBusy()
  const cells = Array.from({ length: rows * cols }, (_, i) => `${Math.floor(i / cols)}:${i % cols}`)
  const shown = cells.filter((c) => !hidden.has(c))
  const inside = rack ? (spools.value ?? []).filter((s) => s.rack_id === rack.id && s.slot !== null).map((s) => `${Math.floor(s.slot! / rack.cols)}:${s.slot! % rack.cols}`) : []
  const moving = inside.filter((c) => !shown.includes(c)).length
  const toggle = (c: string) =>
    setHidden((old) => {
      const next = new Set(old)
      if (!next.delete(c)) next.add(c)
      return next
    })
  const save = (e: Event) => {
    e.preventDefault()
    run(async () => {
      const body = { name, rows, cols, hidden: cells.flatMap((c, i) => (hidden.has(c) ? [i] : [])) }
      const r = await api<Rack>(rack ? 'PUT' : 'POST', rack ? `/racks/${rack.id}` : '/racks', body)
      setRacks((l) => (rack ? l.map((x) => (x.id === r.id ? r : x)) : [...l, r]))
      if (rack) await refresh()
      await close()
    })
  }
  return (
    <Sheet
      title={rack ? 'Edit rack' : 'New rack'}
      footer={
        <>
          {rack && (
            <Btn
              kind="danger"
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: `Delete ${rack.name}?`,
                  text: 'Its spools stay in your inventory.',
                  action: 'Delete rack',
                  run: async () => {
                    await api('DELETE', `/racks/${rack.id}`)
                    setRacks((l) => l.filter((x) => x.id !== rack.id))
                    await refresh()
                  },
                })
              }
            >
              Delete
            </Btn>
          )}
          <Btn kind="main" class="grow" type="submit" form="rack" busy={busy}>
            {rack ? 'Save' : 'Add rack'}
          </Btn>
        </>
      }
    >
      <form id="rack" onSubmit={save}>
        <Text label="Name" value={name} onValue={setName} required maxLength={60} placeholder="Shelf by the printer" autofocus={!rack} />
        <div class="two">
          <Stepper label="Rows" value={rows} onValue={setRows} max={20} />
          <Stepper label="Slots per row" value={cols} onValue={setCols} max={20} />
        </div>
        <div class="mini" role="group" aria-label="Slots" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, maxWidth: `${cols * 36}px` }}>
          {cells.map((c, i) => (
            <button
              key={c}
              type="button"
              class={inside.includes(c) ? 'full' : ''}
              aria-pressed={!hidden.has(c)}
              aria-label={`Row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}${inside.includes(c) ? ', holds a spool' : ''}`}
              disabled={shown.length === 1 && shown[0] === c}
              onClick={() => toggle(c)}
            />
          ))}
        </div>
        <p class="hint">
          {moving
            ? inside.length > shown.length
              ? `Not enough slots for the ${inside.length} spools in this rack.`
              : `${moving} ${moving === 1 ? 'spool' : 'spools'} will move to the first free ${moving === 1 ? 'slot' : 'slots'}.`
            : 'Turn off the squares your rack does not have.'}
        </p>
      </form>
    </Sheet>
  )
}

/** Fills an empty slot: spools without a rack come first. */
export function SlotSheet({ sheet }: { sheet: Extract<SheetT, { kind: 'slot' }> }) {
  const [q, setQ] = useState('')
  const { rack, slot } = sheet
  const list = matchText(spools.value ?? [], q).slice().sort((a, b) => +(a.rack_id !== null) - +(b.rack_id !== null))
  const names = new Map(racks.value?.map((r) => [r.id, r.name]))
  return (
    <Sheet title={`${rack.name}, ${slotName(rack, slot)}`}>
      <SearchBox value={q} onValue={setQ} placeholder="Search your spools" />
      <div class="picks">
        {list.map((s) => (
          <button
            key={s.id}
            type="button"
            class="pick"
            onClick={async () => {
              await close()
              await place(s, { rack: rack.id, slot })
              toast(`Placed in ${rack.name}`)
            }}
          >
            <Spin colors={s.colors} finishes={s.filament.finishes} size={36} />
            <span class="info">
              <strong>{title(s)}</strong>
              <small>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</small>
            </span>
            <span class="left">{s.rack_id ? names.get(s.rack_id) : g(s.remaining_g)}</span>
          </button>
        ))}
        {!list.length && <p class="hint">No spool matches.</p>}
      </div>
    </Sheet>
  )
}
