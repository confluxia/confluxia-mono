import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { RadioTower } from 'lucide-react'
import { useSignMessage } from 'wagmi'
import { isAddress, type Address } from 'viem'
import { useRelayInfo } from './relayInfo'

type Challenge = { challenge_id: string; message: string }

export async function post<T>(path: string, body: object): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null)
  if (!response || response.status >= 500) throw new Error('The service is unavailable. Please retry shortly.')
  if (response.status === 403) throw new Error('This hotkey is not an admin hotkey.')
  if (!response.ok) throw new Error(response.status === 422 ? 'Check the hotkey or signature format.' :
    'Could not verify the signature. Start over to get a new message.')
  return response.json()
}

/** Switches relaying on or off for every miner. The connected admin wallet signs a message, and sends no transaction. */
export function AdminRelaying({ owner }: { owner: Address }) {
  const client = useQueryClient()
  const sign = useSignMessage()
  const info = useRelayInfo()
  const [busy, setBusy] = useState(false)
  // Each part shows its own result, next to the button that caused it.
  const [result, setResult] = useState<{ part: 'status' | 'mode'; text: string; error?: boolean }>()
  const [mode, setMode] = useState<'private' | 'public'>()
  const [relayer, setRelayer] = useState<string>()
  const open = info.data?.open
  const current = info.data?.mode
  const selected = mode ?? current ?? 'private'
  const address = (relayer ?? info.data?.private_relayer ?? '').trim()
  const validMode = selected === 'public' || isAddress(address)
  const changed = selected !== current || (selected === 'private' && address.toLowerCase() !== info.data?.private_relayer)

  async function switchMode(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setResult(undefined)
    try {
      const change = { mode: selected, private_relayer: selected === 'private' ? address : null }
      const challenge = await post<Challenge>('admin/relaying/mode/challenge', { evm_address: owner, ...change })
      const signature = await sign.signMessageAsync({ account: owner, message: challenge.message })
      await post('admin/relaying/mode', { challenge_id: challenge.challenge_id, evm_signature: signature, ...change })
      setResult({ part: 'mode', text: selected === 'private' ? 'Saved. Every withdrawal now goes to your relayer.' : "Saved. Withdrawals now go to miners' relayers." })
      setMode(undefined)
      setRelayer(undefined)
      await client.invalidateQueries({ queryKey: ['relay-info'] })
    } catch (e) {
      setResult({ part: 'mode', error: true, text: sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.' })
    } finally { setBusy(false) }
  }
  const enable = open === false

  async function submit() {
    setBusy(true)
    setResult(undefined)
    try {
      const challenge = await post<Challenge>('admin/relaying/challenge', { evm_address: owner, enabled: enable })
      const signature = await sign.signMessageAsync({ account: owner, message: challenge.message })
      const answer = await post<{ relaying_enabled: boolean }>(`admin/relaying/${enable ? 'enable' : 'disable'}`, {
        challenge_id: challenge.challenge_id, evm_signature: signature,
      })
      setResult({ part: 'status', text: answer.relaying_enabled ? 'Relaying is on.' : 'Relaying is switched off.' })
      await client.invalidateQueries({ queryKey: ['relay-info'] })
      await client.invalidateQueries({ queryKey: ['relay-totals'] })
    } catch (e) {
      setResult({ part: 'status', error: true, text: sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.' })
    } finally { setBusy(false) }
  }

  const feedback = (part: 'status' | 'mode') => result?.part === part &&
    <p className={`feedback ${result.error ? 'error' : ''}`} role={result.error ? 'alert' : 'status'}>{result.text}</p>
  const saved = info.data?.private_relayer

  return <section className="panel admin-card" aria-labelledby="admin-relaying-title">
    <div className="panel-heading">
      <span className="section-icon"><RadioTower size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-relaying-title">Relaying</h2>
        <p>Withdrawals made directly on the pools are never affected.</p></div>
    </div>

    <form className="relay-mode" onSubmit={event => void switchMode(event)}>
      <fieldset disabled={busy || !info.data}>
        <legend>Who relays</legend>
        {([['private', 'Private', 'Only your relayer gets withdrawals.'],
          ['public', 'Public', "Miners' relayers, picked at random by stake."]] as const).map(([value, title, text]) =>
          <label key={value} className="relay-option">
            <input type="radio" name="relay-mode" checked={selected === value} onChange={() => setMode(value)} />
            <span><strong>{title}</strong><small>{text}</small></span>
          </label>)}
      </fieldset>
      {selected === 'private' && <div className="relay-address">
        <div><label htmlFor="private-relayer">Relayer's EVM address</label>
          {current === 'private' && saved && <span className={`tx-status ${info.data?.private_online ? 'confirmed' : 'reverted'}`}>
            {info.data?.private_online ? 'Online' : 'Offline'}</span>}</div>
        <input id="private-relayer" spellCheck={false} autoComplete="off" value={relayer ?? saved ?? ''} disabled={busy || !info.data}
          placeholder="0x…" onChange={event => setRelayer(event.target.value)} />
        <small>The address of the key that confluxia-relayer runs with.</small>
      </div>}
      <button type="submit" className="primary-button" disabled={busy || !info.data?.configured || !validMode || !changed}>Save</button>
      {feedback('mode')}
    </form>
    {current === 'public' && <div className="relay-switch">
    <div className="admin-value">
      <div><span>Miners' relaying</span>
        <strong>{!info.data ? (info.isError ? 'Unavailable' : 'Loading…') : !info.data.configured ? 'Not configured'
          : open ? 'On' : 'Switched off'}</strong></div>
      <button type="button" className={enable ? 'primary-button' : 'secondary-button'} disabled={busy || open === undefined || !info.data?.configured}
        onClick={() => void submit()}>{enable ? 'Turn on' : 'Switch off'}</button>
    </div>
    {feedback('status')}

    </div>}
    <p className="admin-note">{busy ? 'Waiting for your signature…' : 'Each change is signed with your admin wallet. It costs no gas.'}</p>
  </section>
}
