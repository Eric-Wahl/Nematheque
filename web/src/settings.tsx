import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ChartPie, ChevronRight, Copy, Download, ExternalLink, History, RefreshCw, Trash2, Upload } from 'lucide-preact'
import { api, get, type Export, type ImportResult, type Token, type User } from './api'
import { attempt, facets, go, instance, isAdmin, loadFacets, loadPrints, open, prints, racks, refresh, signOut, spools, toast, user, wishes } from './store'
import { HistorySetting } from './history'
import { ScanSetting } from './scan'
import { copy, ShareLinks } from './share'
import { Credit } from './spool'
import { TwoFactorBlock } from './twofactor'
import { Btn, date, Segmented, Skeletons, Text, Toggle, useBusy } from './ui'

export function Settings() {
  return (
    <main class="page narrow">
      <div class="top">
        <h1>Settings</h1>
      </div>
      {user.value?.print_history && (
        <Jump to="/history">
          <History /> Print history <ChevronRight />
        </Jump>
      )}
      <Jump to="/stats">
        <ChartPie /> Stats <ChevronRight />
      </Jump>
      <Account />
      <HistorySetting />
      <ScanSetting />
      <section class="block">
        <h2>Share links</h2>
        <ShareLinks />
      </section>
      <Backup />
      <Tokens />
      {isAdmin.value && <Server />}
      {isAdmin.value && <Users />}
      {isAdmin.value && <CatalogUpdate />}
      <p class="hint">
        Nêmathèque {instance.value?.version} (
        <a href="https://nematheque.com/changelog/" target="_blank" rel="noreferrer">
          changelog
        </a>
        ), open source on{' '}
        <a href="https://github.com/Eric-Wahl/Nematheque" target="_blank" rel="noreferrer">
          GitHub <ExternalLink />
        </a>
        . Guides and news on{' '}
        <a href="https://nematheque.com/" target="_blank" rel="noreferrer">
          nematheque.com <ExternalLink />
        </a>
      </p>
      <Credit />
    </main>
  )
}

/** To a page that has no place in the bar of a small screen. */
const Jump = ({ to, children }: { to: string; children: ComponentChildren }) => (
  <a
    class="jump"
    href={to}
    onClick={(e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return
      e.preventDefault()
      go(to)
    }}
  >
    {children}
  </a>
)

function Account() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [show, setShow] = useState(false)
  const [busy, run] = useBusy()
  return (
    <section class="block">
      <h2>Account</h2>
      <p>
        Signed in as <strong>{user.value?.username}</strong>
        {isAdmin.value && ' (administrator)'}
      </p>
      {show ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            run(async () => {
              await api('POST', '/me/password', { current, new: next })
              setCurrent('')
              setNext('')
              setShow(false)
              toast('Password changed. Other devices are signed out')
            })
          }}
        >
          <input type="text" autoComplete="username" value={user.value?.username} hidden readOnly />
          <Text label="Current password" type="password" autoComplete="current-password" required value={current} onValue={setCurrent} />
          <Text label="New password" type="password" autoComplete="new-password" required minLength={10} value={next} onValue={setNext} hint="At least 10 characters." />
          <div class="actions">
            <Btn onClick={() => setShow(false)}>Cancel</Btn>
            <Btn kind="main" type="submit" busy={busy}>
              Change password
            </Btn>
          </div>
        </form>
      ) : (
        <div class="actions">
          <Btn onClick={() => setShow(true)}>Change password</Btn>
          <Btn
            onClick={() =>
              attempt(async () => {
                await api('POST', '/me/logout-everywhere')
                toast('Other devices are signed out')
              })
            }
          >
            Sign out other devices
          </Btn>
          <Btn onClick={() => attempt(signOut)}>Sign out</Btn>
        </div>
      )}
      <TwoFactorBlock />
    </section>
  )
}

const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
const listed = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? 'nothing') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)
const contents = (s: number, r: number, w: number, p = 0, c = 0) =>
  listed([s && plural(s, 'spool'), r && plural(r, 'rack'), w && plural(w, 'wish', 'wishes'), p && plural(p, 'print'), c && plural(c, 'catalog entry', 'catalog entries')].filter((x): x is string => !!x))

function Backup() {
  const picker = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<Export | null>(null)
  const [mode, setMode] = useState<'add' | 'replace'>('add')
  const [exporting, runExport] = useBusy()
  const [importing, runImport] = useBusy()
  const owned = [spools.value?.length ?? 0, racks.value?.length ?? 0, wishes.value?.length ?? 0, prints.value?.length ?? 0] as const
  const empty = !owned.some(Boolean)

  const save = () =>
    runExport(async () => {
      const data = await get<Export>('/export')
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      a.download = `nematheque-${data.exported_at.slice(0, 10)}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
    })

  const pick = (f?: File) =>
    attempt(async () => {
      if (!f) return
      const data = await f.text().then(JSON.parse).catch(() => null)
      if (data?.app !== 'nematheque' || ![data.spools, data.racks, data.wishlist, data.catalog].every(Array.isArray)) throw new Error('This file is not a Nêmathèque export')
      await loadPrints() // to say what replacing would delete
      setMode('add')
      setFile(data)
    })

  const load = async () => {
    const r = await api<ImportResult>('POST', `/import?mode=${mode}`, file)
    setFile(null)
    toast(`Imported ${contents(r.spools, r.racks, r.wishes, r.prints, r.catalog)}` + (r.generic ? `. ${r.generic} not in this catalog, kept as generic` : ''))
    await Promise.all([refresh(), loadFacets()])
  }

  return (
    <section class="block">
      <h2>Export and import</h2>
      <p>
        One file with your spools, racks, wishlist and print history{isAdmin.value && ', and the filaments you added or edited in the catalog'}. Keep it as a backup or move it to another server.
      </p>
      <div class="actions">
        <Btn busy={exporting} onClick={save}>
          <Download /> Export
        </Btn>
        <Btn onClick={() => picker.current!.click()}>
          <Upload /> Import a file
        </Btn>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            pick(e.currentTarget.files?.[0])
            e.currentTarget.value = '' // the same file can be picked again
          }}
        />
      </div>
      {file && (
        <div class="panel">
          <p>
            Exported on {date(file.exported_at)}: {contents(file.spools.length, file.racks.length, file.wishlist.length, file.prints?.length ?? 0, isAdmin.value ? file.catalog.filter((f) => f.edited && !f.hidden).length : 0)}.
          </p>
          {!empty && (
            <>
              <Segmented
                label="How to import"
                value={mode}
                onValue={setMode}
                options={[
                  { value: 'add', label: 'Add to mine' },
                  { value: 'replace', label: 'Replace mine' },
                ]}
              />
              <p class="hint">{mode === 'add' ? 'Everything you have stays. Importing the same file twice gives you two of each.' : `Deletes your ${contents(...owned)} first. Share links stay, but lose their spools.`}</p>
            </>
          )}
          <div class="actions">
            <Btn
              kind="main"
              busy={importing}
              onClick={() =>
                mode === 'replace' && !empty
                  ? open({ kind: 'confirm', title: 'Replace everything you have?', text: `Your ${contents(...owned)} will be deleted and replaced with the file. This cannot be undone, so export them first if you may need them.`, action: 'Replace', run: load })
                  : runImport(load)
              }
            >
              Import
            </Btn>
            <Btn onClick={() => setFile(null)}>Cancel</Btn>
          </div>
        </div>
      )}
    </section>
  )
}

function Tokens() {
  const [list, setList] = useState<Token[] | null>(null)
  const [name, setName] = useState('')
  const [access, setAccess] = useState<'read' | 'write'>('read')
  const [fresh, setFresh] = useState<Token | null>(null)
  const [busy, run] = useBusy()
  useEffect(() => {
    get<Token[]>('/me/tokens').then(setList).catch((e) => toast(e.message, { bad: true }))
  }, [])
  return (
    <section class="block">
      <h2>API</h2>
      <p>
        Connect a scale, a script or another app with a token.{' '}
        <a href="/docs" target="_blank">
          API documentation <ExternalLink />
        </a>
      </p>
      {fresh?.secret && (
        <div class="panel">
          <p>Copy the token for {fresh.name} now. It will not be shown again.</p>
          <output class="secret">{fresh.secret}</output>
          <div class="actions">
            <Btn kind="main" onClick={() => copy(fresh.secret!)}>
              <Copy /> Copy token
            </Btn>
            <Btn onClick={() => setFresh(null)}>Done</Btn>
          </div>
        </div>
      )}
      {!list ? (
        <Skeletons n={1} class="pick" />
      ) : (
        !!list.length && (
          <ul class="rows">
            {list.map((t) => (
              <li key={t.id}>
                <span class="info">
                  <strong>{t.name}</strong>
                  <small>
                    {t.can_write ? 'Read and write' : 'Read only'}, {t.last_used_at ? `last used ${date(t.last_used_at)}` : 'never used'}
                  </small>
                </span>
                <button
                  type="button"
                  class="icon"
                  aria-label={`Revoke ${t.name}`}
                  onClick={() =>
                    open({
                      kind: 'confirm',
                      title: `Revoke ${t.name}?`,
                      text: 'Anything using this token loses access at once.',
                      action: 'Revoke',
                      run: async () => {
                        await api('DELETE', `/me/tokens/${t.id}`)
                        setList((l) => l!.filter((x) => x.id !== t.id))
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
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            const t = await api<Token>('POST', '/me/tokens', { name, can_write: access === 'write' })
            setFresh(t)
            setList((l) => [{ ...t, secret: undefined }, ...(l ?? [])])
            setName('')
          })
        }}
      >
        <Text label="New token" required maxLength={60} value={name} onValue={setName} placeholder="Kitchen scale" />
        <div class="actions">
          <Segmented
            label="Access"
            value={access}
            onValue={setAccess}
            options={[
              { value: 'read', label: 'Read only' },
              { value: 'write', label: 'Read and write' },
            ]}
          />
          <Btn type="submit" busy={busy}>
            Create token
          </Btn>
        </div>
      </form>
    </section>
  )
}

function Server() {
  const [url, setUrl] = useState('')
  const [reg, setReg] = useState<boolean | null>(null)
  const [busy, run] = useBusy()
  useEffect(() => {
    get<{ base_url: string; registration_open: boolean }>('/admin/settings')
      .then((s) => (setUrl(s.base_url), setReg(s.registration_open)))
      .catch((e) => toast(e.message, { bad: true }))
  }, [])
  return (
    <section class="block">
      <h2>Server</h2>
      {reg === null ? (
        <Skeletons n={1} class="pick" />
      ) : (
        <>
          <Toggle
            label="Let people create an account"
            hint="When off, only an admin can add users."
            on={reg}
            onChange={(v) =>
              attempt(async () => {
                setReg(v)
                try {
                  await api('PATCH', '/admin/settings', { registration_open: v })
                } catch (e) {
                  setReg(!v)
                  throw e
                }
              })
            }
          />
          <form
            onSubmit={(e) => {
              e.preventDefault()
              run(async () => {
                setUrl((await api<{ base_url: string }>('PATCH', '/admin/settings', { base_url: url })).base_url)
                toast('Public URL saved')
              })
            }}
          >
            <Text label="Public URL" type="url" required value={url} onValue={setUrl} hint="Used to build share links." />
            <div class="actions">
              <Btn type="submit" busy={busy}>
                Save URL
              </Btn>
            </div>
          </form>
        </>
      )}
    </section>
  )
}

function Users() {
  const [list, setList] = useState<User[] | null>(null)
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [reset, setReset] = useState<number | null>(null)
  const [newPw, setNewPw] = useState('')
  const [busy, run] = useBusy()
  useEffect(() => {
    get<User[]>('/admin/users').then(setList).catch((e) => toast(e.message, { bad: true }))
  }, [])
  const patch = (u: User, body: object) =>
    attempt(async () => {
      const n = await api<User>('PATCH', `/admin/users/${u.id}`, body)
      setList((l) => l!.map((x) => (x.id === n.id ? n : x)))
    })
  return (
    <section class="block">
      <h2>Users</h2>
      {!list ? (
        <Skeletons n={2} class="pick" />
      ) : (
        <ul class="rows">
          {list.map((u) => (
            <li key={u.id}>
              <span class="info">
                <strong>{u.username}</strong>
                <small>
                  {u.role === 'admin' ? 'Admin' : 'User'}, since {date(u.created_at)}
                  {u.two_factor && ', 2FA on'}
                  {u.disabled && ', disabled'}
                </small>
              </span>
              {u.id !== user.value?.id && (
                <div class="actions">
                  <button type="button" class="link" onClick={() => (setReset(reset === u.id ? null : u.id), setNewPw(''))}>
                    Password
                  </button>
                  {u.two_factor && (
                    <button
                      type="button"
                      class="link"
                      onClick={() =>
                        open({
                          kind: 'confirm',
                          title: `Turn off 2FA for ${u.username}?`,
                          text: 'For someone who lost their phone and recovery codes. Make sure it is really them asking: their password alone will be enough to sign in.',
                          action: 'Turn off',
                          run: () => patch(u, { two_factor: false }),
                        })
                      }
                    >
                      Turn off 2FA
                    </button>
                  )}
                  <button type="button" class="link" onClick={() => patch(u, { role: u.role === 'admin' ? 'user' : 'admin' })}>
                    {u.role === 'admin' ? 'Make user' : 'Make admin'}
                  </button>
                  <button type="button" class="link" onClick={() => patch(u, { disabled: !u.disabled })}>
                    {u.disabled ? 'Enable' : 'Disable'}
                  </button>
                  <button
                    type="button"
                    class="icon"
                    aria-label={`Delete ${u.username}`}
                    onClick={() =>
                      open({
                        kind: 'confirm',
                        title: `Delete ${u.username}?`,
                        text: 'Their inventory, wishlist and share links are deleted too. This cannot be undone.',
                        action: 'Delete user',
                        run: async () => {
                          await api('DELETE', `/admin/users/${u.id}`)
                          setList((l) => l!.filter((x) => x.id !== u.id))
                        },
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
              )}
              {reset === u.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    run(async () => {
                      await api('PATCH', `/admin/users/${u.id}`, { password: newPw })
                      setReset(null)
                      toast(`New password set for ${u.username}`)
                    })
                  }}
                >
                  <Text label={`New password for ${u.username}`} type="password" autoComplete="new-password" required minLength={10} value={newPw} onValue={setNewPw} />
                  <Btn type="submit" busy={busy}>
                    Set password
                  </Btn>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            const u = await api<User>('POST', '/admin/users', { username: name, password: pw })
            setList((l) => [...(l ?? []), u])
            setName('')
            setPw('')
          })
        }}
      >
        <div class="two">
          <Text label="New user" required value={name} onValue={setName} autoCapitalize="none" />
          <Text label="Password" type="password" autoComplete="new-password" required minLength={10} value={pw} onValue={setPw} />
        </div>
        <div class="actions">
          <Btn type="submit" busy={busy}>
            Add user
          </Btn>
        </div>
      </form>
    </section>
  )
}

function CatalogUpdate() {
  const [busy, run] = useBusy()
  const f = facets.value
  return (
    <section class="block">
      <h2>Catalog</h2>
      <p>
        {f ? `${f.total.toLocaleString('en')} filaments, data from ${date(f.version)}.` : 'Loading.'} An update keeps your own edits and takes up to a minute.
      </p>
      <div class="actions">
        <Btn
          busy={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ added: number }>('POST', '/catalog/sync')
              await loadFacets()
              toast(r.added ? `Catalog updated: ${r.added} new filaments` : 'The catalog is up to date')
            })
          }
        >
          <RefreshCw class={busy ? 'turning' : ''} /> {busy ? 'Updating' : 'Update the catalog'}
        </Btn>
      </div>
    </section>
  )
}
