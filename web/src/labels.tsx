import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Check, Copy, Download, Nfc, Printer, Share2 } from 'lucide-preact'
import { api, type Label, type Spool } from './api'
import { canSend, copy, fit, FONT, saveFiles, sendFiles } from './share'
import { close, maker, pref, spools, title, toast } from './store'
import { Btn, Segmented, Select, Sheet, Spin, Stepper, Toggle, useBusy } from './ui'

// All sizes are in millimeters.
type Page = { w: number; h: number; cols: number; rows: number; left: number; top: number; dx: number; dy: number }
type Stock = { name: string; w: number; h: number; page?: Page }
const STOCK: Record<string, Stock> = {
  '50x30': { name: 'Label printer, 50 x 30 mm', w: 50, h: 30 },
  '40x30': { name: 'Label printer, 40 x 30 mm', w: 40, h: 30 },
  '62x29': { name: 'Label printer, 62 x 29 mm', w: 62, h: 29 },
  a4: { name: 'A4 sheet, 21 labels of 63.5 x 38.1 mm', w: 63.5, h: 38.1, page: { w: 210, h: 297, cols: 3, rows: 7, left: 7.25, top: 15.15, dx: 66.04, dy: 38.1 } },
  letter: { name: 'US Letter sheet, 30 labels of 2⅝ x 1 in', w: 66.68, h: 25.4, page: { w: 215.9, h: 279.4, cols: 3, rows: 10, left: 4.76, top: 12.7, dx: 69.85, dy: 25.4 } },
}
const stockPref = pref('label', '50x30')
const cutPref = pref('label-cut', false)
const kindPref = pref<'qr' | 'nfc'>('label-kind', 'qr')

const DOTS = 8 // per mm, as most label printers have
const FINE = DOTS * 3
const PAD = 2

const span = (a?: number, b?: number) => (!a && !b ? '' : !a || !b || a === b ? `${a || b}` : `${a}-${b}`)

/** Black on white only: most label printers have no gray. */
function drawLabel(label: Label, s: Spool, { w, h }: Stock, px = FINE) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * px)
  canvas.height = Math.round(h * px)
  const c = canvas.getContext('2d')!
  c.scale(px, px)
  c.fillStyle = '#fff'
  c.fillRect(0, 0, w, h)
  c.fillStyle = '#000'

  // Each module is a whole number of printer dots, which keeps the code sharp.
  const room = Math.min(h - PAD * 2, w * 0.46)
  const dot = Math.max(1, Math.floor((room * DOTS) / label.qr_size)) / DOTS
  const size = dot * label.qr_size
  const top = Math.round(((h - size) / 2) * DOTS) / DOTS
  c.save()
  c.translate(PAD, top)
  c.scale(dot, dot)
  c.fill(new Path2D(label.qr_path))
  c.restore()

  const x = PAD + size + Math.max(2, dot * 4)
  const width = w - x - PAD
  const font = (weight: number, mm: number) => (c.font = `${weight} ${mm}px ${FONT}`)
  const line = (text: string, weight: number, mm: number, y: number) => {
    for (font(weight, mm); mm > 2 && c.measureText(text).width > width; ) font(weight, (mm -= 0.1))
    c.fillText(fit(c, text, width), x, y)
  }

  // From the bottom up, the name takes what is left.
  const f = s.filament
  const nozzle = span(f.nozzle_min, f.nozzle_max)
  const bed = span(f.bed_min, f.bed_max)
  const small = [nozzle && `Nozzle ${nozzle}`, bed && `Bed ${bed}`].filter(Boolean)
  font(500, 2.3)
  const unit = small.every((t) => c.measureText(`${t} °C`).width <= width) ? ' °C' : '' // no room for it on a narrow label
  const about: [string, number][] = [[title(s), 650]]
  if (maker(s)) about.push([maker(s), 500])
  const end = h - Math.max(PAD, Math.min(top, 3.5))
  const start = h - end
  let y = end - 0.5
  for (const text of small.reverse()) {
    line(text + unit, 500, 2.5, y)
    y -= 3.1
  }
  if (small.length) y -= 0.6
  for (const [text, weight] of about.reverse()) {
    line(text, weight, 2.9, y)
    y -= 3.5
  }

  const words = s.color_name.split(/\s+|(?<=[+/])/)
  for (let mm = 4.8; ; mm -= 0.2) {
    font(750, mm)
    const lines: string[] = []
    for (const word of words) {
      const last = lines[lines.length - 1]
      const longer = last ? last + (/[+/]$/.test(last) ? '' : ' ') + word : word
      if (lines.length && c.measureText(longer).width <= width) lines[lines.length - 1] = longer
      else lines.push(word)
    }
    const most = Math.max(1, Math.floor((y + 0.4 - start) / (mm * 1.08)))
    if (mm > 2.7 && (lines.length > Math.min(3, most) || lines.some((l) => c.measureText(l).width > width))) continue
    if (lines.length > most) lines.splice(most - 1, Infinity, lines.slice(most - 1).join(' '))
    lines.forEach((l, i) => c.fillText(fit(c, l, width), x, start + mm * (0.76 + i * 1.08)))
    return canvas
  }
}

const blobOf = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error('The label could not be drawn'))), 'image/png'))

const ready = () => Promise.all([500, 650, 750].map((w) => document.fonts.load(`${w} 10px ${FONT}`)))

/** Where the nth label goes on its sheet. */
const place = (p: Page, n: number) => ({ left: p.left + (n % p.cols) * p.dx, top: p.top + Math.floor(n / p.cols) * p.dy })

let paper: { el: HTMLElement; urls: string[] } | null = null
function clearPaper() {
  paper?.el.remove()
  paper?.urls.forEach(URL.revokeObjectURL)
  paper = null
}

/** Lays the labels out next to the app. Only the printer sees them. */
async function print(blobs: Blob[], stock: Stock, skip: number, cut: boolean) {
  clearPaper()
  const p = stock.page
  const [w, h] = p ? [p.w, p.h] : [stock.w, stock.h]
  const el = document.createElement('div')
  el.className = 'paper'
  const style = document.createElement('style')
  style.textContent = `@page { size: ${w}mm ${h}mm; margin: 0 }`
  el.append(style)
  const urls = blobs.map((b) => URL.createObjectURL(b))
  const per = p ? p.cols * p.rows : 1
  const images: HTMLImageElement[] = []
  let sheet: HTMLElement | undefined
  urls.forEach((url, i) => {
    const n = i + skip
    if (!sheet || n % per === 0) {
      sheet = document.createElement('section')
      // A hair shorter than the paper, or rounding adds a blank page.
      sheet.style.cssText = `width:${w}mm;height:${h - 0.2}mm`
      el.append(sheet)
    }
    const img = new Image()
    const at = p ? place(p, n % per) : { left: 0, top: 0 }
    img.src = url
    img.className = cut && p ? 'cut' : ''
    img.style.cssText = `left:${at.left}mm;top:${at.top}mm;width:${stock.w}mm;height:${stock.h}mm`
    images.push(img)
    sheet.append(img)
  })
  document.body.append(el)
  paper = { el, urls }
  await Promise.all(images.map((i) => i.decode().catch(() => {})))
  window.print()
}

// ---- NFC tags: the same link, for a tap instead of a scan ----

// Chrome on Android only, and only over https.
type TagWriter = {
  scan(o: { signal: AbortSignal }): Promise<void>
  write(m: { records: { recordType: string; data: string }[] }, o: { signal: AbortSignal }): Promise<void>
}
const writer = () => (window as unknown as { NDEFReader?: new () => TagWriter }).NDEFReader

const NFC_ERRORS: Record<string, string> = {
  NotAllowedError: 'NFC is blocked for this site. Allow it in the browser settings',
  NotSupportedError: 'This phone has no NFC, or the tag cannot be written',
  NotReadableError: 'NFC is off. Turn it on in the phone settings',
  NetworkError: 'The tag moved too soon. Hold it still and try again',
}

function TagSheet({ items, choice, still }: { items: { label: Label; spool: Spool }[]; choice: ComponentChildren; still: boolean }) {
  const [at, setAt] = useState(0)
  const [state, setState] = useState<'idle' | 'waiting' | 'done'>('idle')
  const [problem, setProblem] = useState('')
  const session = useRef<{ tag: TagWriter; stop: AbortController } | null>(null)
  const attempt = useRef<AbortController | null>(null)
  const Writer = writer()
  const item = items[at]
  const last = at >= items.length - 1

  useEffect(
    () => () => {
      attempt.current?.abort()
      session.current?.stop.abort()
    },
    [],
  )

  const write = async (n: number) => {
    setAt(n)
    setProblem('')
    setState('waiting')
    const mine = (attempt.current = new AbortController())
    try {
      if (!session.current) {
        // Scanning all along keeps Android from opening the link of a tag that was just written.
        const s = { tag: new Writer!(), stop: new AbortController() }
        await s.tag.scan({ signal: s.stop.signal })
        session.current = s
      }
      if (mine.signal.aborted) return
      await session.current.tag.write({ records: [{ recordType: 'url', data: items[n].label.url }] }, { signal: mine.signal })
      if (mine.signal.aborted) return
      navigator.vibrate?.(60)
      setState('done')
    } catch (e) {
      if (mine.signal.aborted) return
      setState('idle')
      setProblem(NFC_ERRORS[(e as Error).name] ?? 'The tag could not be written')
    }
  }
  const cancel = () => {
    attempt.current?.abort()
    setState('idle')
  }

  return (
    <Sheet
      still={still}
      title={items.length > 1 ? `NFC tag ${at + 1} of ${items.length}` : 'NFC tag'}
      footer={
        !Writer ? (
          <Btn kind="main" class="grow" disabled={!item} onClick={() => copy(item.label.url)}>
            <Copy /> Copy link
          </Btn>
        ) : state === 'waiting' ? (
          <Btn class="grow" onClick={cancel}>
            Cancel
          </Btn>
        ) : state === 'done' ? (
          <>
            <Btn onClick={() => write(at)}>Write again</Btn>
            <Btn kind="main" class="grow" onClick={() => (last ? close(1) : write(at + 1))}>
              {last ? 'Done' : 'Next spool'}
            </Btn>
          </>
        ) : (
          <>
            {items.length > 1 && !last && <Btn onClick={() => setAt(at + 1)}>Skip</Btn>}
            <Btn kind="main" class="grow" disabled={!item} onClick={() => write(at)}>
              <Nfc /> Write the tag
            </Btn>
          </>
        )
      }
    >
      {choice}
      {item && (
        <div class="tag-spool">
          <Spin colors={item.spool.colors} finishes={item.spool.filament.finishes} size={84} />
          <div>
            <strong>{item.spool.color_name}</strong>
            <small>{[title(item.spool), maker(item.spool)].filter(Boolean).join(', ')}</small>
          </div>
          {Writer && (
            <p class={problem ? 'problem' : state} aria-live="polite">
              {state === 'waiting' ? (
                <>
                  <Nfc /> Hold the tag behind your phone
                </>
              ) : state === 'done' ? (
                <>
                  <Check /> Written. Stick it on this spool
                </>
              ) : (
                problem || 'Use a blank NTAG213 or NTAG215 sticker'
              )}
            </p>
          )}
        </div>
      )}
      {!Writer && (
        <>
          <output class="secret">{item?.label.url}</output>
          {items.length > 1 && <Stepper label="Spool" value={at + 1} onValue={(v) => setAt(v - 1)} max={items.length} />}
          <p class="hint">This browser cannot write tags. Use Chrome on an Android phone, over https. On an iPhone, copy the link and write it as a URL with an app such as NFC Tools.</p>
        </>
      )}
      <p class="hint">
        Then tap the tag with any phone that reads NFC to log a print.
        {item && ` It opens ${new URL(item.label.url).host}. A tag can be written again for another spool.`}
      </p>
    </Sheet>
  )
}

export function LabelSheet({ ids }: { ids: number[] }) {
  const [codes, setCodes] = useState<Label[] | null>(null)
  const [skip, setSkip] = useState(0)
  const [moved, setMoved] = useState(false) // between QR and NFC: the sheet stays in place
  const [preview, setPreview] = useState<string[]>([])
  const [busy, run] = useBusy()
  const key = STOCK[stockPref.value] ? stockPref.value : '50x30'
  const stock = STOCK[key]
  const page = stock.page
  const per = page ? page.cols * page.rows : 1
  const from = page ? Math.min(skip, per - 1) : 0

  useEffect(() => {
    api<Label[]>('POST', '/spools/labels', { ids })
      .then(setCodes)
      .catch((e) => toast(e.message, { bad: true }))
    return clearPaper
  }, [ids])

  const items = useMemo(() => {
    const byId = new Map(spools.value?.map((s) => [s.id, s]))
    return (codes ?? []).map((label) => ({ label, spool: byId.get(label.spool_id) })).filter((i): i is { label: Label; spool: Spool } => !!i.spool)
  }, [codes])

  useEffect(() => {
    let live = true
    ready().then(() => live && setPreview(items.slice(0, page ? per - from : 1).map((i) => drawLabel(i.label, i.spool, stock, page ? DOTS : FINE).toDataURL())))
    return () => {
      live = false
    }
  }, [items, key, from])

  const draw = async () => {
    await ready()
    const out: Blob[] = []
    for (const i of items) out.push(await blobOf(drawLabel(i.label, i.spool, stock)))
    return out
  }
  const images = async () =>
    (await draw()).map((b, i) => {
      const name = `${items[i].spool.color_name} ${items[i].label.url.slice(-4)}`.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '-').toLowerCase()
      return new File([b], `label-${name}.png`, { type: 'image/png' })
    })
  const n = items.length
  const sheets = Math.ceil((n + from) / per)
  const pct = (v: number, of: number) => `${(v / of) * 100}%`
  const choice = (
    <Segmented
      label="Kind of label"
      value={kindPref.value}
      onValue={(v) => (setMoved(true), (kindPref.value = v))}
      options={[
        { value: 'qr', label: 'QR code' },
        { value: 'nfc', label: 'NFC tag' },
      ]}
    />
  )
  if (kindPref.value === 'nfc') return <TagSheet items={items} choice={choice} still={moved} />

  return (
    <Sheet
      still={moved}
      title={ids.length === 1 ? 'QR label' : `${ids.length} QR labels`}
      footer={
        <>
          {!page &&
            (canSend ? (
              <Btn busy={busy} disabled={!n} onClick={() => run(async () => sendFiles(await images(), 'Labels'))}>
                <Share2 /> Send
              </Btn>
            ) : (
              <Btn busy={busy} disabled={!n} onClick={() => run(async () => saveFiles(await images()))}>
                <Download /> {n > 1 ? 'Images' : 'Image'}
              </Btn>
            ))}
          <Btn kind="main" class="grow" busy={busy} disabled={!n} onClick={() => run(async () => print(await draw(), stock, from, cutPref.value))}>
            <Printer /> {page && sheets > 1 ? `Print ${sheets} sheets` : 'Print'}
          </Btn>
        </>
      }
    >
      {choice}
      {preview.length ? (
        page ? (
          <div class="sheet-preview" style={{ aspectRatio: `${page.w} / ${page.h}` }} role="img" aria-label="Preview of the first sheet">
            {preview.map((src, i) => {
              const at = place(page, i + from)
              return <img key={i} src={src} alt="" class={cutPref.value ? 'cut' : ''} style={{ left: pct(at.left, page.w), top: pct(at.top, page.h), width: pct(stock.w, page.w), height: pct(stock.h, page.h) }} />
            })}
          </div>
        ) : (
          <img class="label-preview" src={preview[0]} alt={`Label for ${items[0]?.spool.color_name}`} style={{ aspectRatio: `${stock.w} / ${stock.h}` }} />
        )
      ) : (
        <div class="label-preview skeleton" style={{ aspectRatio: '5 / 3' }} />
      )}
      <Select label="Label size" value={key} onValue={(v) => (stockPref.value = v)} options={Object.entries(STOCK).map(([k, s]) => [k, s.name])} />
      {page && (
        <>
          <Stepper label="Start at label" value={from + 1} onValue={(v) => setSkip(v - 1)} max={per} />
          <Toggle label="Cut lines" hint="For plain paper and scissors." on={cutPref.value} onChange={(v) => (cutPref.value = v)} />
        </>
      )}
      <p class="hint">
        Scan it with your phone's camera to log a print.
        {items[0] && ` It opens ${new URL(items[0].label.url).host}, so print labels once that address is final.`}
        {page && ' Print at 100%, without margins.'}
      </p>
    </Sheet>
  )
}
