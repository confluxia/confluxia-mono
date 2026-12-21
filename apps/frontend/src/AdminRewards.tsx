import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Percent } from 'lucide-react'
import { useSignMessage } from 'wagmi'
import type { Address } from 'viem'
import { apiGet } from './api'
import { post } from './AdminRelaying'

type Config = { fee_reward_percent: number; min_percent: number; max_percent: number }

/** The owner sets how much of its gas a miner gets back. The admin wallet signs a message that names the value. */
export function AdminRewards({ owner }: { owner: Address }) {
  const client = useQueryClient()
  const sign = useSignMessage()
  const config = useQuery({ queryKey: ['rewards-config'], refetchInterval: 30_000,
    queryFn: ({ signal }) => apiGet<Config>('rewards', signal) })
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const min = config.data?.min_percent ?? 100, max = config.data?.max_percent ?? 200
  const percent = Number(value)
  const valid = Number.isInteger(percent) && percent >= min && percent <= max

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid) { setError(`Enter a whole number from ${min} to ${max}.`); return }
    setBusy(true)
    setError('')
    setDone('')
    try {
      const challenge = await post<{ challenge_id: string; message: string }>('admin/rewards/challenge', { evm_address: owner, percent })
      const signature = await sign.signMessageAsync({ account: owner, message: challenge.message })
      const result = await post<{ fee_reward_percent: number }>('admin/rewards/percent', {
        challenge_id: challenge.challenge_id, percent, evm_signature: signature,
      })
      setDone(`Miners now get ${result.fee_reward_percent}% of the fees they pay, from the next epoch's weights.`)
      setValue('')
      await client.invalidateQueries({ queryKey: ['rewards-config'] })
    } catch (e) {
      setError(sign.error ? 'The signature request was declined.' : e instanceof Error ? e.message : 'Request failed.')
    } finally { setBusy(false) }
  }

  return <section className="panel admin-card" aria-labelledby="admin-rewards-title">
    <div className="panel-heading">
      <span className="section-icon"><Percent size={19} aria-hidden="true" /></span>
      <div><h2 id="admin-rewards-title">Fee rate</h2>
        <p>Miners are owed their gas in full, plus the protocol fee of their withdrawals times this rate, in every epoch. Bigger pools pay bigger fees.</p></div>
    </div>
    <div className="admin-value"><span>Current</span>
      <strong>{config.data ? `${config.data.fee_reward_percent}%` : config.isError ? 'Unavailable' : 'Loading…'}</strong></div>
    <form className="admin-form" onSubmit={event => void submit(event)}>
      <label htmlFor="reward-percent">New rate ({min} to {max})</label>
      <input id="reward-percent" type="number" inputMode="numeric" min={min} max={max} step={1} required
        value={value} placeholder={config.data?.fee_reward_percent.toString()} disabled={busy || !config.data}
        onChange={event => { setValue(event.target.value); setError('') }} />
      <small>150% means a miner gets 1.5 times the fee it pays. You sign a message with your admin wallet. It costs no gas.</small>
      {error && <p className="feedback error" role="alert">{error}</p>}
      {done && <p className="feedback" role="status">{done}</p>}
      <button type="submit" className="primary-button"
        disabled={busy || !config.data || !valid || percent === config.data.fee_reward_percent}>
        {busy ? 'Waiting for signature…' : 'Update rate'}</button>
    </form>
  </section>
}
