import { useEffect, useState } from 'react'
import { AlignLeft, Image, Link2, Minus, Sparkles, Square, Type, X } from 'lucide-react'
import type { PlacePayload } from '../../shared/types'
import { Spinner } from './Toasts'

export type ElementKind = 'button' | 'heading' | 'paragraph' | 'link' | 'image' | 'divider'

interface AddElementModalProps {
  target: PlacePayload
  initialKind: ElementKind
  projectStatic: boolean
  hasAi: boolean
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (payload: { kind: ElementKind; label: string; href?: string }) => void
}

const KINDS: Array<{ kind: ElementKind; label: string; icon: React.ReactNode }> = [
  { kind: 'button', label: 'Button', icon: <Square size={14} /> },
  { kind: 'heading', label: 'Heading', icon: <Type size={14} /> },
  { kind: 'paragraph', label: 'Text', icon: <AlignLeft size={14} /> },
  { kind: 'link', label: 'Link', icon: <Link2 size={14} /> },
  { kind: 'image', label: 'Image', icon: <Image size={14} /> },
  { kind: 'divider', label: 'Divider', icon: <Minus size={14} /> },
]

const DEFAULTS: Record<ElementKind, string> = {
  button: 'Get started',
  heading: 'A new heading',
  paragraph: 'Write something clear and useful here.',
  link: 'Learn more',
  image: 'Product screenshot',
  divider: '',
}

export default function AddElementModal({
  target,
  initialKind,
  projectStatic,
  hasAi,
  busy,
  error,
  onClose,
  onSubmit,
}: AddElementModalProps) {
  const [kind, setKind] = useState<ElementKind>(initialKind)
  const [label, setLabel] = useState(DEFAULTS[initialKind])
  const [href, setHref] = useState('')
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    setKind(initialKind)
    setLabel(DEFAULTS[initialKind])
    setHref('')
    setLocalError('')
  }, [initialKind, target.target.selector])

  const needsLabel = kind !== 'divider'
  const needsHref = kind === 'button' || kind === 'link' || kind === 'image'
  const aiRequired = !projectStatic
  const blocked = aiRequired && !hasAi

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (needsLabel && !label.trim()) {
      setLocalError('Add a label first.')
      return
    }
    setLocalError('')
    onSubmit({ kind, label: label.trim(), href: href.trim() || undefined })
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal add-modal" role="dialog" aria-modal="true" aria-label="Add element">
        <div className="modal-head">
          <div>
            <p className="kicker">Canvas insert</p>
            <h2>Add an element</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </div>

        <form className="modal-body" onSubmit={submit}>
          <div className="placement-note">
            <span className="placement-pin" />
            <span>
              {target.position === 'inside' ? 'Inside' : target.position === 'before' ? 'Before' : 'After'}{' '}
              <code>&lt;{target.target.tag}&gt;</code>
              {target.target.classes.length > 0 && <span className="placement-class">.{target.target.classes[0]}</span>}
            </span>
          </div>

          <div className="kind-grid">
            {KINDS.map((item) => (
              <button
                key={item.kind}
                type="button"
                className={`kind-button ${kind === item.kind ? 'active' : ''}`}
                onClick={() => {
                  setKind(item.kind)
                  setLabel(DEFAULTS[item.kind])
                }}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>

          {needsLabel && (
            <label className="field">
              <span className="field-label">{kind === 'image' ? 'Alt text' : 'Label'}</span>
              <input
                className="input"
                autoFocus
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={DEFAULTS[kind]}
              />
            </label>
          )}

          {needsHref && (
            <label className="field">
              <span className="field-label">
                {kind === 'image' ? 'Image URL' : 'Link URL'}
                <em>{kind === 'image' ? 'optional placeholder' : 'optional, defaults to #'}</em>
              </span>
              <input
                className="input"
                value={href}
                onChange={(event) => setHref(event.target.value)}
                placeholder={kind === 'image' ? 'https://…' : '#'}
                spellCheck={false}
              />
            </label>
          )}

          <div className={`add-engine-note ${aiRequired ? 'ai' : ''}`}>
            {aiRequired ? <Sparkles size={14} /> : <span className="dot-mini" />}
            {aiRequired
              ? 'This framework project is edited by the AI agent, so the markup matches your components and styling.'
              : 'Static HTML project — the element is written directly into the source file.'}
          </div>

          {blocked && (
            <div className="form-error">
              No AI provider is configured. Open Settings → AI provider to add one, or import a static
              HTML project to use quick insert.
            </div>
          )}
          {(localError || error) && <div className="form-error">{localError || error}</div>}

          <div className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-lime" disabled={busy || blocked}>
              {busy ? <><Spinner /> Adding…</> : 'Add to page'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
