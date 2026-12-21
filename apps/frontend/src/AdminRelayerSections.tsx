import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { KeyRound, Network, Power, Snowflake, Users } from 'lucide-react'
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem'
import { apiGet, type Manager } from './api'
import type { FeeManagerCall } from './AdminPage'
import { adminRole, formatTao, freezerRole, hotkeyBytes } from './contracts'
import { alpha } from './RelayersPanel'
import { AddressLink } from './Links'

type SectionProps = {
  manager: Manager
  busy: boolean
  update: (call: FeeManagerCall) => Promise<void>
}

const date = (seconds: number) => new Date(seconds * 1000).toLocaleString()

export function RolesSection({ manager, busy, update, owner }: SectionProps & { owner: Address }) {
  const [account, setAccount] = useState('')
  const [role, setRole] = useState<'admin' | 'freezer'>('freezer')
  const [error, setError] = useState('')
  const { admins, freezers } = manager

  function grant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = account.trim()
    const address = isAddress(text) && !isAddressEqual(text, zeroAddress) ? getAddress(text) : undefined
    const holds = (list: Address[]) => address && list.some((entry) => isAddressEqual(entry, address))
    if (!address) return setError('Enter a valid wallet address.')
    if (holds(role === 'admin' ? admins : freezers)) return setError(`This address is already ${role === 'admin' ? 'an admin' : 'a freezer'}.`)
    if (holds(role === 'admin' ? freezers : admins)) return setError('One address cannot be both admin and freezer. Remove its current role first.')
    setError('')
    if (role === 'admin' && !window.confirm(`Make ${address} an admin?\n\nAdmins have full control and can remove every other admin, including you.`)) return
    void update({ functionName: 'grantRole', args: [role === 'admin' ? adminRole : freezerRole, address] })
  }

  function revoke(name: string, roleId: Hex, address: Address) {
    const self = isAddressEqual(address, owner) ? '\n\nThis is your own wallet. You will lose access to this page.' : ''
    if (window.confirm(`Remove the ${name} role from ${address}?${self}`)) void update({ functionName: 'revokeRole', args: [roleId, address] })
  }

  const list = (name: string, roleId: Hex, members: Address[], locked: boolean) => <ul className="admin-list">
    {members.map((address) => <li key={address}>
      <span><AddressLink address={address} full />{isAddressEqual(address, owner) && ' (you)'}</span>
      <button type="button" className="secondary-button" aria-label={`Remove ${name} ${address}`} disabled={busy || locked}
        onClick={() => revoke(name, roleId, address)}>Remove</button>
    </li>)}
  </ul>

  return <section className="panel admin-card" aria-labelledby="admin-roles-title">
    <div className="panel-heading">
      <span className="section-icon"><Users size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-roles-title">Roles</h2><p>Admins control the contract. Freezers can only freeze relayer positions.</p></div>
    </div>
    <h3 className="admin-subtitle">Admins</h3>
    {list('admin', adminRole, admins, admins.length === 1)}
    {admins.length === 1 && <p className="admin-note">The last admin cannot be removed. Add another one first.</p>}
    <h3 className="admin-subtitle">Freezers</h3>
    {freezers.length ? list('freezer', freezerRole, freezers, false)
      : <p className="admin-note">No freezer is set, so nobody can freeze a relayer.</p>}
    <form className="admin-form admin-grant" onSubmit={grant}>
      <label htmlFor="admin-role-account">Add an address</label>
      <input id="admin-role-account" spellCheck={false} autoComplete="off" placeholder="0x…" required value={account} disabled={busy}
        onChange={(event) => { setAccount(event.target.value); setError('') }} />
      <label htmlFor="admin-role">Role</label>
      <select id="admin-role" value={role} disabled={busy}
        onChange={(event) => { setRole(event.target.value as typeof role); setError('') }}>
        <option value="freezer">Freezer</option>
        <option value="admin">Admin</option>
      </select>
      {error && <p className="feedback error" role="alert">{error}</p>}
      <button type="submit" className="primary-button" disabled={busy || !account}>Add role</button>
    </form>
  </section>
}

export function DelegateSection({ manager, busy, update }: SectionProps) {
  const [hotkey, setHotkey] = useState('')
  // Only hotkeys that are registered now can be chosen, so a typo cannot become the delegate.
  const subnet = useQuery({
    queryKey: ['subnet'], refetchInterval: 60_000,
    queryFn: ({ signal }) => apiGet<{ neurons: { uid: number; hotkey: string | null }[] }>('subnet', signal),
  })
  const choices = subnet.data?.neurons.filter((neuron) => neuron.hotkey && neuron.hotkey !== manager.delegate) ?? []
  const { pendingDelegate: pending, custodyLost } = manager
  const staked = manager.totalShares > 0n
  const canFollow = custodyLost && manager.windingDown !== null && !manager.subnetReplaced
  const unrecorded = manager.custody === null ? 0n : BigInt(manager.custody) - BigInt(manager.recordedCustody)
  // The first deployed manager cannot record emissions.
  const canSync = staked && !custodyLost && unrecorded > 0n && manager.windingDown !== null

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!choices.some((neuron) => neuron.hotkey === hotkey)) return
    void update({ functionName: canFollow ? 'followDelegateSwap' : 'scheduleDelegateUpdate', args: [hotkeyBytes(hotkey)] })
  }

  return <section className="panel admin-card" aria-labelledby="admin-delegate-title">
    <div className="panel-heading">
      <span className="section-icon"><Network size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-delegate-title">Delegate hotkey</h2><p>Holds all relayer collateral on SN{manager.netuid}.</p></div>
    </div>
    <div className="admin-address"><span>Current delegate</span><code>{manager.delegate}</code></div>
    <div className="admin-value"><span>Alpha held</span><strong>{manager.custody === null ? 'Unavailable' : alpha(manager.custody)}</strong></div>
    {canSync && <div className="admin-claim">
      <div><span>Emissions not recorded yet</span><strong>{alpha(String(unrecorded))}</strong></div>
      <button type="button" className="secondary-button" disabled={busy}
        onClick={() => void update({ functionName: 'syncCustody', args: [] })}>Record emissions</button>
    </div>}
    {canSync && <p className="admin-note">Record them regularly. After a hotkey swap, the contract only requires the recorded alpha under the new hotkey.</p>}
    {manager.subnetReplaced ? <p className="feedback error" role="alert">Another subnet now uses SN{manager.netuid}. Staking, normal exits and capacity are closed. Relayers redeem their share of the TAO instead.</p>
      : custodyLost && <p className="feedback error" role="alert">The collateral is no longer under this hotkey. Staking, exits and capacity are paused.
      {(!pending || canFollow) && ' If its owner swapped the hotkey, select the new one below.'}</p>}
    {pending && <div className="fee-update-notice">
      <div><strong>Scheduled delegate</strong><p><code>{pending.delegate}</code></p>
        <p>{pending.expired ? 'Expired. Cancel it before scheduling another change.' : pending.ready ? 'Ready to apply.'
          : `Can be applied from ${date(pending.executeAfter)}.`}</p></div>
      <div className="admin-buttons">
        <button type="button" className="secondary-button" disabled={busy || !pending.ready || manager.subnetReplaced}
          onClick={() => void update({ functionName: 'executeDelegateUpdate', args: [] })}>Apply delegate</button>
        <button type="button" className="secondary-button" disabled={busy}
          onClick={() => void update({ functionName: 'cancelDelegateUpdate', args: [] })}>Cancel change</button>
      </div>
    </div>}
    {!manager.subnetReplaced && (!pending || canFollow) && <form className="admin-form" onSubmit={submit}>
      <label htmlFor="admin-delegate">New delegate</label>
      <select id="admin-delegate" required value={hotkey} disabled={busy || !choices.length} onChange={(event) => setHotkey(event.target.value)}>
        <option value="">{subnet.isError ? 'Subnet data unavailable' : subnet.isPending ? 'Loading hotkeys…' : choices.length ? 'Select a registered hotkey' : 'No other registered hotkey'}</option>
        {choices.map((neuron) => <option key={neuron.uid} value={neuron.hotkey!}>UID {neuron.uid} · {neuron.hotkey}</option>)}
      </select>
      <small>{canFollow ? 'Applies at once. A change scheduled to another hotkey stays scheduled. The contract accepts only the hotkey that now holds the collateral.'
        : staked ? 'Can be applied after one day. Applying it moves all relayer collateral to the new hotkey.'
        : 'Can be applied after one day. Nobody has staked yet, so check the hotkey carefully.'}</small>
      <button type="submit" className="primary-button" disabled={busy || !hotkey}>{canFollow ? 'Follow hotkey swap' : 'Schedule delegate change'}</button>
    </form>}
  </section>
}

type Frozen = { operator: Address; frozen: boolean; evidence: Hex | null; frozen_at: number | null; alpha_rao: string }

export function FrozenSection({ manager, busy, update }: SectionProps) {
  const relayers = useQuery({
    queryKey: ['relayers'], refetchInterval: 30_000,
    queryFn: ({ signal }) => apiGet<{ items: Frozen[] }>('relayers', signal),
  })
  const frozen = relayers.data?.items.filter((item) => item.frozen && item.evidence) ?? []
  return <section className="panel admin-card" aria-labelledby="admin-frozen-title">
    <div className="panel-heading">
      <span className="section-icon"><Snowflake size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-frozen-title">Frozen relayers</h2><p>Review the evidence, then resolve a case to return the position to its operator.</p></div>
    </div>
    {relayers.isError ? <p className="admin-note" role="status">Could not load relayers.</p>
      : relayers.isPending ? <p className="admin-note">Loading relayers…</p>
      : !frozen.length && <p className="admin-note">No relayer is frozen.</p>}
    <ul className="admin-list">{frozen.map((item) => {
      const expires = (item.frozen_at ?? 0) + manager.maxFreeze
      return <li key={item.operator} className="admin-case">
        <div><AddressLink address={item.operator} full />
          <p className="admin-note">{alpha(item.alpha_rao)} alpha · Frozen {date(item.frozen_at ?? 0)}</p>
          <p className="admin-note">Evidence <code>{item.evidence}</code></p>
          <p className="admin-note">{manager.now >= expires ? 'The freeze has expired. Anyone can release it, which starts the relayer’s exit. Resolve it to return the position to service.' : `Anyone can release it from ${date(expires)}.`}</p></div>
        <div className="admin-buttons">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => {
            if (window.confirm(`Resolve the case against ${item.operator}?\n\nThis ends the freeze. The same evidence cannot be used again.`))
              void update({ functionName: 'resolve', args: [item.operator, item.evidence!] })
          }}>Resolve</button>
          {manager.now >= expires && <button type="button" className="secondary-button" disabled={busy}
            onClick={() => {
              if (window.confirm(`Release ${item.operator}?\n\nThe position will start to exit and cannot relay again. To return it to service, use Resolve instead.`))
                void update({ functionName: 'releaseExpiredFreeze', args: [item.operator] })
            }}>Release expired freeze</button>}
        </div>
      </li>
    })}</ul>
  </section>
}

export function SurplusSection({ manager, busy, update }: SectionProps) {
  const staked = manager.totalShares > 0n
  return <section className="panel admin-card" aria-labelledby="admin-surplus-title">
    <div className="panel-heading">
      <span className="section-icon"><KeyRound size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-surplus-title">Surplus TAO</h2><p>TAO in the contract beyond the accrued fees.</p></div>
    </div>
    <div className="admin-value"><span>Surplus</span><strong>{formatTao(manager.surplus)} TAO</strong></div>
    <p className="admin-note">{staked ? 'Relayers have first claim on it. It can be sent to the treasury once every position has exited.'
      : <>Goes to the current fee treasury <AddressLink address={manager.treasury} full />.</>}</p>
    <div className="admin-buttons"><button type="button" className="secondary-button" disabled={busy || staked || !manager.surplus}
      onClick={() => void update({ functionName: 'sweepSurplus', args: [] })}>Send surplus to treasury</button></div>
  </section>
}

export function WindDownSection({ manager, busy, update }: SectionProps) {
  const [understood, setUnderstood] = useState(false)
  return <section className="panel admin-card" aria-labelledby="admin-wind-down-title">
    <div className="panel-heading">
      <span className="section-icon"><Power size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-wind-down-title">Wind down staking</h2><p>Use this promptly after SN{manager.netuid} was dissolved and its alpha became TAO.</p></div>
    </div>
    {manager.subnetReplaced && !manager.windingDown && <p className="feedback error" role="alert">Another subnet now uses SN{manager.netuid}, so staking is already closed. Starting the wind-down makes that permanent, and anyone can do it.</p>}
    {manager.windingDown ? <p className="admin-note" role="status">Staking is closed for good. Relayers can exit or redeem their share of the TAO.</p>
      : <form className="admin-form" onSubmit={(event) => {
        event.preventDefault()
        if (window.confirm('Close staking permanently?\n\nThis cannot be undone. A new contract would be needed to accept relayers again.'))
          void update({ functionName: 'startWindDown', args: [] })
      }}>
        <label className="admin-check"><input type="checkbox" checked={understood} disabled={busy}
          onChange={(event) => setUnderstood(event.target.checked)} /> I understand that this permanently closes staking and removes all relay capacity.</label>
        <button type="submit" className="secondary-button" disabled={busy || !understood}>Start wind-down</button>
      </form>}
  </section>
}
