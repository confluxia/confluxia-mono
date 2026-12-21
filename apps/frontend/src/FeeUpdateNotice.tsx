import { ArrowUpFromLine, Clock3 } from 'lucide-react'
import type { PendingFeeUpdate } from './api'
import { formatFeeBps } from './contracts'

const deadlineFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
})

const localDeadlineFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', timeZoneName: 'short',
})

export function ScheduledFeeBanner({ rate, pending, busy, openWithdrawal }: {
  rate: number
  pending: PendingFeeUpdate
  busy: boolean
  openWithdrawal: () => void
}) {
  if (pending.expired) return null
  const deadline = new Date(Number(pending.executeAfter) * 1000)
  const isIncrease = pending.rate > rate

  return (
    <section className="scheduled-fee-banner" aria-labelledby="scheduled-fee-title">
      <span className="section-icon"><Clock3 size={19} aria-hidden="true" /></span>
      <div className="scheduled-fee-copy" role="status">
        <h2 id="scheduled-fee-title">Withdrawal fee update scheduled</h2>
        <p>
          The scheduled fee change is from <strong>{formatFeeBps(rate)}</strong> to <strong>{formatFeeBps(pending.rate)}</strong>.
          {' '}{pending.ready ? 'The update can be applied at any moment since' : 'The update can be applied from'}
          {' '}<time dateTime={deadline.toISOString()}>{localDeadlineFormat.format(deadline)}</time>.
        </p>
        <p>{isIncrease ? pending.ready ? 'A withdrawal confirmed before the update is applied uses the current rate.'
            : 'Have your withdrawal confirmed before then to use the current rate.'
            : 'Wait until the update is applied to withdraw at the lower rate.'}</p>
      </div>
      {isIncrease && <div className="scheduled-fee-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={openWithdrawal}>
          <ArrowUpFromLine size={16} aria-hidden="true" /> Withdraw
        </button>
      </div>}
    </section>
  )
}

export function FeeUpdateNotice({ pending, busy, execute, cancel }: {
  pending: PendingFeeUpdate
  busy: boolean
  execute: () => void
  cancel?: () => void
}) {
  const deadline = deadlineFormat.format(Number(pending.executeAfter) * 1000)
  return (
    <div className="fee-update-notice">
      <div>
        <strong>Scheduled rate {formatFeeBps(pending.rate)}</strong>
        <p>{pending.expired ? 'Expired. Cancel it before scheduling another update.' : pending.ready ? 'Ready to apply.' : `Can be applied from ${deadline} UTC.`}</p>
      </div>
      <div className="admin-buttons">
        <button type="button" className="secondary-button" disabled={busy || !pending.ready} onClick={execute}>Apply fee update</button>
        {cancel && <button type="button" className="secondary-button" disabled={busy} onClick={cancel}>Cancel update</button>}
      </div>
    </div>
  )
}
