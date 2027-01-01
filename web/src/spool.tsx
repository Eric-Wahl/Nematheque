import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { ExternalLink, Heart, Pencil, Plus, Printer, QrCode, Scale, Trash2 } from 'lucide-preact'
import { api, get, type Filament, type Spool } from './api'
import { HARMONIES, hueGap, isNeutral, lchToHex, type Harmony } from './color'
import { SpoolPrints } from './history'
import { againBody, attempt, close, g, kg, maker, num, open, patchSpool, putSpools, rackPlace, racks, removeSpools, smooth, spools, title, toast, wishFor } from './store'
import { Bar, Btn, date, Segmented, Select, Sheet, Skeletons, Spin, Text, Toggle, useBusy } from './ui'

const range = (a?: number, b?: number, unit = '°C') => (!a && !b ? '' : !a || !b || a === b ? `${a || b} ${unit}` : `${a} to ${b} ${unit}`)

export function PrintSettings({ f }: { f: Filament }) {
  const rows: [string, string][] = [
    ['Nozzle', range(f.nozzle_min, f.nozzle_max)],
    ['Bed', range(f.bed_min, f.bed_max)],
    ['Chamber', range(f.chamber_min, f.chamber_max)],
    ['Drying', f.dry_temp ? `${f.dry_temp} °C${f.dry_hours ? `, ${f.dry_hours} h` : ''}` : ''],
    ['Fan', range(f.fan_min, f.fan_max, '%')],
    ['Max flow', f.flow_max ? `${f.flow_max} mm³/s` : ''],
    ['Max speed', f.speed_max ? `${f.speed_max} mm/s` : ''],
    ['Density', f.density ? `${f.density} g/cm³` : ''],
    ['Transmission', f.td ? `${f.td} mm` : ''],
  ]
  const known = rows.filter(([, v]) => v)
  return (
    <section>
      <h3>Print settings</h3>
      {known.length ? (
        <dl class="specs">
          {known.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p class="hint">The catalog has no settings for this filament.</p>
      )}
    </section>
  )
}

/** Inside the spool page, or laid out by its parent when children are given. */
export function WeightForm({ s, done, children }: { s: Spool; done: (now?: Spool) => void; children?: (form: ComponentChildren, submit: ComponentChildren) => ComponentChildren }) {
  const [mode, setMode] = useState<'scale' | 'left'>('scale')
  const [gross, setGross] = useState('')
  const [tare, setTare] = useState(s.spool_g ? String(s.spool_g) : '')
  const [left, setLeft] = useState('')
  const [busy, run] = useBusy()
  const net = mode === 'left' ? num(left) : num(gross) - num(tare)
  const ok = net >= 0 && net <= 20000
  const save = (e: Event) => {
    e.preventDefault()
    if (!ok) return
    run(async () => {
      let now: Spool
      if (mode === 'left') now = await patchSpool(s.id, { remaining_g: net })
      else {
        const known = num(tare) === s.spool_g
        now = await api<Spool>('POST', `/spools/${s.id}/weigh`, { gross_g: num(gross), ...(known ? {} : { spool_g: Math.round(num(tare)) }) })
        putSpools([now])
      }
      done(now)
    })
  }
  const submit = (
    <Btn kind="main" class="grow" type="submit" form="weigh" busy={busy} disabled={!ok}>
      {ok ? `Set to ${g(net)}` : 'Set weight'}
    </Btn>
  )
  const form = (
    <form id="weigh" class={children ? '' : 'panel'} onSubmit={save}>
      <Segmented
        label="How to enter the weight"
        value={mode}
        onValue={setMode}
        options={[
          { value: 'scale', label: 'From a scale' },
          { value: 'left', label: 'Filament left' },
        ]}
      />
      {mode === 'scale' ? (
        <>
          <div class="two">
            <Text label="Scale reading" unit="g" inputMode="decimal" value={gross} onValue={setGross} autofocus />
            <Text label="Empty spool" unit="g" inputMode="decimal" value={tare} onValue={setTare} />
          </div>
          {s.spool_g_auto && <p class="hint">{s.spool_g} g is the usual empty spool for this filament. Change it if yours is on another one.</p>}
        </>
      ) : (
        <Text label="Filament left" unit="g" inputMode="decimal" value={left} onValue={setLeft} placeholder={String(s.remaining_g)} />
      )}
      {!children && (
        <div class="actions">
          <Btn onClick={() => done()}>Cancel</Btn>
          {submit}
        </div>
      )}
    </form>
  )
  return <>{children ? children(form, submit) : form}</>
}

function EditForm({ s, done }: { s: Spool; done: () => void }) {
  const [label, setLabel] = useState(s.label)
  const [name, setName] = useState(s.color_name)
  const [hex, setHex] = useState(s.colors[0].toLowerCase())
  const [initial, setInitial] = useState(String(s.initial_g))
  const [tare, setTare] = useState(s.spool_g ? String(s.spool_g) : '')
  const [busy, run] = useBusy()
  const save = (e: Event) => {
    e.preventDefault()
    run(async () => {
      const body: Record<string, unknown> = { label, initial_g: num(initial) }
      // An untouched automatic weight stays automatic, so it follows later corrections.
      if (tare !== (s.spool_g ? String(s.spool_g) : '')) body.spool_g = tare.trim() ? Math.round(num(tare)) : null
      if (name !== s.color_name) body.color_name = name
      if (hex !== s.colors[0].toLowerCase()) body.color_hex = hex
      await patchSpool(s.id, body)
      done()
    })
  }
  return (
    <form class="panel" onSubmit={save}>
      <Text label="Name" value={label} onValue={setLabel} maxLength={80} placeholder={s.filament.type} hint="Leave empty to use the catalog name." />
      <div class="two">
        <Text label="Color name" value={name} onValue={setName} maxLength={60} />
        <div class="field">
          <label for="edit-color">Color</label>
          <input id="edit-color" type="color" value={hex} onInput={(e) => setHex(e.currentTarget.value)} />
        </div>
      </div>
      <div class="two">
        <Text label="Full weight" unit="g" inputMode="decimal" value={initial} onValue={setInitial} />
        <Text label="Empty spool" unit="g" inputMode="decimal" value={tare} onValue={setTare} />
      </div>
      <div class="actions">
        <Btn onClick={done}>Cancel</Btn>
        <Btn kind="main" class="grow" type="submit" busy={busy}>
          Save
        </Btn>
      </div>
    </form>
  )
}

function Pairs({ s }: { s: Spool }) {
  const [mode, setMode] = useState<Harmony>('Complementary')
  const [found, setFound] = useState<Filament[] | null>(null)
  const neutral = isNeutral(s.lch)
  const hues = HARMONIES[mode].map((d) => (s.lch.h + d) % 360)
  const wanted = hues.map((h) => lchToHex({ l: Math.min(0.8, Math.max(0.5, s.lch.l)), c: Math.max(0.1, s.lch.c), h }))

  useEffect(() => {
    if (neutral) return
    let live = true
    setFound(null)
    Promise.all(wanted.map((hex) => get<{ items: Filament[] }>(`/catalog?near=${hex.slice(1)}&material=${encodeURIComponent(s.filament.material)}&limit=${wanted.length > 1 ? 4 : 8}`)))
      .then((r) => live && setFound(r.flatMap((x) => x.items)))
      .catch(() => live && setFound([]))
    return () => {
      live = false
    }
  }, [s.id, mode])

  if (neutral)
    return (
      <section>
        <h3>Goes well with</h3>
        <p class="hint">Black, white and grey go with every color you own.</p>
      </section>
    )

  const gap = (x: Spool) => Math.min(...hues.map((h) => hueGap(x.lch.h, h)))
  const owned = (spools.value ?? []).filter((x) => x.id !== s.id && x.remaining_g > 0 && !isNeutral(x.lch) && gap(x) <= 24).sort((a, b) => gap(a) - gap(b))
  return (
    <section>
      <h3>Goes well with</h3>
      <Segmented label="Color harmony" value={mode} onValue={setMode} options={(Object.keys(HARMONIES) as Harmony[]).map((h) => ({ value: h, label: h }))} />
      <h4>In your inventory</h4>
      {owned.length ? (
        <div class="strip">
          {owned.slice(0, 20).map((x) => (
            <button key={x.id} type="button" onClick={() => open({ kind: 'spool', id: x.id })}>
              <Spin colors={x.colors} finishes={x.filament.finishes} size={48} />
              <span>{x.color_name}</span>
              <small>{g(x.remaining_g)}</small>
            </button>
          ))}
        </div>
      ) : (
        <p class="hint">Nothing in this range yet.</p>
      )}
      <h4>In the catalog</h4>
      <div class="strip">
        {found ? (
          found.map((f) => (
            <button key={f.id} type="button" onClick={() => open({ kind: 'filament', filament: f })}>
              <Spin colors={f.colors} finishes={f.finishes} size={48} />
              <span>{f.name}</span>
              <small>{f.brand}</small>
            </button>
          ))
        ) : (
          <Skeletons n={5} class="strip-item" />
        )}
      </div>
    </section>
  )
}

export function SpoolSheet({ id }: { id: number }) {
  const s = spools.value?.find((x) => x.id === id)
  const [form, setForm] = useState<'' | 'weight' | 'edit'>('')
  const [notes, setNotes] = useState(s?.notes ?? '')
  if (!s) return <Sheet title="Spool" side><p class="hint">This spool is no longer in your inventory.</p></Sheet>
  const f = s.filament
  const done = () => setForm('')
  const twins = (spools.value ?? []).filter((x) => x.id !== s.id && x.filament.id === f.id && x.colors[0] === s.colors[0] && x.label === s.label)
  return (
    <Sheet title={title(s)} side>
      <div class="hero">
        <Spin colors={s.colors} finishes={f.finishes} size={96} />
        <div>
          <p class="big">
            {g(s.remaining_g)} <small>of {kg(s.initial_g)}</small>
          </p>
          <p>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</p>
          {rackPlace(s) && <p class="hint">{rackPlace(s)}</p>}
        </div>
      </div>
      <Bar colors={s.colors} smooth={smooth(f)} value={s.remaining_g / s.initial_g} />

      {form === 'weight' ? (
        <WeightForm s={s} done={done} />
      ) : form === 'edit' ? (
        <EditForm s={s} done={done} />
      ) : (
        <div class="actions">
          <Btn kind="main" class="grow" onClick={() => open({ kind: 'print', id: s.id })}>
            <Printer /> Log a print
          </Btn>
          <Btn onClick={() => setForm('weight')}>
            <Scale /> Weigh
          </Btn>
          <Btn aria-label="Edit" title="Edit" onClick={() => setForm('edit')}>
            <Pencil />
          </Btn>
        </div>
      )}

      <Toggle label="Loaded in a printer" hint="Loaded spools come first when you log a print." on={s.loaded} onChange={(loaded) => attempt(() => patchSpool(s.id, { loaded }))} />
      {!!racks.value?.length && (
        <Select
          label="Rack"
          value={String(s.rack_id ?? '')}
          onValue={(v) => attempt(async () => putSpools(await api<Spool[]>('PUT', `/spools/${s.id}/slot`, { rack_id: v ? Number(v) : null, slot: null })))}
          options={[['', 'Not in a rack'], ...racks.value.map((r): [string, string] => [String(r.id), r.name])]}
        />
      )}
      <SpoolPrints id={s.id} />
      <PrintSettings f={f} />
      <Pairs key={s.id} s={s} />
      <section>
        <h3>
          <label for="notes">Notes</label>
        </h3>
        <textarea id="notes" rows={3} maxLength={2000} placeholder="Settings that worked, where you bought it" value={notes} onInput={(e) => setNotes(e.currentTarget.value)} onBlur={() => notes !== s.notes && attempt(() => patchSpool(s.id, { notes }))} />
      </section>
      <p class="hint">
        Added {date(s.created_at)}
        {s.last_used_at && `, last used ${date(s.last_used_at)}`}
        {twins.length > 0 && `. You have ${twins.length} more like this, ${kg(twins.reduce((n, x) => n + x.remaining_g, 0))} in total`}.
      </p>
      <div class="menu">
        <button
          type="button"
          onClick={() =>
            attempt(async () => {
              const [n] = await api<Spool[]>('POST', '/spools', { ...againBody(s), initial_g: s.initial_g, spool_g: s.spool_g_auto ? null : s.spool_g })
              putSpools([n])
              await close()
              toast(`Another ${title(s)} ${s.color_name} added`)
            })
          }
        >
          <Plus /> Add another one, full
        </button>
        <button type="button" onClick={() => open({ kind: 'labels', ids: [s.id] })}>
          <QrCode /> QR label or NFC tag
        </button>
        <button type="button" onClick={() => attempt(() => wishFor(againBody(s)))}>
          <Heart /> Add to the wishlist
        </button>
        <button
          type="button"
          class="bad"
          onClick={() =>
            open({
              kind: 'confirm',
              title: 'Delete this spool?',
              text: `${title(s)}, ${s.color_name}. This cannot be undone.`,
              action: 'Delete',
              run: () => removeSpools([s.id]),
            })
          }
        >
          <Trash2 /> Delete
        </button>
      </div>
    </Sheet>
  )
}

export const Credit = () => (
  <p class="hint credit">
    Filament data from{' '}
    <a href="https://openfilamentdatabase.org" target="_blank" rel="noreferrer">
      Open Filament Database <ExternalLink />
    </a>{' '}
    and{' '}
    <a href="https://github.com/Donkie/SpoolmanDB" target="_blank" rel="noreferrer">
      SpoolmanDB <ExternalLink />
    </a>
  </p>
)

