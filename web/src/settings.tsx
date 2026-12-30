import { useEffect, useState } from 'preact/hooks'
import { Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-preact'
import { api, get, type Token, type User } from './api'
import { attempt, facets, instance, isAdmin, loadFacets, open, signOut, toast, user } from './store'
import { copy, ShareLinks } from './share'
import { Credit } from './spool'
import { Btn, date, Segmented, Skeletons, Text, Toggle, useBusy } from './ui'

export function Settings() {
  return (
    <main class="page narrow">
      <div class="top">
        <h1>Settings</h1>
      </div>
      <Account />
      <section class="block">
        <h2>Share links</h2>
        <ShareLinks />
      </section>
      <Tokens />
      {isAdmin.value && <Server />}
      {isAdmin.value && <Users />}
      {isAdmin.value && <CatalogUpdate />}
      <p class="hint">
        Nêmathèque {instance.value?.version}, open source on{' '}
        <a href="https://github.com/Eric-Wahl/Nematheque" target="_blank" rel="noreferrer">
          GitHub <ExternalLink />
        </a>
      </p>
      <Credit />
    </main>
  )
}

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
                  {u.disabled && ', disabled'}
                </small>
              </span>
              {u.id !== user.value?.id && (
                <div class="actions">
                  <button type="button" class="link" onClick={() => (setReset(reset === u.id ? null : u.id), setNewPw(''))}>
                    Password
                  </button>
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
