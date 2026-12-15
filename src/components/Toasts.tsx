import { useCallback, useState } from 'react'
import { Check, ExternalLink, Info, TriangleAlert, X } from 'lucide-react'

export type ToastKind = 'success' | 'error' | 'info'

export interface ToastOptions {
  href?: string
  linkText?: string
}

export interface ToastItem {
  id: number
  text: string
  kind: ToastKind
  href?: string
  linkText?: string
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const notify = useCallback((text: string, kind: ToastKind = 'success', options?: ToastOptions) => {
    const id = Date.now() + Math.random()
    setToasts((current) => [
      ...current.slice(-3),
      { id, text, kind, href: options?.href, linkText: options?.linkText },
    ])
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
    }, options?.href ? 10000 : 4800)
  }, [])

  return { toasts, notify, dismiss }
}

export function ToastStack({ toasts, dismiss }: { toasts: ToastItem[]; dismiss: (id: number) => void }) {
  if (!toasts.length) return null
  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.kind}`}>
          <span className="toast-icon">
            {toast.kind === 'success' ? <Check size={14} /> : toast.kind === 'error' ? <TriangleAlert size={14} /> : <Info size={14} />}
          </span>
          <span className="toast-text">{toast.text}</span>
          {toast.href && (
            <a
              className="toast-link"
              href={toast.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => dismiss(toast.id)}
            >
              {toast.linkText ?? 'Open'} <ExternalLink size={11} />
            </a>
          )}
          <button className="toast-close" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <span className="spinner" style={{ width: size, height: size }} aria-label="Loading" />
  )
}

