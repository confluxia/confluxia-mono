import { useState } from 'react'
import { getAddress, isAddress, zeroAddress } from 'viem'
import { ArrowUpFromLine, LockKeyhole } from 'lucide-react'
import { formatTao, pools, shortHex } from './contracts'
import { parseNote } from './notes'
import { prepareWithdrawal } from './proofs'
import { useRelayInfo } from './relayInfo'
import { useRelayers } from './RelayersPanel'
import { TxLink } from './Links'

type Quote = { token: string; operator: string; fee: string }

async function relayRequest<T>(path: string, body: object): Promise<T> {
  const response = await fetch('/api/v1/relay/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(path === 'quote' ? 'The relayer cannot take this withdrawal. Choose another or try again later.' : 'The relay service did not accept the request.')
  return response.json()
}

/** The relayer's part of the Withdraw tab. The note and recipient fields belong to the form above it. */
export function RelayedWithdrawal({ noteInput, recipient, busy, onBusy, done }: {
  noteInput: string; recipient: string; busy: boolean; onBusy: (busy: boolean) => void; done: () => void
}) {
  const [operation, setOperation] = useState('')
  const [feedback, setFeedback] = useState<{ text: string; note: string; error?: boolean; tx?: string }>()
  const [chosen, setChosen] = useState('')  // '' lets the service pick.
  const info = useRelayInfo()
  const relayers = useRelayers()
  let note: ReturnType<typeof parseNote> | undefined
  try { note = parseNote(noteInput) } catch { note = undefined }
  // The backend charges this rate. A quote that differs is refused below.
  const fee = note ? note.pool.value * 5n / 10000n : 0n
  // In private mode there is only our relayer, so there is nothing to choose.
  const needed = note?.pool.value ?? pools[0].value
  const choices = info.data?.mode !== 'public' ? [] : (relayers.data?.items ?? []).filter((relayer) =>
    relayer.online && !relayer.frozen && !relayer.unlock_at && BigInt(relayer.capacity_wei) >= needed)
  // A choice that dropped out of the list, or a switch to private mode, goes back to automatic.
  const selected = choices.some(({ operator }) => operator === chosen) ? chosen : ''
  // Why a request cannot be made right now, shown next to the button.
  const blocked = !info.data ? '' : info.data.mode === 'private'
    ? !info.data.private_online ? 'The relayer is offline. Try again later, or withdraw with your wallet.' : ''
    : !info.data.open ? 'Relaying is switched off. Withdraw with your wallet instead.' : ''

  async function submit() {
    if (!note) return
    setFeedback(undefined)
    let sent = false
    onBusy(true)
    try {
      if (!isAddress(recipient.trim()) || getAddress(recipient.trim()) === zeroAddress) throw new Error('Enter a valid, nonzero EVM recipient address.')
      const to = getAddress(recipient.trim())
      setOperation('Reserving a relayer…')
      const quote = await relayRequest<Quote>('quote', { pool: note.pool.address, recipient: to, operator: selected || undefined })
      const operator = getAddress(quote.operator)
      if (operator === zeroAddress || operator === to || quote.fee !== fee.toString()
        || (selected && operator !== getAddress(selected))) throw new Error('Invalid relay quote.')
      const [proof, root, nullifier] = await prepareWithdrawal(note.pool, note.preimage, to, setOperation, operator, fee)
      await relayRequest('proof', { token: quote.token, proof, root, nullifier })
      sent = true
      setOperation('Waiting for the relayer…')
      for (let i = 0; i < 50; i++) {
        await new Promise((resolve) => setTimeout(resolve, 3000))
        const status = await relayRequest<{ state: string; tx: string | null }>('status', { token: quote.token })
        if (status.state === 'finalized' && status.tx) {
          setFeedback({ text: 'Withdrawn. Transaction', note: '', tx: status.tx })
          done()
          return
        }
        if (!['ready', 'accepted'].includes(status.state)) break
      }
      throw new Error('The relay is unconfirmed.')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed.'
      setFeedback({ error: true, note: noteInput, text: sent ? `${message} Keep your note and check the recipient before retrying. The proof may still execute.` : message })
    } finally {
      setOperation('')
      onBusy(false)
    }
  }

  return <>
    {info.data?.mode === 'public' && <div className="withdraw-fields">
      <label htmlFor="relay-operator">Relayer</label>
      <select id="relay-operator" value={selected} disabled={busy} onChange={(event) => { setChosen(event.target.value); setFeedback(undefined) }}>
        <option value="">Automatic (weighted by stake)</option>
        {choices.map((relayer) => <option key={relayer.operator} value={relayer.operator}>
          {shortHex(relayer.operator)} · {relayer.relays_24h} relays in 24h</option>)}
      </select>
    </div>}
    {note && <p className="index-note">Relayer fee 0.05% ({formatTao(fee)} TAO of {note.pool.amount} TAO). The protocol fee is taken too.</p>}
    <div className="note-banner"><LockKeyhole size={17} /><p>Your browser makes the proof, and only the proof and its public inputs go to the relay service.</p></div>
    {blocked && <p className="feedback error" role="status">{blocked}</p>}
    <button type="button" className="primary-button action-button" onClick={() => void submit()}
      disabled={busy || !note || !recipient.trim() || !info.data?.enabled || Boolean(blocked)}>
      <ArrowUpFromLine size={18} />{operation || 'Generate Proof & Relay'}</button>
    {/* A message about another note is stale. */}
    {feedback && feedback.note === noteInput && <p className={`feedback ${feedback.error ? 'error' : ''}`} role={feedback.error ? 'alert' : 'status'}>{feedback.text}{feedback.tx && <> <TxLink hash={feedback.tx} full /></>}</p>}
  </>
}
