import { useEffect, useRef } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { Spinner } from './Toasts'

interface ConfirmDialogProps {
  title: string
  description: string
  confirmLabel: string
  busyLabel?: string
  busy?: boolean
  error?: string
  tone?: 'default' | 'danger'
  icon?: React.ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/**
 * In-app replacement for window.confirm so prompts match the LiveGrid UI.
 */
export default function ConfirmDialog({
  title,
  description,
  confirmLabel,
  busyLabel = 'Working…',
  busy = false,
  error = '',
  tone = 'default',
  icon,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  useEffect(() => {
    cancelRef.current?.focus()
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) onCancelRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onCancel()}
    >
      <div
        className="modal confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-description"
      >
        <div className="modal-head">
          <div className="confirm-head">
            <span className={`confirm-icon ${tone}`}>{icon ?? <AlertTriangle size={17} />}</span>
            <div>
              <p className="kicker">Confirm</p>
              <h2 id="confirm-title">{title}</h2>
            </div>
          </div>
          <button className="icon-btn" onClick={onCancel} disabled={busy} aria-label="Close">
            <X size={17} />
          </button>
        </div>

        <div className="modal-body">
          <p className="confirm-text" id="confirm-description">
            {description}
          </p>
          {error && <div className="form-error">{error}</div>}
          <div className="modal-foot">
            <button ref={cancelRef} className="btn btn-ghost" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button className="btn btn-lime" onClick={onConfirm} disabled={busy}>
              {busy ? (
                <>
                  <Spinner size={12} /> {busyLabel}
                </>
              ) : (
                <>
                  {icon ?? <AlertTriangle size={13} />} {confirmLabel}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

