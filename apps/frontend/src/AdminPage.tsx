import { useState, type FormEvent } from 'react'
import { ArrowRight, Percent, ShieldCheck, Wallet } from 'lucide-react'
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem'
import type { Manager } from './api'
import { formatFeeBps, formatTao, protocol } from './contracts'
import { FeeUpdateNotice } from './FeeUpdateNotice'
import { AdminRelaying } from './AdminRelaying'
import { AdminRewards } from './AdminRewards'
import { AdminValidators } from './AdminValidators'
import { DelegateSection, FrozenSection, RolesSection, SurplusSection, WindDownSection } from './AdminRelayerSections'
import { AddressLink, CopyButton } from './Links'
import { WorkspaceHeader } from './ProtocolHeader'

export const feeManagerActions = {
  setExitDelay: 'Exit delay update',
  scheduleWithdrawalFeeUpdate: 'Fee scheduling',
  cancelWithdrawalFeeUpdate: 'Fee update cancellation',
  executeWithdrawalFeeUpdate: 'Fee update execution',
  setFeeTreasury: 'Treasury update',
  grantRole: 'Role grant',
  revokeRole: 'Role removal',
  scheduleDelegateUpdate: 'Delegate scheduling',
  cancelDelegateUpdate: 'Delegate change cancellation',
  executeDelegateUpdate: 'Delegate change',
  followDelegateSwap: 'Hotkey swap follow-up',
  resolve: 'Freeze resolution',
  releaseExpiredFreeze: 'Freeze release',
  syncCustody: 'Collateral record update',
  sweepSurplus: 'Surplus transfer',
  startWindDown: 'Staking wind-down',
} as const

export type FeeManagerCall =
  | { functionName: 'setExitDelay'; args: [bigint] }
  | { functionName: 'scheduleWithdrawalFeeUpdate'; args: [number] }
  | { functionName: 'setFeeTreasury'; args: [Address] }
  | { functionName: 'grantRole' | 'revokeRole'; args: [Hex, Address] }
  | { functionName: 'scheduleDelegateUpdate' | 'followDelegateSwap'; args: [Hex] }
  | { functionName: 'resolve'; args: [Address, Hex] }
  | { functionName: 'releaseExpiredFreeze'; args: [Address] }
  | { functionName: 'cancelWithdrawalFeeUpdate' | 'executeWithdrawalFeeUpdate' | 'cancelDelegateUpdate'
      | 'executeDelegateUpdate' | 'syncCustody' | 'sweepSurplus' | 'startWindDown'; args: [] }

const tabs = [
  { id: 'fees', label: 'Fees & treasury' },
  { id: 'rewards', label: 'Rewards & miners' },
  { id: 'staking', label: 'Relayer staking' },
  { id: 'access', label: 'Access' },
] as const
type Tab = typeof tabs[number]['id']
const tabKey = 'confluxia.admin.tab'

type AdminPageProps = {
  owner: Address
  manager?: Manager
  unavailable: boolean
  feeRateLabel: string
  operation: string
  feedback?: { text: string; error: boolean }
  update: (call: FeeManagerCall) => Promise<void>
  claim: () => Promise<void>
}

function readAddress(value: string) {
  const address = value.trim()
  return isAddress(address) && !isAddressEqual(address, zeroAddress) ? getAddress(address) : undefined
}

export function AdminPage({ owner, manager, unavailable, feeRateLabel, operation, feedback, update, claim }: AdminPageProps) {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem(tabKey)
    return tabs.find(({ id }) => id === saved)?.id ?? 'fees'
  })
  function chooseTab(next: Tab) { setTab(next); sessionStorage.setItem(tabKey, next) }
  const [newFee, setNewFee] = useState('')
  const [newTreasury, setNewTreasury] = useState('')
  const [validation, setValidation] = useState<{ field: 'fee' | 'treasury'; message: string }>()
  const busy = Boolean(operation)
  const { maxFeeBps, rate: feeBps, pending, exitDelay, pendingExitDelay } = manager ?? {}
  const delay = manager?.feeDelay
  const notice = delay === undefined ? '' : delay % 3600 === 0 ? `${delay / 3600} hours` : `${delay} seconds`
  const canSchedule = pending === null && !unavailable && !busy && maxFeeBps !== undefined

  function saveFee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSchedule) return
    const next = Number(newFee)
    if (!newFee.trim() || !Number.isInteger(next) || next < 0 || next > maxFeeBps) {
      setValidation({ field: 'fee', message: `Enter a whole number from 0 to ${maxFeeBps} basis points.` })
      return
    }
    if (next === feeBps) return
    setValidation(undefined)
    void update({ functionName: 'scheduleWithdrawalFeeUpdate', args: [next] })
  }

  function saveTreasury(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next = readAddress(newTreasury)
    if (!next || isAddressEqual(next, protocol.feeManager)) {
      setValidation({ field: 'treasury', message: 'Enter a valid treasury address other than the fee contract address.' })
      return
    }
    setValidation(undefined)
    void update({ functionName: 'setFeeTreasury', args: [next] })
  }

  const nextTreasury = readAddress(newTreasury)

  return (
    <>
      <WorkspaceHeader title="Admin" description="Manage fees, rewards, relayer staking and access on Bittensor Testnet." />
      <p className="page-action"><a className="secondary-button" href="/admin/analytics">Miner analytics <ArrowRight size={16} /></a></p>
      <div className="panel admin-manager">
        <span><ShieldCheck size={18} /> Fee manager</span>
        <span className="identifier">
          <AddressLink address={protocol.feeManager} full />
          <CopyButton value={protocol.feeManager} label="Copy fee manager address" />
        </span>
      </div>

      {(operation || feedback) && <p className={`admin-feedback ${feedback?.error && !operation ? 'error' : ''}`}
        role={feedback?.error && !operation ? 'alert' : 'status'}>{operation || feedback?.text}</p>}

      <div className="admin-tabs segmented" role="group" aria-label="Admin categories">
        {tabs.map(({ id, label }) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => chooseTab(id)}>{label}</button>)}
      </div>

      {tab === 'fees' && <div className="admin-grid">
        <section className="panel admin-card" aria-labelledby="admin-fee-title">
          <div className="panel-heading">
            <span className="section-icon"><Percent size={19} aria-hidden="true" /></span>
            <div><h2 id="admin-fee-title">Withdrawal fee</h2><p>Applies across the current pools.</p></div>
          </div>
          <div className="admin-value"><span>Current rate</span><strong>{feeRateLabel}</strong></div>
          {pending && !unavailable ? <FeeUpdateNotice pending={pending} busy={busy}
            execute={() => void update({ functionName: 'executeWithdrawalFeeUpdate', args: [] })}
            cancel={() => void update({ functionName: 'cancelWithdrawalFeeUpdate', args: [] })} />
          : unavailable ? <p className="feedback error">Fee schedule unavailable.</p>
          : <form className="admin-form" onSubmit={saveFee}>
            <label htmlFor="admin-fee-bps">New rate in basis points</label>
            <input id="admin-fee-bps" type="number" inputMode="numeric" min={0} max={maxFeeBps} step={1} required
              aria-describedby="admin-fee-limit" value={newFee} placeholder={feeBps?.toString()} disabled={!canSchedule}
              onChange={(event) => { setNewFee(event.target.value); setValidation(undefined) }} />
            <small id="admin-fee-limit">{maxFeeBps === undefined ? unavailable ? 'Fee rules unavailable.' : 'Loading fee rules…'
              : `0 to ${maxFeeBps} basis points. The update can be applied after ${notice}.`}</small>
            {validation?.field === 'fee' && <p className="feedback error" role="alert">{validation.message}</p>}
            <button type="submit" className="primary-button" disabled={!canSchedule || !newFee || Number(newFee) === feeBps}>Schedule fee update</button>
          </form>}
        </section>

        <section className="panel admin-card" aria-labelledby="admin-treasury-title">
          <div className="panel-heading">
            <span className="section-icon"><Wallet size={19} aria-hidden="true" /></span>
            <div><h2 id="admin-treasury-title">Fee treasury</h2><p>Receives fees from all pools.</p></div>
          </div>
          <div className="admin-address"><span>Current treasury</span>{manager?.treasury ? <AddressLink address={manager.treasury} full /> : <code>{unavailable ? 'Unavailable' : 'Loading…'}</code>}</div>
          <form className="admin-form" onSubmit={saveTreasury}>
            <label htmlFor="admin-new-treasury">New treasury address</label>
            <input id="admin-new-treasury" spellCheck={false} autoComplete="off" placeholder="0x…" required value={newTreasury} disabled={busy}
              onChange={(event) => { setNewTreasury(event.target.value); setValidation(undefined) }} />
            {validation?.field === 'treasury' && <p className="feedback error" role="alert">{validation.message}</p>}
            <button type="submit" className="primary-button" disabled={busy || !newTreasury || Boolean(manager && nextTreasury && isAddressEqual(manager.treasury, nextTreasury))}>Update treasury</button>
          </form>
          <div className="admin-claim">
            <div><span>Accrued fees</span><strong>{manager ? `${formatTao(manager.accrued)} TAO` : unavailable ? 'Unavailable' : 'Loading…'}</strong></div>
            <button type="button" className="secondary-button" disabled={busy || !manager?.accrued} onClick={() => void claim()}>Send to treasury</button>
          </div>
        </section>
        {manager && <SurplusSection manager={manager} busy={busy} update={update} />}
      </div>}

      {tab === 'rewards' && <div className="admin-grid">
        <AdminRewards owner={owner} />
        <AdminRelaying owner={owner} />
        <AdminValidators owner={owner} />
      </div>}

      {tab === 'staking' && <div className="admin-grid">
        {exitDelay !== undefined && (
          <section className="panel admin-card">
            <div className="panel-heading">
              <span className="section-icon"><ShieldCheck size={19} /></span>
              <div><h2>Relayer exit delay</h2><p>New exits wait {exitDelay} seconds. Pending exits keep their unlock time.
                {pendingExitDelay && <> Rises to {pendingExitDelay.delay} seconds on {new Date(pendingExitDelay.effectiveAt * 1000).toLocaleString()}.</>}</p></div>
            </div>
            <form className="admin-form" key={exitDelay} onSubmit={event => {
              event.preventDefault()
              const seconds = Number(new FormData(event.currentTarget).get('seconds'))
              if (Number.isInteger(seconds) && seconds >= 3600 && seconds <= 31536000)
                void update({ functionName: 'setExitDelay', args: [BigInt(seconds)] })
            }}>
              <label htmlFor="exit-delay">Delay in seconds (1 hour to 365 days)</label>
              <input id="exit-delay" name="seconds" type="number" min="3600" max="31536000" required
                disabled={busy} defaultValue={exitDelay} />
              <small>A longer delay applies after one day. A shorter one applies at once. Either replaces a pending increase.</small>
              <div className="admin-buttons">
                <button className="secondary-button" disabled={busy}>Update exit delay</button>
                {pendingExitDelay && <button type="button" className="secondary-button" disabled={busy}
                  onClick={() => void update({ functionName: 'setExitDelay', args: [BigInt(exitDelay)] })}>Cancel increase</button>}
              </div>
            </form>
          </section>
        )}
        {manager && manager.netuid > 0 && <>
          <DelegateSection manager={manager} busy={busy} update={update} />
          <FrozenSection manager={manager} busy={busy} update={update} />
          {manager.windingDown !== null && <WindDownSection manager={manager} busy={busy} update={update} />}
        </>}
      </div>}

      {tab === 'access' && <div className="admin-grid">
        {manager ? <RolesSection owner={owner} manager={manager} busy={busy} update={update} />
          : <p className="index-note">{unavailable ? 'Roles unavailable.' : 'Loading roles…'}</p>}
      </div>}
    </>
  )
}
