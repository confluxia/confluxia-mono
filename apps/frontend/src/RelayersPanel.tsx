import { useQuery } from '@tanstack/react-query'
import { RadioTower } from 'lucide-react'
import { formatUnits } from 'viem'
import { apiGet } from './api'
import { formatTao, pools, shortHex } from './contracts'
import { AddressLink } from './Links'

export type Position = {
  operator: string; alpha_rao: string; capacity_wei: string; unlock_at: number | null; frozen: boolean
  /** Missing until the backend is updated. */
  claimable_tao_wei?: string
}
type Relayer = Position & { relays_24h: number; fees_wei_24h: string; online: boolean }
type Relayers = { netuid: number; items: Relayer[] }
type Subnet = { alpha_price_wei: string | null; moving_alpha_price_wei: string | null }
type Totals = { jobs: number; volume: string; relay: string }

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 })
export const alpha = (rao: string) => number.format(Number(formatUnits(BigInt(rao), 9)))
/** Rounds down, so a small capacity never looks large enough for a pool. */
export const capacity = (wei: string) => formatTao(BigInt(wei) / 10n ** 14n * 10n ** 14n)
const sum = (values: string[]) => values.reduce((total, value) => total + BigInt(value), 0n).toString()

export function positionStatus(position: Position, online?: boolean) {
  if (position.frozen) return { label: 'Frozen', tone: 'reverted' }
  if (position.unlock_at) {
    return position.unlock_at * 1000 <= Date.now() ? { label: 'Exit ready', tone: '' }
      : { label: 'Exits ' + new Date(position.unlock_at * 1000).toLocaleDateString(), tone: '' }
  }
  if (BigInt(position.capacity_wei) < pools[0].value) return { label: 'No capacity', tone: '' }
  if (online === undefined) return { label: 'Active', tone: 'confirmed' }
  return online ? { label: 'Online', tone: 'confirmed' } : { label: 'Offline', tone: '' }
}

export function useRelayers() {
  return useQuery({
    queryKey: ['relayers'], queryFn: ({ signal }) => apiGet<Relayers>('relayers', signal), refetchInterval: 30_000,
  })
}

export function RelayersPanel() {
  const relayers = useRelayers()
  const subnet = useQuery({
    queryKey: ['subnet'], queryFn: ({ signal }) => apiGet<Subnet>('subnet', signal), refetchInterval: 60_000,
  })
  const relays = useQuery({
    queryKey: ['relay-totals'], refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const { enabled, configured, open } = await apiGet<{ enabled: boolean; configured?: boolean; open?: boolean }>('relay', signal)
      return { enabled, switchedOff: configured === true && open === false,
        totals: configured ? await apiGet<Totals>('relay/totals', signal) : null }
    },
  })
  const items = relayers.data?.items
  const totals = relays.data?.totals
  const unpriced = subnet.data && !(Number(subnet.data.alpha_price_wei) && Number(subnet.data.moving_alpha_price_wei))
  const metrics = [
    ['Relayers online', items && `${items.filter(({ online }) => online).length} of ${items.length}`],
    ['Alpha staked', items && alpha(sum(items.map(({ alpha_rao }) => alpha_rao)))],
    ['Relay capacity', items && capacity(sum(items.map(({ capacity_wei }) => capacity_wei))) + ' TAO'],
    ['Relays in 24h', relays.data && String(totals?.jobs ?? 0)],
    ['Relayed volume in 24h', relays.data && formatTao(BigInt(totals?.volume ?? '0')) + ' TAO'],
    ['Miner fees in 24h', relays.data && formatTao(BigInt(totals?.relay ?? '0')) + ' TAO'],
  ]
  return <section className="panel leaderboard" aria-labelledby="relayers-title">
    <div className="panel-heading activity-heading">
      <span className="section-icon"><RadioTower size={19} /></span>
      <div><h2 id="relayers-title">Relayers</h2>
        <p>Miners stake {relayers.data ? `SN${relayers.data.netuid} ` : ''}alpha as collateral and earn 0.05% of each withdrawal they relay. In public mode they are picked by stake.</p></div>
    </div>
    <div className="volume-metrics">{metrics.map(([label, value]) =>
      <div key={label}><span>{label}</span><strong>{value ?? '—'}</strong></div>)}</div>
    {relays.data?.switchedOff && <p className="index-note" role="status">Relaying is switched off by the admin. No new relays are assigned.</p>}
    {relays.data?.enabled === false && !relays.data.switchedOff && <p className="index-note" role="status">Relaying is not enabled yet. Miners can already stake.</p>}
    {unpriced && <p className="index-note" role="status">Relay capacity is zero until the subnet's alpha has both a spot and a moving price.</p>}
    {relayers.isError && <p className="index-note" role="status">Could not load relayers. <button className="text-button" onClick={() => relayers.refetch()}>Retry</button></p>}
    {relayers.isPending && <p className="activity-empty">Loading relayers…</p>}
    {items?.length === 0 && <p className="activity-empty">No miner has staked as a relayer yet.</p>}
    {items && items.length > 0 && <div className="table-scroll"><table className="pool-stats">
      <thead><tr><th>Operator</th><th>Status</th><th>Alpha staked</th><th>Capacity (TAO)</th><th>Relays 24h</th><th>Fees 24h (TAO)</th></tr></thead>
      <tbody>{items.map((relayer) => {
        const status = positionStatus(relayer, relayer.online)
        return <tr key={relayer.operator}>
          <th scope="row"><AddressLink address={relayer.operator} /></th>
          <td><span className={`tx-status ${status.tone}`}>{status.label}</span></td>
          <td>{alpha(relayer.alpha_rao)}</td><td>{capacity(relayer.capacity_wei)}</td>
          <td>{relayer.relays_24h}</td><td>{formatTao(BigInt(relayer.fees_wei_24h))}</td>
        </tr>
      })}</tbody>
    </table></div>}
  </section>
}
