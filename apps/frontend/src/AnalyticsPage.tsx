import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChartNoAxesColumn, Download } from 'lucide-react'
import { useSignMessage } from 'wagmi'
import type { Address } from 'viem'
import { allPools, formatTao, shortHex } from './contracts'
import { AddressLink, CopyButton } from './Links'
import { ApiError, post, type Challenge } from './MinerReport'
import { alpha } from './RelayersPanel'
import { WorkspaceHeader } from './ProtocolHeader'

type Miner = {
  hotkey: string; uid: number | null; coldkey: string | null; evm_addresses: string[]
  deposit_pools: Record<string, string>; deposits: number; withdrawals: number; deposit_wei: string; withdrawal_wei: string
  gas_reward_wei: string | null; fee_reward_wei: string | null; relay_reward_wei: string | null; score_wei: string | null
  payout_wei: string | null; weight: number | null; incentive: number | null
  alpha_rao: string | null; alpha_value_wei: string | null
}
type Epoch = {
  epoch_block: number; epoch_number: number; in_progress: boolean; partial: boolean; start_block: number
  end_time: string | null; protocol_fees_wei: string | null
  alpha_price_wei: string | null; alpha_price_block: number | null; alpha_price_blocks: number
  miner_share: number | null; miner_alpha_rao: string | null; deposit_wei: string; withdrawal_wei: string
  miners: Miner[]
}
type Report = { netuid: number; epoch_blocks: number; indexed_through: number; owner_hotkey: string | null; epochs: Epoch[] }

type Amount = 'deposit_wei' | 'withdrawal_wei' | 'score_wei' | 'payout_wei' | 'alpha_rao' | 'alpha_value_wei'
  | 'gas_reward_wei' | 'fee_reward_wei' | 'relay_reward_wei'

/** Adds the recorded values. Null when none were recorded, which is not zero. */
function sum(values: (string | null)[]) {
  const known = values.filter((value): value is string => value !== null)
  return known.length ? known.reduce((total, value) => total + BigInt(value), 0n) : null
}
const tao = (value: bigint | string | null) => value === null ? '—' : formatTao(BigInt(value))
const alphaText = (value: bigint | string | null) => value === null ? '—' : alpha(String(value))
const percent = (value: number | null) => value === null ? '—' : (value * 100).toFixed(2) + '%'
const short = (hotkey: string) => hotkey.slice(0, 6) + '…' + hotkey.slice(-4)

/** One epoch of one miner, or of all miners without the owner, whose weight is what miners do not get. */
function pick(epoch: Epoch, hotkey: string, owner: string | null) {
  const rows = epoch.miners.filter((m) => hotkey ? m.hotkey === hotkey : m.hotkey !== owner)
  const amount = (key: Amount) => sum(rows.map((m) => m[key]))
  const share = (key: 'weight' | 'incentive') => {
    const known = rows.flatMap((m) => m[key] ?? [])
    return known.length ? known.reduce((a, b) => a + b, 0) : null
  }
  // A miner that is absent from an epoch had no deposits, but its unrecorded values stay unknown.
  return {
    deposit: hotkey ? amount('deposit_wei') ?? 0n : BigInt(epoch.deposit_wei),
    withdrawal: hotkey ? amount('withdrawal_wei') ?? 0n : BigInt(epoch.withdrawal_wei),
    score: amount('score_wei'), payout: amount('payout_wei'), alpha: amount('alpha_rao'),
    weight: share('weight'), incentive: share('incentive'),
  }
}
type Row = ReturnType<typeof pick> & { epoch: Epoch }

function Chart({ title, rows, value, text }: {
  title: string; rows: Row[]; value: (row: Row) => number | null; text: (row: Row) => string
}) {
  const [hover, setHover] = useState<number>()
  const peak = rows.reduce((best, row) => (value(row) ?? -1) > (value(best) ?? -1) ? row : best, rows[0])
  const top = value(peak) || 1
  const selected = hover === undefined ? undefined : rows[hover]
  return <figure onMouseLeave={() => setHover(undefined)}>
    <figcaption>{title}<small>{value(peak) === null ? 'Not recorded yet' : 'Peak ' + text(peak)}</small></figcaption>
    <div className="chart-key single">{selected
      ? <span>Epoch {selected.epoch.epoch_number}: {value(selected) === null ? 'not recorded' : text(selected)}</span>
      : <span>Hover for an epoch</span>}</div>
    <div className={'chart-grid' + (rows.length > 150 ? ' dense' : '')}>
      {rows.map((row, i) => <button key={row.epoch.epoch_block} type="button" tabIndex={-1}
        className={hover === i ? 'highlight' : ''} aria-label={`Epoch ${row.epoch.epoch_number}: ${text(row)}`}
        onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
        <i style={{ height: (value(row) ?? 0) / top * 100 + '%' }} />
      </button>)}
    </div>
    <div className="chart-range"><span>Epoch {rows[0].epoch.epoch_number}</span>
      <span>Epoch {rows[rows.length - 1].epoch.epoch_number}</span></div>
  </figure>
}

const poolName = (address: string) => {
  const pool = allPools.find((p) => p.address.toLowerCase() === address)
  return pool ? pool.amount + ' TAO pool' : shortHex(address)
}

function Key({ value }: { value: string | null }) {
  return value ? <span className="analytics-key"><code title={value}>{short(value)}</code><CopyButton value={value} label="Copy address" /></span> : <>—</>
}

/** One row per miner and epoch. */
function EpochMiners({ report, hotkey }: { report: Report; hotkey: string }) {
  const [shown, setShown] = useState(50)
  // All miners includes the owner here: each row names whose it is.
  const rows = report.epochs.flatMap((epoch) => epoch.miners.filter((m) => !hotkey || m.hotkey === hotkey)
    .map((miner) => ({ epoch, miner })))
  return <section className="panel analytics-panel" aria-labelledby="analytics-epochs">
    <div className="panel-heading activity-heading"><div><h2 id="analytics-epochs">By epoch and miner</h2>
      <p>Newest first. Volume and alpha price in TAO. Alpha earned is miner incentive only, without validator dividends, in α.</p></div></div>
    <div className="table-scroll"><table className="pool-stats analytics-table">
      <thead><tr><th>Epoch ID</th><th>Start block</th><th>End block</th><th>UID</th><th>Hotkey</th><th>Coldkey</th>
        <th>EVM address</th><th>Deposit volume</th><th>Incentive</th><th>Alpha price</th><th>Price block</th>
        <th>Miner share</th><th>Alpha earned</th></tr></thead>
      <tbody>{rows.slice(0, shown).map(({ epoch, miner }) => <tr key={epoch.epoch_block + miner.hotkey}>
        <th scope="row">{epoch.epoch_number}{epoch.in_progress && <small> in progress</small>}
          {epoch.partial && <small> partial</small>}</th>
        <td>{epoch.start_block}</td><td>{epoch.epoch_block}</td><td>{miner.uid ?? '—'}</td>
        <td><Key value={miner.hotkey} /></td><td><Key value={miner.coldkey} /></td>
        <td>{miner.evm_addresses.length ? miner.evm_addresses.map((a) => <div key={a}><AddressLink address={a as Address} /></div>) : '—'}</td>
        <td><strong>{tao(miner.deposit_wei)}</strong>{Object.entries(miner.deposit_pools)
          .map(([pool, amount]) => <small className="analytics-pool" key={pool}>{poolName(pool)}: {tao(amount)}</small>)}</td>
        <td>{percent(miner.incentive)}</td><td>{tao(epoch.alpha_price_wei)}</td><td>{epoch.alpha_price_block ?? '—'}
          {epoch.alpha_price_blocks > 0 && <small className="analytics-pool">average of {epoch.alpha_price_blocks} blocks</small>}</td>
        <td>{percent(epoch.miner_share)}</td><td>{alphaText(miner.alpha_rao)}</td>
      </tr>)}</tbody>
    </table></div>
    {rows.length > shown && <div className="feed-nav"><button type="button" className="text-button"
      onClick={() => setShown(shown + 100)}>Show more</button></div>}
  </section>
}

function download(report: Report) {
  const pools = [...new Set(report.epochs.flatMap((e) => e.miners.flatMap((m) => Object.keys(m.deposit_pools))))]
  const columns = ['uid', 'hotkey', 'deposits', 'withdrawals', 'deposit_wei', 'withdrawal_wei', 'gas_reward_wei',
    'fee_reward_wei', 'relay_reward_wei', 'score_wei', 'payout_wei', 'weight', 'incentive', 'alpha_rao',
    'alpha_value_wei'] as const
  const lines = report.epochs.flatMap((epoch) => epoch.miners.map((miner) => [
    epoch.epoch_number, epoch.start_block, epoch.epoch_block, epoch.end_time ?? '', epoch.in_progress,
    epoch.alpha_price_wei ?? '', epoch.alpha_price_block ?? '', epoch.alpha_price_blocks, epoch.miner_share ?? '',
    epoch.miner_alpha_rao ?? '', miner.coldkey ?? '', miner.evm_addresses.join(' '),
    ...pools.map((pool) => miner.deposit_pools[pool] ?? '0'), ...columns.map((c) => miner[c] ?? ''),
  ].join(',')))
  const url = URL.createObjectURL(new Blob(
    [['epoch', 'start_block', 'end_block', 'end_time', 'in_progress', 'alpha_price_wei', 'alpha_price_block', 'alpha_price_blocks', 'miner_share',
      'miner_alpha_rao', 'coldkey',
      'evm_addresses', ...pools.map((pool) => 'deposit_wei ' + poolName(pool)), ...columns].join(',') + '\n' + lines.join('\n') + '\n'],
    { type: 'text/csv' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: `sn${report.netuid}-miner-analytics.csv` })
  link.click()
  URL.revokeObjectURL(url)
}

function Dashboard({ report, count, setCount }: { report: Report; count: number; setCount: (n: number) => void }) {
  const [hotkey, setHotkey] = useState('')
  const owner = report.owner_hotkey
  const all = report.epochs.flatMap((epoch) => epoch.miners)
  const hotkeys = [...new Set(all.map((m) => m.hotkey))]
  const uid = (key: string) => all.find((m) => m.hotkey === key)?.uid ?? null
  const rows: Row[] = [...report.epochs].reverse().map((epoch) => ({ epoch, ...pick(epoch, hotkey, owner) }))
  if (!rows.length) return <p className="activity-empty">No epochs are indexed yet.</p>

  const total = (get: (row: Row) => bigint | null) => {
    const known = rows.map(get).filter((v): v is bigint => v !== null)
    return known.length ? known.reduce((a, b) => a + b, 0n) : null
  }
  const finished = rows.filter((row) => !row.epoch.in_progress)
  const scored = finished.filter((row) => row.epoch.miners.some((m) => m.score_wei !== null)).length
  const recorded = finished.filter((row) => row.epoch.miners.some((m) => m.alpha_rao !== null)).length
  const fees = sum(rows.map((row) => row.epoch.protocol_fees_wei))

  const miners = hotkeys.map((key) => {
    const own = report.epochs.flatMap((e) => e.miners.filter((m) => m.hotkey === key))
    const latest = (field: 'weight' | 'incentive') => own.find((m) => m[field] !== null)?.[field] ?? null
    const amount = (field: Amount) => sum(own.map((m) => m[field]))
    return {
      key, deposit: amount('deposit_wei') ?? 0n, withdrawal: amount('withdrawal_wei') ?? 0n,
      deposits: own.reduce((n, m) => n + m.deposits, 0), score: amount('score_wei'), payout: amount('payout_wei'),
      alpha: amount('alpha_rao'), weight: latest('weight'), incentive: latest('incentive'),
    }
  }).sort((a, b) => a.deposit === b.deposit ? a.key.localeCompare(b.key) : a.deposit > b.deposit ? -1 : 1)

  return <>
    <div className="analytics-controls">
      <label>Miner <select value={hotkey} onChange={(e) => setHotkey(e.target.value)}>
        <option value="">All miners</option>
        {hotkeys.map((key) => <option key={key} value={key}>
          {uid(key) === null ? 'No UID' : 'UID ' + uid(key)} · {short(key)}{key === owner ? ' (owner)' : ''}</option>)}
      </select></label>
      <div className="periods" role="group" aria-label="Number of epochs">
        {[24, 100, 500].map((n) => <button key={n} type="button" aria-pressed={count === n}
          onClick={() => setCount(n)}>{n} epochs</button>)}
      </div>
      <button type="button" className="secondary-button" onClick={() => download(report)}><Download size={15} /> CSV</button>
    </div>

    <section className="panel analytics-panel">
      <div className="volume-metrics">
        {[
          ['Deposit volume', tao(total((r) => r.deposit)) + ' TAO'],
          ['Withdrawal volume', tao(total((r) => r.withdrawal)) + ' TAO'],
          ['Protocol fees, all users', tao(fees) + ' TAO'],
          ['Score', tao(total((r) => r.score)) + ' TAO'],
          ['Paid by weights', tao(total((r) => r.payout)) + ' TAO'],
          ['Alpha earned', alphaText(total((r) => r.alpha)) + ' α'],
        ].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
      </div>
      <p className="index-note">{rows.length} epochs of {report.epoch_blocks} blocks, the one in progress included.
        Of {finished.length} finished epochs, {scored} have scores and weights and {recorded} have alpha and incentive.
        {hotkey ? '' : ' Miner totals leave out the owner’s own hotkey. Volume counts every user.'}</p>
      <div className="charts">
        <Chart title="Deposit volume · TAO" rows={rows} value={(r) => Number(r.deposit)} text={(r) => tao(r.deposit) + ' TAO'} />
        <Chart title="Withdrawal volume · TAO" rows={rows} value={(r) => Number(r.withdrawal)} text={(r) => tao(r.withdrawal) + ' TAO'} />
        <Chart title="Incentive weight" rows={rows} value={(r) => r.weight} text={(r) => percent(r.weight)} />
        <Chart title="Alpha earned" rows={rows} value={(r) => r.alpha === null ? null : Number(r.alpha)} text={(r) => alphaText(r.alpha) + ' α'} />
      </div>
    </section>

    <section className="panel analytics-panel" aria-labelledby="analytics-miners">
      <div className="panel-heading activity-heading"><div><h2 id="analytics-miners">Miners</h2>
        <p>Totals over the shown epochs. Weight and incentive are the latest recorded. Select a miner to filter the page.</p></div></div>
      <div className="table-scroll"><table className="pool-stats analytics-table">
        <thead><tr><th>Miner</th><th>Deposits</th><th>Deposit volume</th><th>Withdrawal volume</th><th>Score</th>
          <th>Paid</th><th>Weight</th><th>Incentive</th><th>Alpha</th></tr></thead>
        <tbody>{miners.map((m) => <tr key={m.key} className={m.key === hotkey ? 'selected' : ''}>
          <th scope="row"><button type="button" className="text-button" title={m.key}
            onClick={() => setHotkey(m.key === hotkey ? '' : m.key)}>
            {uid(m.key) === null ? '' : uid(m.key) + ' · '}{short(m.key)}</button>{m.key === owner && <small> owner</small>}</th>
          <td>{m.deposits}</td><td>{tao(m.deposit)}</td><td>{tao(m.withdrawal)}</td><td>{tao(m.score)}</td>
          <td>{tao(m.payout)}</td><td>{percent(m.weight)}</td><td>{percent(m.incentive)}</td><td>{alphaText(m.alpha)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>

    <EpochMiners report={report} hotkey={hotkey} />

    <p className="index-note">A dash means the value was never recorded. Score and weight exist for epochs whose weights
      were requested. Weight is what our formula assigns. Incentive and alpha are what the chain reported after the epoch
      closed, which reflects weights committed earlier, so the two do not line up epoch for epoch. Alpha price is the
      average over the epoch’s blocks, and Price block is the last of them. Epochs scored before averaging show the price
      at one block. A coldkey of an epoch without recorded chain results is today’s.</p>
  </>
}

const sessionKey = (address: string) => 'confluxia.admin.analytics.' + address.toLowerCase()

export function AnalyticsPage({ owner }: { owner: Address }) {
  const sign = useSignMessage()
  const [token, setToken] = useState(() => sessionStorage.getItem(sessionKey(owner)))
  const [count, setCount] = useState(100)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const query = useQuery({
    queryKey: ['admin-analytics', owner, token, count], enabled: Boolean(token), refetchInterval: 60_000, retry: false,
    queryFn: () => post<Report>('admin/analytics/report?epochs=' + count, {}, { Authorization: 'Bearer ' + token }),
  })
  const rejected = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403)
  useEffect(() => {
    if (!rejected) return
    sessionStorage.removeItem(sessionKey(owner))
    setToken(null)
    setError('The session ended. Verify the wallet again.')
  }, [rejected, owner])

  async function verify() {
    setBusy(true)
    setError('')
    try {
      const challenge = await post<Challenge>('admin/analytics/challenge', { evm_address: owner })
      const signature = await sign.signMessageAsync({ account: owner, message: challenge.message })
      const { session } = await post<{ session: string }>('admin/analytics/session', {
        challenge_id: challenge.challenge_id, evm_signature: signature,
      })
      sessionStorage.setItem(sessionKey(owner), session)
      setToken(session)
    } catch (e) {
      setError(sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.')
    } finally { setBusy(false) }
  }

  return <>
    <WorkspaceHeader title="Miner analytics" description="Volume, weights and earnings per epoch. Admins only." />
    <p className="page-action"><a className="secondary-button" href="/admin"><ArrowLeft size={16} /> Back to admin</a></p>
    {!token ? <section className="panel admin-card admin-form">
      <p><ChartNoAxesColumn size={18} aria-hidden="true" /> Sign a message with your admin wallet to open the analytics.
        It costs no gas. The session lasts 12 hours.</p>
      {error && <p className="feedback error" role="alert">{error}</p>}
      <button type="button" className="primary-button" disabled={busy} onClick={() => void verify()}>
        {busy ? 'Waiting for signature…' : 'Verify wallet'}</button>
    </section> : <>
      {query.isError && !rejected && <p className="index-note" role="status">Could not load the analytics. Retrying automatically.</p>}
      {query.data ? <Dashboard report={query.data} count={count} setCount={setCount} />
        : !query.isError && <p className="activity-empty">Loading analytics…</p>}
    </>}
  </>
}
