import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'
import { useSignMessage } from 'wagmi'
import type { Address } from 'viem'
import { apiGet } from './api'
import { post } from './AdminRelaying'

type Validators = { configured: string[]; added: { hotkey: string; added_at: string }[]; permit_access: boolean }

/** Admins add or remove validator hotkeys here, with no backend restart. Each change is signed with the admin wallet. */
export function AdminValidators({ owner }: { owner: Address }) {
  const client = useQueryClient()
  const sign = useSignMessage()
  const list = useQuery({ queryKey: ['validators'], refetchInterval: 30_000,
    queryFn: ({ signal }) => apiGet<Validators>('validators', signal) })
  const [hotkey, setHotkey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function change(target: string, add: boolean) {
    setBusy(true)
    setError('')
    try {
      const body = { hotkey: target, add }
      const challenge = await post<{ challenge_id: string; message: string }>('admin/validators/challenge', { ...body, evm_address: owner })
      const signature = await sign.signMessageAsync({ account: owner, message: challenge.message })
      const result = await post<Validators>('admin/validators/change', {
        ...body, challenge_id: challenge.challenge_id, evm_signature: signature,
      })
      client.setQueryData(['validators'], result)
      if (add) setHotkey('')
    } catch (e) {
      setError(sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.')
    } finally { setBusy(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void change(hotkey.trim(), true)
  }

  return <section className="panel admin-card" aria-labelledby="admin-validators-title">
    <div className="panel-heading">
      <span className="section-icon"><ShieldCheck size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-validators-title">Validators</h2>
        <p>Hotkeys that may fetch weights. Changes apply at once, with no restart.</p></div>
    </div>
    {list.isError && <p className="feedback error" role="alert">Validator list unavailable.</p>}
    {list.data?.configured.map((key) => <div className="admin-address" key={key}>
      <span>From backend configuration</span><code>{key}</code></div>)}
    {list.data?.added.map((row) => <div className="admin-address" key={row.hotkey}>
      <span>Added by an admin</span><code>{row.hotkey}</code>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void change(row.hotkey, false)}>Remove</button>
    </div>)}
    {list.data && !list.data.configured.length && !list.data.added.length && <p className="index-note">No validator hotkey is set.</p>}
    {list.data?.permit_access && <p className="index-note">Any hotkey with a validator permit on the subnet is also accepted.</p>}
    <form className="admin-form" onSubmit={submit}>
      <label htmlFor="validator-hotkey">Add a validator hotkey</label>
      <input id="validator-hotkey" required pattern="5[1-9A-HJ-NP-Za-km-z]{47}" placeholder="SS58 address starting with 5"
        spellCheck={false} autoComplete="off" value={hotkey} disabled={busy} onChange={event => { setHotkey(event.target.value); setError('') }} />
      <small>You sign a message with your admin wallet. It costs no gas.</small>
      {error && <p className="feedback error" role="alert">{error}</p>}
      <button type="submit" className="primary-button" disabled={busy || !hotkey}>{busy ? 'Waiting for signature…' : 'Add validator'}</button>
    </form>
  </section>
}
