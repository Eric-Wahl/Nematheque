import { useEffect, useMemo, useState } from 'preact/hooks'
import { Copy, Download, Share2, Trash2 } from 'lucide-preact'
import { api, get, type Share, type SharedItem } from './api'
import { FAMILY_SWATCH } from './color'
import { drawFinish } from './finish'
import { close, g, maker, open, smooth, spools, title as nameOf, toast, type Sheet as SheetT } from './store'
import { Bar, Btn, Chip, date, Empty, Field, Segmented, Select, Sheet, Skeletons, Spin, Text, Toggle, useBusy } from './ui'

const brandOf = (i: { brand: string }) => (i.brand === 'Generic' ? '' : i.brand)

// ---- pictures ----

type Density = '12' | '20' | '30'
const LAYOUT: Record<Density, { cols: number; rows: number; dot: number; big: number; small: number }> = {
  '12': { cols: 2, rows: 6, dot: 92, big: 34, small: 27 },
  '20': { cols: 2, rows: 10, dot: 62, big: 28, small: 22 },
  '30': { cols: 3, rows: 10, dot: 48, big: 22, small: 18 },
}
const W = 1080
const H = 1350
const SCALE = 1.5 // sharp when zoomed in after a marketplace has compressed it
export const FONT = '"Hanken Grotesk Variable", system-ui, sans-serif'

export function fit(c: CanvasRenderingContext2D, text: string, width: number) {
  if (c.measureText(text).width <= width) return text
  let t = text
  while (t && c.measureText(t + '…').width > width) t = t.slice(0, -1)
  return t.trimEnd() + '…'
}

// The end of a name often carries the color, so it is shrunk first and then cut in the middle.
function fitName(c: CanvasRenderingContext2D, text: string, width: number, size: number) {
  for (let px = size; ; px--) {
    c.font = `650 ${px}px ${FONT}`
    if (c.measureText(text).width <= width) return text
    if (px <= size * 0.76) break
  }
  let head = Math.ceil(text.length / 2)
  let tail = text.length - head
  const cut = () => text.slice(0, head).trimEnd() + '…' + text.slice(text.length - tail).trimStart()
  while (head > 1 && c.measureText(cut()).width > width) head >= tail ? head-- : tail--
  return cut()
}

function disc(c: CanvasRenderingContext2D, x: number, y: number, r: number, colors: string[], finishes: string[]) {
  const circle = (rad: number) => (c.beginPath(), c.arc(x, y, rad, 0, Math.PI * 2))
  if (colors.length > 1 && smooth({ finishes })) {
    const grad = c.createConicGradient(-Math.PI / 2, x, y)
    ;[...colors, colors[0]].forEach((k, i, a) => grad.addColorStop(i / (a.length - 1), k))
    c.fillStyle = grad
    circle(r)
    c.fill()
  } else
    colors.forEach((k, i) => {
      const step = (Math.PI * 2) / colors.length
      c.fillStyle = k
      c.beginPath()
      c.moveTo(x, y)
      c.arc(x, y, r, -Math.PI / 2 + i * step, -Math.PI / 2 + (i + 1) * step)
      c.fill()
    })
  drawFinish(c, x, y, r, finishes, colors)
  c.strokeStyle = 'rgba(255,255,255,.22)'
  c.lineWidth = 2
  circle(r - 1)
  c.stroke()
  c.fillStyle = '#181818'
  circle(r * 0.27)
  c.fill()
  circle(r * 0.27)
  c.stroke()
}

function draw(items: SharedItem[], page: number, pages: number, title: string, note: string, density: Density): Promise<Blob> {
  const L = LAYOUT[density]
  const pad = 40
  const gap = 12
  const top = note ? 152 : 112
  const cw = (W - pad * 2 - gap * (L.cols - 1)) / L.cols
  const ch = (H - top - pad - gap * (L.rows - 1)) / L.rows
  // The last image is only as tall as it needs to be.
  const height = Math.max(W * 0.5, top + Math.ceil(items.length / L.cols) * (ch + gap) - gap + pad)
  const canvas = document.createElement('canvas')
  canvas.width = W * SCALE
  canvas.height = Math.round(height * SCALE)
  const c = canvas.getContext('2d')!
  c.scale(SCALE, SCALE)
  c.fillStyle = '#0c0c0c'
  c.fillRect(0, 0, W, height)
  c.textBaseline = 'alphabetic'
  c.fillStyle = '#f2f2f0'
  c.font = `700 46px ${FONT}`
  c.fillText(fit(c, title, W - pad * 2 - 130), pad, 78)
  if (pages > 1) {
    c.font = `500 30px ${FONT}`
    c.fillStyle = '#a3a39f'
    c.textAlign = 'right'
    c.fillText(`${page + 1} / ${pages}`, W - pad, 76)
    c.textAlign = 'left'
  }
  if (note) {
    c.font = `400 27px ${FONT}`
    c.fillStyle = '#a3a39f'
    c.fillText(fit(c, note.replace(/\s+/g, ' '), W - pad * 2), pad, 122)
  }
  items.forEach((it, i) => {
    const x = pad + (i % L.cols) * (cw + gap)
    const y = top + Math.floor(i / L.cols) * (ch + gap)
    c.fillStyle = '#181818'
    c.beginPath()
    c.roundRect(x, y, cw, ch, 16)
    c.fill()
    const inner = Math.max(12, (ch - L.dot) / 2 > 26 ? 26 : (ch - L.dot) / 2)
    disc(c, x + inner + L.dot / 2, y + ch / 2, L.dot / 2, it.colors, it.finishes)
    const tx = x + inner + L.dot + 18
    const right = x + cw - 16
    const lines = density === '12' ? 3 : 2
    const text = L.big + (lines - 1) * (L.small + 9)
    let ty = y + (ch - text) / 2 + L.big * 0.82
    c.font = `600 ${L.small}px ${FONT}`
    c.fillStyle = '#a3a39f'
    c.textAlign = 'right'
    c.fillText(String(it.number), right, ty)
    const numW = c.measureText(String(it.number)).width
    c.textAlign = 'left'
    c.fillStyle = '#f2f2f0'
    c.fillText(fitName(c, it.color_name, right - tx - numW - 12, L.big), tx, ty)
    c.font = `450 ${L.small}px ${FONT}`
    c.fillStyle = '#c4c4c0'
    const weight = it.remaining_g === undefined ? '' : g(it.remaining_g)
    const what = [it.type, brandOf(it)].filter(Boolean).join(', ')
    ty += L.small + 9
    if (lines === 3) {
      c.fillText(fit(c, what, right - tx), tx, ty)
      if (weight) c.fillText(weight, tx, ty + L.small + 9)
    } else {
      const ww = weight ? c.measureText(weight).width : 0
      if (weight) {
        c.textAlign = 'right'
        c.fillText(weight, right, ty)
        c.textAlign = 'left'
      }
      c.fillText(fit(c, what, right - tx - ww - (ww ? 12 : 0)), tx, ty)
    }
  })
  return new Promise((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error('The image could not be created'))), 'image/png'))
}

async function drawAll(items: SharedItem[], title: string, note: string, density: Density) {
  await Promise.all([document.fonts.load(`700 40px ${FONT}`), document.fonts.load(`400 40px ${FONT}`)])
  const per = Number(density)
  const pages = Math.ceil(items.length / per)
  const base = title.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'filament'
  const files: File[] = []
  for (let p = 0; p < pages; p++) {
    const blob = await draw(items.slice(p * per, (p + 1) * per), p, pages, title, note, density)
    files.push(new File([blob], `${base}-${p + 1}.png`, { type: 'image/png' }))
  }
  return files
}

export async function saveFiles(files: File[]) {
  for (const f of files) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(f)
    a.download = f.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
    await new Promise((r) => setTimeout(r, 250)) // browsers drop downloads fired all at once
  }
}

export const canSend = !!navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] })

export const sendFiles = (files: File[], title: string) =>
  navigator.share({ files, title }).catch((e) => {
    if (e.name !== 'AbortError') throw new Error('Sharing was refused. Download the images instead')
  })

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast('Copied')
  } catch {
    // The clipboard needs https. The text stays visible to copy by hand.
    toast('Copy is blocked by the browser. Select the text instead', { bad: true })
  }
}

// ---- create ----

export function ShareSheet({ sheet }: { sheet: Extract<SheetT, { kind: 'share' }> }) {
  const [mode, setMode] = useState<'link' | 'images'>('link')
  const [title, setTitle] = useState(sheet.title)
  const [note, setNote] = useState('')
  const [weight, setWeight] = useState(true)
  const [days, setDays] = useState('30')
  const [density, setDensity] = useState<Density>('12')
  const [link, setLink] = useState<Share | null>(null)
  const [preview, setPreview] = useState('')
  const [busy, run] = useBusy()
  const items = useMemo(() => {
    const byId = new Map(spools.value?.map((s) => [s.id, s]))
    return sheet.ids
      .map((id) => byId.get(id))
      .filter((s) => !!s)
      .map((s, i): SharedItem => ({
        number: i + 1, brand: maker(s), material: s.filament.material, type: nameOf(s), color_name: s.color_name, colors: s.colors,
        finishes: s.filament.finishes ?? [], families: s.families, ...(weight ? { remaining_g: s.remaining_g, initial_g: s.initial_g } : {}),
      }))
  }, [sheet.ids, weight])
  const per = Number(density)
  const count = Math.ceil(items.length / per)

  useEffect(() => {
    if (mode !== 'images') return
    let url = ''
    let live = true
    const t = setTimeout(async () => {
      await document.fonts.load(`700 40px ${FONT}`)
      const blob = await draw(items.slice(0, per), 0, count, title, note, density)
      if (live) setPreview((url = URL.createObjectURL(blob)))
    }, 200)
    return () => {
      live = false
      clearTimeout(t)
      if (url) URL.revokeObjectURL(url)
    }
  }, [mode, items, title, note, density])

  const create = () =>
    run(async () => {
      setLink(await api<Share>('POST', '/shares', { title: title.trim() || 'Filament', note, spool_ids: sheet.ids, show_weight: weight, days: Number(days) }))
    })
  const download = () =>
    run(async () => {
      await saveFiles(await drawAll(items, title.trim() || 'Filament', note, density))
    })
  const send = () =>
    run(async () => {
      await sendFiles(await drawAll(items, title.trim() || 'Filament', note, density), title)
    })

  if (link)
    return (
      <Sheet title="Link ready" footer={<Btn class="grow" onClick={() => close().then(sheet.done)}>Done</Btn>}>
        <p>
          Anyone with this link sees {link.count === 1 ? 'this spool' : `these ${link.count} spools`}
          {link.expires_at ? ` until ${date(link.expires_at)}` : ''}. Weights stay up to date, and nothing else from your account is visible.
        </p>
        <output class="secret">{link.url}</output>
        <div class="actions">
          <Btn kind="main" class="grow" onClick={() => copy(link.url)}>
            <Copy /> Copy link
          </Btn>
          {!!navigator.share && (
            <Btn onClick={() => navigator.share({ url: link.url, title: link.title }).catch(() => {})}>
              <Share2 /> Send
            </Btn>
          )}
        </div>
      </Sheet>
    )

  return (
    <Sheet
      title={`Share ${items.length} ${items.length === 1 ? 'spool' : 'spools'}`}
      footer={
        mode === 'link' ? (
          <Btn kind="main" class="grow" busy={busy} onClick={create}>
            Create link
          </Btn>
        ) : (
          <>
            {canSend && (
              <Btn busy={busy} onClick={send}>
                <Share2 /> Send
              </Btn>
            )}
            <Btn kind="main" class="grow" busy={busy} onClick={download}>
              <Download /> {count > 1 ? `Download ${count} images` : 'Download image'}
            </Btn>
          </>
        )
      }
    >
      <Segmented
        label="Share as"
        value={mode}
        onValue={setMode}
        options={[
          { value: 'link', label: 'Link' },
          { value: 'images', label: 'Images' },
        ]}
      />
      <Text label="Title" value={title} onValue={setTitle} maxLength={80} />
      <Text label="Note" value={note} onValue={setNote} maxLength={500} placeholder="10 euros each, pick-up only" />
      <Toggle label="Show the filament left" on={weight} onChange={setWeight} />
      {mode === 'link' ? (
        <Select
          label="Link works for"
          value={days}
          onValue={setDays}
          options={[
            ['7', '7 days'],
            ['30', '30 days'],
            ['90', '90 days'],
            ['0', 'Until I delete it'],
          ]}
        />
      ) : (
        <>
          <Field label="Spools per image" hint="Each spool has a number, so people can reply with the ones they want.">
            {() => (
              <Segmented
                label="Spools per image"
                value={density}
                onValue={setDensity}
                options={[
                  { value: '12', label: '12, large' },
                  { value: '20', label: '20' },
                  { value: '30', label: '30, small' },
                ]}
              />
            )}
          </Field>
          {preview ? <img class="preview" src={preview} alt="Preview of the first image" /> : <div class="preview skeleton" />}
        </>
      )}
    </Sheet>
  )
}

// ---- manage ----

export function ShareLinks() {
  const [list, setList] = useState<Share[] | null>(null)
  useEffect(() => {
    get<Share[]>('/shares').then(setList).catch((e) => toast(e.message, { bad: true }))
  }, [])
  if (!list) return <Skeletons n={2} class="pick" />
  if (!list.length) return <p class="hint">No active link. Select spools in your inventory, then Share.</p>
  return (
    <ul class="rows">
      {list.map((s) => (
        <li key={s.id}>
          <span class="info">
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.title}
            </a>
            <small>
              {s.count} {s.count === 1 ? 'spool' : 'spools'}, {s.expires_at ? `until ${date(s.expires_at)}` : 'no end date'}
            </small>
          </span>
          <button type="button" class="icon" aria-label={`Copy the link to ${s.title}`} onClick={() => copy(s.url)}>
            <Copy />
          </button>
          <button
            type="button"
            class="icon"
            aria-label={`Delete the link to ${s.title}`}
            onClick={() =>
              open({
                kind: 'confirm',
                title: `Delete "${s.title}"?`,
                text: 'The link stops working at once. Your spools are not affected.',
                action: 'Delete link',
                run: async () => {
                  await api('DELETE', `/shares/${s.id}`)
                  setList((l) => l!.filter((x) => x.id !== s.id))
                },
              })
            }
          >
            <Trash2 />
          </button>
        </li>
      ))}
    </ul>
  )
}

// ---- public page ----

export function PublicShare({ token }: { token: string }) {
  const [data, setData] = useState<{ title: string; note: string; items: SharedItem[] } | null>(null)
  const [error, setError] = useState('')
  const [material, setMaterial] = useState('')
  const [family, setFamily] = useState('')
  useEffect(() => {
    get<NonNullable<typeof data>>(`/public/shares/${encodeURIComponent(token)}`)
      .then((d) => {
        setData(d)
        document.title = d.title
      })
      .catch((e) => setError(e.message))
  }, [token])
  if (error)
    return (
      <main class="page public">
        <Empty title="Nothing here" text={error} />
      </main>
    )
  const items = data?.items.filter((i) => (!material || i.material === material) && (!family || i.families.includes(family)))
  const materials = [...new Set(data?.items.map((i) => i.material))]
  const families = Object.keys(FAMILY_SWATCH).filter((f) => data?.items.some((i) => i.families.includes(f)))
  return (
    <main class="page public">
      {data ? (
        <>
          <h1>{data.title}</h1>
          {data.note && <p class="note">{data.note}</p>}
          <p class="hint">Each spool has a number. Use it to say which ones you want.</p>
          <div class="chips">
            {materials.length > 1 &&
              materials.map((m) => (
                <Chip key={m} on={material === m} onClick={() => setMaterial(material === m ? '' : m)}>
                  {m}
                </Chip>
              ))}
            {families.length > 1 &&
              families.map((f) => (
                <Chip key={f} on={family === f} onClick={() => setFamily(family === f ? '' : f)}>
                  <i class="dot" style={{ background: FAMILY_SWATCH[f] }} /> <span class="cap">{f}</span>
                </Chip>
              ))}
          </div>
          <div class="summary">
            <span>{items!.length === data.items.length ? `${items!.length} ${items!.length === 1 ? 'spool' : 'spools'}` : `${items!.length} of ${data.items.length} spools`}</span>
          </div>
          <div class="cards">
            {items!.map((i) => (
              <div key={i.number} class="card row">
                <b class="number">{i.number}</b>
                <Spin colors={i.colors} finishes={i.finishes} />
                <div class="info">
                  <div class="line">
                    <strong>{i.color_name}</strong>
                    {i.remaining_g !== undefined && <span class="left">{g(i.remaining_g)}</span>}
                  </div>
                  {i.remaining_g !== undefined && <Bar colors={i.colors} smooth={smooth(i)} value={i.remaining_g / (i.initial_g || 1)} />}
                  <div class="line sub">
                    <span>{[i.type, brandOf(i)].filter(Boolean).join(', ')}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <h1 class="skeleton">
            <span>Loading</span>
          </h1>
          <div class="cards">
            <Skeletons />
          </div>
        </>
      )}
    </main>
  )
}
