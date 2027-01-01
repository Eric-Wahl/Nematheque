import '@fontsource-variable/hanken-grotesk/wght.css'
import './style.css'
import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { ChartPie, Heart, History as Past, Library, Package, Plus, Printer, Settings as Cog } from 'lucide-preact'
import { BootError, Mark, Setup, SignIn } from './auth'
import { AddSheet, Catalog, EditFilamentSheet, FilamentSheet } from './catalog'
import { FilterSheet, Inventory, MoveSheet, resetInventory } from './inventory'
import { History, JobSheet } from './history'
import { LabelSheet } from './labels'
import { PrintSheet } from './print'
import { RackSheet, SlotSheet } from './racks'
import { ScanSheet } from './scan'
import { Settings } from './settings'
import { PublicShare, ShareSheet } from './share'
import { SpoolSheet } from './spool'
import { Stats } from './stats'
import { boot, booted, bootError, close, closeTop, go, instance, open, openScanned, path, sheets, user, type Sheet as SheetT } from './store'
import { Btn, Sheet, Skeletons, Toasts, Toggle, useBusy } from './ui'
import { Wishlist, WishSheet } from './wishlist'

const PAGES = [
  { to: '/', label: 'Inventory', icon: Package, page: Inventory },
  { to: '/catalog', label: 'Catalog', icon: Library, page: Catalog },
  { to: '/wishlist', label: 'Wishlist', icon: Heart, page: Wishlist },
  // Small screens reach these two from Settings.
  { to: '/history', label: 'Print history', icon: Past, page: History },
  { to: '/stats', label: 'Stats', icon: ChartPie, page: Stats },
  { to: '/settings', label: 'Settings', icon: Cog, page: Settings },
]

function Confirm({ sheet }: { sheet: Extract<SheetT, { kind: 'confirm' }> }) {
  const [yes, setYes] = useState(!!sheet.ask?.on)
  const [busy, run] = useBusy()
  return (
    <Sheet
      title={sheet.title}
      footer={
        <>
          <Btn class="grow" onClick={closeTop}>
            Cancel
          </Btn>
          <Btn
            kind="danger"
            class="grow"
            busy={busy}
            onClick={() =>
              run(async () => {
                await sheet.run(yes)
                await close()
              })
            }
          >
            {sheet.action}
          </Btn>
        </>
      }
    >
      <p>{sheet.text}</p>
      {sheet.ask && <Toggle label={sheet.ask.label} hint={sheet.ask.hint} on={yes} onChange={setYes} />}
    </Sheet>
  )
}

function renderSheet(s: SheetT) {
  switch (s.kind) {
    case 'spool': return <SpoolSheet id={s.id} />
    case 'print': return <PrintSheet id={s.id} />
    case 'job': return <JobSheet id={s.id} />
    case 'scan': return <ScanSheet id={s.id} />
    case 'add': return <AddSheet />
    case 'filament': return <FilamentSheet f={s.filament} adding={s.adding} />
    case 'edit-filament': return <EditFilamentSheet f={s.filament} done={s.done} />
    case 'wish': return <WishSheet id={s.id} />
    case 'filters': return <FilterSheet />
    case 'rack': return <RackSheet rack={s.rack} />
    case 'slot': return <SlotSheet sheet={s} />
    case 'move': return <MoveSheet sheet={s} />
    case 'labels': return <LabelSheet ids={s.ids} />
    case 'share': return <ShareSheet sheet={s} />
    case 'confirm': return <Confirm sheet={s} />
  }
}

const keyOf = (s: SheetT, i: number) => `${i}${s.kind}${'id' in s ? s.id : ''}${s.kind === 'filament' ? s.filament.id : ''}`

function Shell() {
  const pages = PAGES.filter((p) => p.to !== '/history' || user.value?.print_history)
  const here = pages.find((p) => p.to === path.value) ?? PAGES[0]
  const inside = (to: string) => to === '/stats' || to === '/history'
  const Page = here.page

  useEffect(() => {
    // Home screen shortcuts.
    const todo = new URLSearchParams(location.search).get('do')
    if (todo) history.replaceState({ depth: 0 }, '', location.pathname)
    if (todo === 'print' || todo === 'add') open({ kind: todo })
    const scanned = location.pathname.match(/^\/q\/(\w+)$/)
    if (scanned) {
      history.replaceState({ depth: 0 }, '', '/')
      path.value = '/'
      openScanned(scanned[1])
    }
    const keys = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || sheets.value.length || (e.target as HTMLElement).closest('input, textarea, select')) return
      if (e.key === 'p') open({ kind: 'print' })
      else if (e.key === 'a') open({ kind: 'add' })
      else if (e.key === '/') document.querySelector<HTMLInputElement>('.page .search input')?.focus()
      else return
      e.preventDefault()
    }
    addEventListener('keydown', keys)
    return () => {
      removeEventListener('keydown', keys)
      resetInventory()
    }
  }, [])

  const link = (p: (typeof PAGES)[number]) => (
    <a
      key={p.to}
      href={p.to}
      class={inside(p.to) ? 'wide' : p.to === '/settings' && inside(here.to) ? 'inside' : undefined}
      aria-current={p === here ? 'page' : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return
        e.preventDefault()
        go(p.to)
      }}
    >
      <p.icon />
      {p.label}
    </a>
  )
  return (
    <div class="shell">
      <nav aria-label="Main">
        <div class="brand">
          <Mark /> Nêmathèque
        </div>
        <div class="quick">
          <Btn kind="main" onClick={() => open({ kind: 'print' })}>
            <Printer /> Log a print <kbd>P</kbd>
          </Btn>
          <Btn onClick={() => open({ kind: 'add' })}>
            <Plus /> Add a spool <kbd>A</kbd>
          </Btn>
        </div>
        {pages.slice(0, 2).map(link)}
        <button type="button" class="fab" aria-label="Log a print" onClick={() => open({ kind: 'print' })}>
          <Printer />
        </button>
        {pages.slice(2).map(link)}
      </nav>
      <Page />
      {here.to === '/' && (
        <button type="button" class="add" aria-label="Add a spool" onClick={() => open({ kind: 'add' })}>
          <Plus />
        </button>
      )}
    </div>
  )
}

function App() {
  const share = path.value.match(/^\/s\/([^/]+)$/)
  if (share) return <PublicShare token={share[1]} />
  if (bootError.value) return <BootError text={bootError.value} />
  if (!booted.value)
    return (
      <main class="page boot">
        <div class="cards">
          <Skeletons />
        </div>
      </main>
    )
  if (instance.value?.setup_required) return <Setup />
  if (!user.value) return <SignIn />
  return <Shell />
}

function Root() {
  return (
    <>
      <App />
      {user.value && sheets.value.map((s, i) => <div key={keyOf(s, i)}>{renderSheet(s)}</div>)}
      <Toasts />
    </>
  )
}

if (!location.pathname.startsWith('/s/')) boot()
render(<Root />, document.getElementById('app')!)
