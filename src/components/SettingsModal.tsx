import { useEffect, useState } from 'react'
import { Globe, KeyRound, Sparkles, X } from 'lucide-react'
import type { SettingsPublic } from '../../shared/types'
import { api } from '../api'
import { Spinner, type ToastKind } from './Toasts'

interface SettingsModalProps {
  open: boolean
  settings: SettingsPublic | null
  onClose: () => void
  onSaved: (settings: SettingsPublic) => void
  notify: (text: string, kind?: ToastKind) => void
}

const PRESETS = [
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1' },
  { name: 'OpenCode', baseUrl: 'https://opencode.ai/inference/openai/v1', model: 'deepseek-v4.1-flash' },
]

export default function SettingsModal({ open, settings, onClose, onSaved, notify }: SettingsModalProps) {
  const [baseUrl, setBaseUrl] = useState(settings?.baseUrl ?? 'https://api.openai.com/v1')
  const [model, setModel] = useState(settings?.model ?? 'gpt-4o-mini')
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setBaseUrl(settings?.baseUrl ?? 'https://api.openai.com/v1')
    setModel(settings?.model ?? 'gpt-4o-mini')
    setApiKey('')
    setClearKey(false)
    setError('')
  }, [open, settings])

  if (!open) return null

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const saved = await api.saveSettings({
        baseUrl,
        model,
        apiKey: apiKey.trim() || undefined,
        clearKey,
      })
      onSaved(saved)
      notify('AI provider settings saved')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-label="AI provider settings">
        <div className="modal-head">
          <div>
            <p className="kicker">Connect intelligence</p>
            <h2>AI provider</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={17} />
          </button>
        </div>

        <form onSubmit={save} className="modal-body">
          <div className="settings-intro">
            <span className="settings-orb"><Sparkles size={20} /></span>
            <div>
              <strong>Bring your own model</strong>
              <p>
                LiveGrid talks directly to any OpenAI-compatible API. The key is stored only in
                <code> data/settings.json</code> on this machine and is never sent anywhere else.
              </p>
            </div>
          </div>

          <div className="preset-row">
            {PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                className="preset"
                onClick={() => {
                  setBaseUrl(preset.baseUrl)
                  setModel(preset.model)
                }}
              >
                {preset.name}
              </button>
            ))}
          </div>

          <label className="field">
            <span className="field-label">API base URL</span>
            <div className="input-icon">
              <Globe size={14} />
              <input
                className="input"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.openai.com/v1"
                spellCheck={false}
              />
            </div>
          </label>

          <label className="field">
            <span className="field-label">Model</span>
            <input
              className="input"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="gpt-4o-mini"
              spellCheck={false}
            />
          </label>

          <label className="field">
            <span className="field-label">
              API key
              {settings?.hasKey && !clearKey && <em className="key-saved">saved</em>}
              {clearKey && <em className="key-cleared">will be removed</em>}
            </span>
            <div className="input-icon">
              <KeyRound size={14} />
              <input
                className="input"
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value)
                  if (event.target.value.trim()) setClearKey(false)
                }}
                placeholder={settings?.hasKey ? '•••••••••• (leave blank to keep)' : 'sk-…'}
                autoComplete="off"
              />
            </div>
          </label>

          {settings?.hasKey && (
            <label className="checkbox-line">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(event) => {
                  setClearKey(event.target.checked)
                  if (event.target.checked) setApiKey('')
                }}
              />
              Remove the saved API key
            </label>
          )}

          <p className="settings-hint">
            Local providers such as Ollama or LM Studio can run without a key. Visual drag-and-drop
            editing works even without an AI provider.
          </p>

          {error && <div className="form-error">{error}</div>}

          <div className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-lime" disabled={saving}>
              {saving ? <><Spinner /> Saving…</> : 'Save settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
