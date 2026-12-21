import { useEffect, useState } from 'react'
import { useSignMessage } from 'wagmi'
import type { Address } from 'viem'
import { UserRound } from 'lucide-react'
import { allPools, formatTao, shortHex } from './contracts'
import { alpha, capacity, positionStatus, type Position } from './RelayersPanel'
import { AddressLink, TxLink } from './Links'

export type Challenge = { challenge_id: string; message: string }
type Windows = Record<string, { total_wei: string }>
type Report = {
  hotkey: string; netuid: number; relayer_enabled?: boolean
  neuron: { uid: number; incentive: number; emission_rao: string } | null
  operators: {
    evm_address: string; registered: boolean; position: Position | null
    reserved_wei: string; available_wei: string; paused: boolean; last_poll: string | null
  }[]
  earnings: { jobs: number; fee_wei: string; jobs_24h: number; fee_wei_24h: string }
  reward_epoch: Record<'traffic_fees_wei' | 'traffic_gas_wei' | 'gas_reward_wei' | 'fee_reward_wei' | 'traffic_reward_wei' | 'relay_gas_wei' | 'relay_reward_wei' | 'owed_wei', string> | null
  epoch_since_block?: number; fee_reward_percent?: number; epoch_blocks?: number
  reward_last_epoch?: Report['reward_epoch']; epoch_number?: number; last_epoch_number?: number
  recent_jobs: { id: string; pool: string; fee_wei: string; state: string; created: string; tx: string | null }[]
  traffic: { windows: Windows; addresses: { evm_address: string; windows: Windows }[] }
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function post<T>(path: string, body: object, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null)
  if (!response || response.status >= 500) throw new ApiError('The service is unavailable. Please retry shortly.', response?.status ?? 0)
  if (!response.ok) throw new ApiError(response.status === 422 ? 'Check the hotkey or signature format.' :
    'Could not verify the signature. Start over to get a new message.', response.status)
  return response.json()
}

/** The session token that the service issued after this wallet signed. It lets a refresh skip the signature. */
const sessionKey = (address: string) => 'confluxia.miner.session.' + address.toLowerCase()
const bearer = (token: string) => ({ Authorization: 'Bearer ' + token })

const jobLabels: Record<string, string> = {
  quoted: 'Reserved', ready: 'Assigned', accepted: 'In progress', finalized: 'Paid', expired: 'Expired',
  uncredited: 'Not credited', quarantined: 'Under review',
}

function Metrics({ rows }: { rows: [string, string][] }) {
  return <div className="volume-metrics">{rows.map(([label, value]) =>
    <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
}

function rewardRows(reward: Report['reward_epoch'], relaying: boolean): [string, string][] {
  const amount = (wei?: string) => formatTao(BigInt(wei ?? '0')) + ' TAO'
  return [
    ['Gas Reward', amount(reward?.gas_reward_wei)],
    ['Fee Reward', amount(reward?.fee_reward_wei)],
    ...(relaying || BigInt(reward?.relay_reward_wei ?? '0') > 0n ? [['Relaying', amount(reward?.relay_reward_wei)] as [string, string]] : []),
    ['Total', amount(reward?.owed_wei)],
  ]
}

function ReportView({ report, relaying }: { report: Report; relaying: boolean }) {
  const { neuron, operators, earnings, traffic, reward_epoch: reward, recent_jobs: jobs } = report
  const volume = new Map(traffic.addresses.map((row) => [row.evm_address, row.windows['24h'].total_wei]))
  const credited = operators.flatMap(({ evm_address, position }) => {
    const amount = BigInt(position?.claimable_tao_wei ?? '0')
    return amount > 0n ? [{ evm_address, amount }] : []
  })
  return <>
    <p className="index-note">{neuron
      ? <>Registered on SN{report.netuid} as UID {neuron.uid} · Emission {alpha(neuron.emission_rao)} alpha per tempo</>
      : <>This hotkey is not registered on SN{report.netuid}.{relaying && ' Register it before relaying.'}</>}</p>
    <h3 className="report-title">Subnet reward for epoch {report.epoch_number ?? '—'} <small>(in progress{report.epoch_since_block ? `, since block ${report.epoch_since_block}` : ''})</small></h3>
    <Metrics rows={rewardRows(reward, relaying)} />
    <h3 className="report-title">Last finished epoch {report.last_epoch_number ?? '—'} <small>{report.epoch_since_block && report.epoch_blocks
      ? `(blocks ${report.epoch_since_block - report.epoch_blocks + 1} to ${report.epoch_since_block})` : ''}</small></h3>
    <Metrics rows={rewardRows(report.reward_last_epoch ?? null, relaying)} />
    <p className="index-note">Gas Reward is the gas that your linked wallets spent on deposits and withdrawals. Fee Reward is {report.fee_reward_percent ?? 150}% of the protocol fee on your withdrawals, so bigger pools earn more. This epoch is the one in progress{report.epoch_since_block ? ` (since block ${report.epoch_since_block})` : ''}. The last finished epoch is what validators pay at its closing block. Validators use it to set weights. Bittensor pays it in alpha, and the amount can be lower when miner emission is short.</p>
    {relaying && <>
    <h3 className="report-title">Relayer</h3>
    <p className="index-note">Relaying is {report.relayer_enabled ? 'on' : 'off'} for this miner. Change it with <code>confluxia {report.relayer_enabled ? 'disable' : 'enable'}-relayer</code>.</p>
    <Metrics rows={[
      ['Fees in 24h', formatTao(BigInt(earnings.fee_wei_24h)) + ' TAO'], ['Relays in 24h', String(earnings.jobs_24h)],
      ['Fees all time', formatTao(BigInt(earnings.fee_wei)) + ' TAO'],
    ]} />
    </>}
    <h3 className="report-title">Traffic maker</h3>
    <Metrics rows={[
      ['Volume in 24h', formatTao(BigInt(traffic.windows['24h'].total_wei)) + ' TAO'],
      ['Volume in 7d', formatTao(BigInt(traffic.windows['7d'].total_wei)) + ' TAO'],
      ['All indexed volume', formatTao(BigInt(traffic.windows.all.total_wei)) + ' TAO'],
    ]} />
    <h3 className="report-title">Linked wallets</h3>
    {operators.length === 0 ? <p className="index-note">No wallets are linked. Run <code>confluxia link</code> in the miner CLI.</p>
      : <div className="table-scroll"><table className="pool-stats">
        <thead><tr><th>Wallet</th>{relaying && <><th>Relayer status</th><th>Alpha staked</th><th>Free capacity (TAO)</th><th>Reserved (TAO)</th></>}<th>Volume 24h (TAO)</th></tr></thead>
        <tbody>{operators.map((row) => {
          const status = row.paused ? { label: 'Paused', tone: 'reverted' }
            : !row.position ? { label: 'Not staked', tone: '' }
            : !row.registered ? { label: 'Not registered', tone: 'reverted' } : positionStatus(row.position)
          return <tr key={row.evm_address}>
            <th scope="row"><AddressLink address={row.evm_address} /></th>
            {relaying && <>
              <td><span className={`tx-status ${status.tone}`}>{status.label}</span></td>
              <td>{row.position ? alpha(row.position.alpha_rao) : '—'}</td>
              <td>{capacity(row.available_wei)}</td><td>{formatTao(BigInt(row.reserved_wei))}</td>
            </>}
            <td>{formatTao(BigInt(volume.get(row.evm_address) ?? '0'))}</td>
          </tr>
        })}</tbody>
      </table></div>}
    {credited.map(({ evm_address, amount }) => <p className="index-note" key={evm_address}>
      <AddressLink address={evm_address} /> has a claim on {formatTao(amount)} TAO held by the contract.
      Only <code>redeemTao</code> pays it, once the subnet’s alpha was converted to TAO. Leaving with <code>exit</code> gives it up.</p>)}
    {relaying && <>
    <h3 className="report-title">Recent relay jobs</h3>
    {jobs.length === 0 ? <p className="index-note">No relay jobs yet. Run <code>confluxia-relayer</code> after staking.</p>
      : <div className="table-scroll"><table className="pool-stats">
        <thead><tr><th>Created</th><th>Status</th><th>Pool</th><th>Fee (TAO)</th><th>Transaction</th></tr></thead>
        <tbody>{jobs.map((job) => <tr key={job.id}>
          <th scope="row">{new Date(job.created).toLocaleString()}</th>
          <td>{jobLabels[job.state] ?? job.state}</td>
          <td><a className="chain-link" href={'/address/' + job.pool} target="_blank" rel="noopener">{allPools.find(({ address }) => address.toLowerCase() === job.pool)?.amount ?? shortHex(job.pool)} TAO</a></td>
          <td>{formatTao(BigInt(job.fee_wei))}</td>
          <td>{job.tx ? <TxLink hash={job.tx} /> : '—'}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </>
}

export type WalletResult = { linked: boolean; registered: boolean; hotkey?: string; session?: string } & Partial<Report>

/** Signed in with the connected wallet. The service finds the hotkey that the wallet is linked to. */
export function useWalletReport(address: Address) {
  const sign = useSignMessage()
  const [result, setResult] = useState<WalletResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [restoring, setRestoring] = useState(false)
  // A report belongs to the wallet that signed for it. If this browser kept a session, use it instead of asking again.
  useEffect(() => {
    setResult(undefined)
    setError('')
    const token = localStorage.getItem(sessionKey(address))
    if (!token) return
    let current = true
    setRestoring(true)
    post<WalletResult>('miner/evm/report', {}, bearer(token))
      .then((data) => { if (current) setResult(data) })
      .catch((e) => {
        // An expired session is dropped. An outage keeps it, so a retry works.
        if (e instanceof ApiError && e.status === 401) localStorage.removeItem(sessionKey(address))
        else if (current) setError(e instanceof Error ? e.message : 'Request failed.')
      })
      .finally(() => { if (current) setRestoring(false) })
    return () => { current = false }
  }, [address])
  async function clear() {
    const token = localStorage.getItem(sessionKey(address))
    localStorage.removeItem(sessionKey(address))
    setResult(undefined)
    if (token) await post('miner/evm/logout', {}, bearer(token)).catch(() => undefined)
  }
  /** Reads the report again with the open session. */
  async function refresh() {
    const token = localStorage.getItem(sessionKey(address))
    if (token) setResult(await post<WalletResult>('miner/evm/report', {}, bearer(token)))
  }
  async function verify() {
    setBusy(true)
    setError('')
    try {
      const challenge = await post<Challenge>('miner/evm/challenge', { evm_address: address })
      const signature = await sign.signMessageAsync({ account: address, message: challenge.message })
      const data = await post<WalletResult>('miner/evm/status', {
        challenge_id: challenge.challenge_id, evm_signature: signature,
      })
      if (data.session) localStorage.setItem(sessionKey(address), data.session)
      setResult(data)
    } catch (e) {
      setError(sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.')
    } finally { setBusy(false) }
  }
  return { result, busy, restoring, error, verify, refresh, clear }
}

function WalletReport({ address, relaying }: { address: Address; relaying: boolean }) {
  const { result, busy, restoring, error, verify, clear } = useWalletReport(address)
  return <>
    {restoring && <p className="index-note" role="status">Loading your report…</p>}
    {!result && !restoring && <div className="admin-form admin-card">
      <p>Verify that you own <AddressLink address={address} />. You sign a message, which costs no gas and sends no transaction.</p>
      {error && <p className="feedback error" role="alert">{error}</p>}
      <button type="button" className="text-button" disabled={busy} onClick={() => void verify()}>
        {busy ? 'Waiting for signature…' : 'Verify wallet'}</button>
    </div>}
    {result && !result.linked && <p className="feedback error" role="alert">
      This wallet is not linked to a miner hotkey. Run <code>confluxia link</code> in the miner CLI to link it.</p>}
    {result?.linked && !result.registered && <p className="feedback error" role="alert">
      The hotkey linked to this wallet (<code>{result.hotkey}</code>) is no longer registered on the subnet.
      Register it again, or link this wallet to a registered hotkey.</p>}
    {result?.linked && result.registered && <>
      <p className="index-note">Hotkey <code>{result.hotkey}</code></p>
      <ReportView report={result as Report} relaying={relaying} />
    </>}
    {result && <button className="text-button" type="button" onClick={() => void clear()}>Sign out</button>}
  </>
}

export function MinerReport({ relaying, address, connect }: { relaying: boolean; address?: Address; connect: () => void }) {
  return <section className="panel leaderboard" aria-labelledby="my-miner-title">
    <div className="panel-heading activity-heading">
      <span className="section-icon"><UserRound size={19} /></span>
      <div><h2 id="my-miner-title">My miner</h2><p>Sign a message with your connected wallet to see your rewards and traffic{relaying && ', relayer stake, earnings and jobs'}. Only you can see this report.</p></div>
    </div>
    {address ? <WalletReport address={address} relaying={relaying} /> : <div className="admin-form admin-card">
      <p>Connect the EVM wallet that you linked to your miner hotkey with <code>confluxia link</code>.</p>
      <button type="button" className="primary-button" onClick={connect}>Connect wallet</button>
    </div>}
  </section>
}
