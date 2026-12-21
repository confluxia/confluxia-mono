import { useId, useState } from 'react'
import * as Select from '@radix-ui/react-select'
import { useQuery } from '@tanstack/react-query'
import { isAddress, isHash } from 'viem'
import {
  ArrowDownToLine, ArrowUpFromLine, ChartNoAxesColumn, Check, ChevronDown, ChevronUp, CodeXml,
  LayoutGrid, ListFilter, Radio, RotateCcw, SearchX, type LucideIcon,
} from 'lucide-react'
import { apiGet } from './api'
import { allPools, formatTao, pools, shortHex } from './contracts'
import { ActivityTable, type ActivityPage } from './ActivityTable'

type Volume = { deposit_wei: string; withdrawal_wei: string; total_wei: string }
type Block = { block_number: number; block_time: string }
type Bucket = Pick<Volume, 'deposit_wei' | 'withdrawal_wei'> & {
  start: string; end: string; transactions: number
}
type Report = {
  series: Bucket[]
  indexed_from: Block | null
  indexed_through: Block | null
  windows: Record<string, Volume>
  pools: Record<string, Record<string, Volume>>
}
const zero = { deposit_wei: '0', withdrawal_wei: '0', total_wei: '0' }
const windows = ['1h', '24h', '7d', '30d', 'all']
const tao = (value: string) => formatTao(BigInt(value))
const time = (value: string) => new Date(value).toLocaleString(undefined, {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})

function Charts({ series }: { series: Bucket[] }) {
  const [hover, setHover] = useState<number>()
  if (!series?.length) return null
  const peak = Math.max(...series.flatMap(b => [Number(b.deposit_wei), Number(b.withdrawal_wei)])) || 1
  const maxCount = Math.max(1, ...series.map(b => b.transactions))
  const selected = hover === undefined ? undefined : series[hover]
  return <div className="charts">
    {['Volume · TAO', 'Pool transactions'].map((title, chart) => (
      <figure key={title} onMouseLeave={() => setHover(undefined)}>
        <figcaption>{title}<small>{chart ? "Peak " + Math.max(...series.map(b => b.transactions)) : "Peak " + tao(series.flatMap(b => [b.deposit_wei, b.withdrawal_wei]).reduce((a, b) => BigInt(a) > BigInt(b) ? a : b))}</small></figcaption>
        <div className="chart-key">{chart === 0 ? <>
          <span>Deposits {selected && tao(selected.deposit_wei)}</span>
          <span>Withdrawals {selected && tao(selected.withdrawal_wei)}</span>
        </> : <span>Transactions {selected?.transactions}</span>}</div>
        <div className="chart-grid">
          {series.map((b, i) => <button key={i} type="button" className={hover === i ? 'highlight' : ''}
            aria-label={time(b.start) + ', ' + tao(b.deposit_wei) + ' TAO deposited, ' + tao(b.withdrawal_wei) + ' TAO withdrawn, ' + b.transactions + ' transactions'}
            onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(undefined)}>
            {chart === 0 ? <>
              <i style={{ height: Number(b.deposit_wei) / peak * 100 + '%' }} />
              <i style={{ height: Number(b.withdrawal_wei) / peak * 100 + '%' }} />
            </> : <i style={{ height: b.transactions / maxCount * 100 + '%' }} />}
          </button>)}
        </div>
        <div className="chart-range"><span>{time((selected ?? series[0]).start)}</span>
          <span>{time((selected ?? series[series.length - 1]).end)}</span></div>
      </figure>
    ))}
  </div>
}

function VolumePanel() {
  const [period, setPeriod] = useState('24h')
  const query = useQuery({
    queryKey: ['protocol-volume', period], queryFn: ({ signal }) => apiGet<Report>('volume?period=' + period, signal),
    refetchInterval: 30_000,
  })
  const report = query.data
  const total = report?.windows[period]
  const ready = report?.indexed_from && report.indexed_through && total && report.pools
  return <section className="panel">
    <div className="panel-heading activity-heading insights-heading">
      <span className="section-icon"><ChartNoAxesColumn size={19} /></span>
      <div><h2>Pool volume</h2><p>Finalized deposits and withdrawals in TAO</p></div>
      <div className="periods" role="group" aria-label="Volume period">
        {windows.map(key => <button key={key} type="button" aria-pressed={period === key}
          onClick={() => setPeriod(key)}>{key === 'all' ? 'All' : key}</button>)}
      </div>
    </div>
    {query.isError && <p className="index-note" role="status">Volume refresh failed. Retrying automatically.</p>}
    {ready ? <>
      <div className="volume-metrics">
        <div><span>Total volume</span><strong>{tao(total.total_wei)} TAO</strong></div>
        <div><span>Deposited</span><strong>{tao(total.deposit_wei)} TAO</strong></div>
        <div><span>Withdrawn</span><strong>{tao(total.withdrawal_wei)} TAO</strong></div>
      </div>
      <Charts series={report.series} />
      <table className="pool-stats">
        <thead><tr><th>Pool</th><th>Deposits</th><th>Withdrawals</th><th>Total</th></tr></thead>
        <tbody>{pools.map(pool => {
          const row = report.pools[pool.address.toLowerCase()]?.[period] ?? zero
          const amount = BigInt(total.total_wei)
          const share = amount ? Number(BigInt(row.total_wei) * 10000n / amount) / 100 : 0
          return <tr key={pool.address}>
            <th scope="row">{pool.amount} TAO</th>
            <td>{tao(row.deposit_wei)}</td><td>{tao(row.withdrawal_wei)}</td>
            <td><strong>{tao(row.total_wei)}</strong><span className="volume-track"><span style={{ width: share + '%' }} /></span></td>
          </tr>
        })}</tbody>
      </table>
      <p className="index-note">Indexed since {time(report.indexed_from!.block_time)} · Through block #{report.indexed_through!.block_number.toLocaleString()} · {time(report.indexed_through!.block_time)}</p>
    </> : !query.isError && <p className="activity-empty">{query.isPending ? 'Loading volume…' : 'Waiting for indexed blocks'}</p>}
  </section>
}

const emptyFilters = { tx_hash: '', method: '', pool: '', block_number: '', caller: '', recipient: '' }
type Filters = typeof emptyFilters
type FilterOption = { value: string; label: string; icon?: LucideIcon; retired?: boolean }

const methodOptions: FilterOption[] = [
  { value: 'all', label: 'All methods', icon: LayoutGrid },
  { value: 'deposit', label: 'Deposit', icon: ArrowDownToLine },
  { value: 'withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
  { value: 'other', label: 'Other method', icon: CodeXml },
]
const poolOptions: FilterOption[] = [
  { value: 'all', label: 'All pools' },
  ...allPools.map(pool => ({
    value: pool.address, label: `${pool.amount} TAO`, retired: 'retired' in pool && pool.retired,
  })),
]

function FilterSelect({ label, name, value, options, onChange }: {
  label: string; name: string; value: string; options: FilterOption[]; onChange: (value: string) => void
}) {
  const id = useId()
  return <div className="filter-select">
    <label htmlFor={id}>{label}</label>
    <Select.Root name={name} value={value || 'all'} onValueChange={next => onChange(next === 'all' ? '' : next)}>
      <Select.Trigger id={id} className="filter-trigger">
        <Select.Value />
        <Select.Icon asChild><ChevronDown size={16} /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="filter-menu" position="popper" sideOffset={6} collisionPadding={10} align="start">
          <Select.ScrollUpButton className="filter-scroll"><ChevronUp size={16} /></Select.ScrollUpButton>
          <Select.Viewport className="filter-options">
            {options.map(({ value, label, icon: Icon, retired }) => (
              <Select.Item className="filter-option" key={value} value={value} textValue={label}>
                {Icon && <Icon aria-hidden="true" size={16} />}
                <Select.ItemText>{label}{retired && <span className="filter-retired">Retired</span>}</Select.ItemText>
                <Select.ItemIndicator className="filter-check"><Check size={16} strokeWidth={2.5} /></Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
          <Select.ScrollDownButton className="filter-scroll"><ChevronDown size={16} /></Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </div>
}

function filterSummary(filters: Filters) {
  const pool = allPools.find(p => p.address === filters.pool)
  return [
    filters.tx_hash && `Transaction ${shortHex(filters.tx_hash)}`,
    filters.method === 'withdraw' ? 'Withdrawals' : filters.method === 'deposit' ? 'Deposits' : filters.method,
    pool && `${pool.amount} TAO pool`,
    filters.block_number && `Block #${filters.block_number}`,
    filters.caller && `Caller ${shortHex(filters.caller)}`,
    filters.recipient && `Recipient ${shortHex(filters.recipient)}`,
  ].filter(Boolean).join(' · ')
}

function ActivityFilters({ filters, apply }: { filters: Filters; apply: (filters: Filters) => void }) {
  const [draft, setDraft] = useState(emptyFilters)
  const [customMethod, setCustomMethod] = useState('')
  const [error, setError] = useState<{ field: string; message: string }>()
  const summary = filterSummary(filters)
  const custom = draft.method === 'other'
  const canReceive = !draft.method || draft.method === 'withdraw'

  function update(values: Partial<Filters>) {
    setError(undefined)
    setDraft({ ...draft, ...values })
  }

  function clear() {
    update(emptyFilters)
    setCustomMethod('')
    apply(emptyFilters)
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const invalid = (field: string, message: string) => {
      setError({ field, message })
      event.currentTarget.querySelector<HTMLElement>(`[name="${field}"]`)?.focus()
    }
    const method = custom ? customMethod.trim() : draft.method
    if (custom && !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,127}$/.test(method)) {
      return invalid('customMethod', 'Enter a contract method name without parentheses.')
    }
    if (draft.block_number && !/^\d+$/.test(draft.block_number)) {
      return invalid('block_number', 'Enter a whole block number of 0 or higher.')
    }
    if (draft.block_number && BigInt(draft.block_number) >= 2n ** 63n) {
      return invalid('block_number', 'Block number exceeds the maximum of 9,223,372,036,854,775,807.')
    }
    if (draft.tx_hash && !isHash(draft.tx_hash)) {
      return invalid('tx_hash', 'Enter a full transaction hash starting with 0x followed by 64 hexadecimal characters.')
    }
    for (const field of ['caller', 'recipient'] as const) {
      if (draft[field] && !isAddress(draft[field], { strict: false })) {
        return invalid(field, `Enter a valid ${field} address starting with 0x followed by 40 hexadecimal characters.`)
      }
    }
    apply({ ...draft, method })
  }

  return <>
    <div className="panel-heading activity-heading">
      <span className="section-icon"><Radio size={19} /></span>
      <div>
        <h2 id="network-activity-title">Network activity</h2>
        <p aria-live="polite">{summary || 'Finalized Confluxia transactions, newest first'}</p>
      </div>
      <button className="filter-reset" type="button" onClick={clear}
        disabled={!summary && !Object.values(draft).some(Boolean)}>
        <RotateCcw size={14} /> Reset
      </button>
    </div>
    <form className="activity-filters" aria-label="Filter network activity" onSubmit={submit} autoComplete="off">
      <label className="filter-wide">Transaction hash
        <input name="tx_hash" placeholder="0x…" value={draft.tx_hash} spellCheck={false} autoCapitalize="none"
          aria-invalid={error?.field === 'tx_hash'} onChange={e => update({ tx_hash: e.target.value.trim() })} />
      </label>
      <FilterSelect name="method" label="Method" options={methodOptions} value={draft.method}
        onChange={method => update({ method, recipient: '' })} />
      <FilterSelect name="pool" label="Pool" options={poolOptions} value={draft.pool}
        onChange={pool => update({ pool })} />
      <label>Block number
        <input name="block_number" inputMode="numeric" placeholder="Any block" value={draft.block_number}
          aria-invalid={error?.field === 'block_number'} onChange={e => update({ block_number: e.target.value.trim() })} />
      </label>
      <label>Caller
        <input name="caller" placeholder="0x…" value={draft.caller} spellCheck={false} autoCapitalize="none"
          aria-invalid={error?.field === 'caller'} onChange={e => update({ caller: e.target.value.trim() })} />
      </label>
      {custom ? <label>Method name
        <input name="customMethod" placeholder="e.g. requestExit" value={customMethod} spellCheck={false} autoCapitalize="none"
          aria-invalid={error?.field === 'customMethod'} onChange={e => { setError(undefined); setCustomMethod(e.target.value) }} />
      </label> : <label>Recipient
        <input name="recipient" placeholder={canReceive ? '0x…' : 'Withdrawals only'} disabled={!canReceive}
          value={draft.recipient} spellCheck={false} autoCapitalize="none" aria-invalid={error?.field === 'recipient'}
          onChange={e => update({ recipient: e.target.value.trim(), method: 'withdraw' })} />
      </label>}
      <button type="submit" className="primary-button"><ListFilter size={17} /> Apply filters</button>
      {error && <p className="feedback error" role="alert">{error.message}</p>}
    </form>
  </>
}

function ActivityPanel() {
  const [filters, setFilters] = useState(emptyFilters)
  const [pages, setPages] = useState<string[]>([])
  const cursor = pages.at(-1)
  const params = new URLSearchParams({ limit: '8' })
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value)
  }
  if (cursor) params.set('cursor', cursor)
  const query = useQuery({
    queryKey: ['protocol-activity', filters, cursor],
    queryFn: ({ signal }) => apiGet<ActivityPage>('activity?' + params, signal),
    refetchInterval: cursor ? false : 15_000,
  })
  const next = query.data?.next_cursor
  return <section className="panel activity-panel network-activity" aria-labelledby="network-activity-title">
    <ActivityFilters filters={filters} apply={values => { setFilters(values); setPages([]) }} />
    {query.isError && <p className="index-note" role="status">Activity unavailable. <button className="text-button" onClick={() => query.refetch()}>Retry</button></p>}
    {query.isPending && <div className="activity-empty" role="status">Loading activity…</div>}
    {query.data?.items.length === 0 && <div className="activity-empty" role="status">
      <SearchX size={18} /> {filterSummary(filters) ? 'No transactions match these filters.' : 'No transactions in the indexed blocks yet.'}
    </div>}
    {Boolean(query.data?.items.length) && <ActivityTable items={query.data!.items} shown={filters} label="network-activity-title" />}
    {(cursor || next) && <div className="feed-nav">
      {cursor && <button className="text-button" onClick={() => setPages(pages.slice(0, -1))}>Newer</button>}
      {next && <button className="text-button" onClick={() => setPages([...pages, next])}>Older</button>}
    </div>}
  </section>
}

export function PoolInsights() {
  return <><VolumePanel /><ActivityPanel /></>
}
