'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

const MEDIA_CHANGED_EVENT = 'kando:media-changed'

type ThemeOption = {
  id: number
  name: string
}

const BACKEND_URL = 'http://127.0.0.1:8000'

export default function UploadPage() {
  const router = useRouter()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [location, setLocation] = useState('')
  const [locationActive, setLocationActive] = useState(false)
  const locationInputRef = useRef<HTMLInputElement>(null)
  const [themeChoice, setThemeChoice] = useState('auto')
  const [themeOptions, setThemeOptions] = useState<ThemeOption[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)

  const today = new Date().toLocaleDateString('en-CA')

  useEffect(() => {
    let cancelled = false
    fetch(`${BACKEND_URL}/themes`)
      .then((res) => res.ok ? res.json() : [])
      .then((data: ThemeOption[]) => {
        if (!cancelled) setThemeOptions(data)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const activateLocation = () => {
    setLocationActive(true)
    setTimeout(() => locationInputRef.current?.focus(), 0)
  }

  const handleLocationBlur = () => {
    if (!location.trim()) setLocationActive(false)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (f) {
      setFile(f)
      setImagePreview(URL.createObjectURL(f))
    }
  }

  const handleClose = () => {
    setClosing(true)
    setTimeout(() => router.back(), 100)
  }

  const handleSave = async () => {
    if (!file || !title.trim() || submitting || success) return
    setSubmitting(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('title', title.trim())
      fd.append('body', body)
      fd.append('theme_choice', themeChoice)
      const res = await fetch(`${BACKEND_URL}/upload-image`, {
        method: 'POST',
        body: fd,
      })
      if (!res.ok) throw new Error(`http ${res.status}`)
      setSuccess(true)
      window.dispatchEvent(new CustomEvent(MEDIA_CHANGED_EVENT))
    } catch (err) {
      console.error('upload failed', err)
      setSubmitting(false)
    }
  }

  const canSubmit = !!file && !!title.trim() && !submitting && !success

  const glassStyle = {
    backdropFilter: 'blur(15px) saturate(100%)',
    WebkitBackdropFilter: 'blur(15px) saturate(100%)',
  }

  const stopBgEvents = (e: React.SyntheticEvent) => {
    e.stopPropagation()
    e.nativeEvent.stopImmediatePropagation()
  }

  return (
    <div className="upload_overlay">
      <div
        className={closing ? 'upload_card closing' : 'upload_card'}
        style={glassStyle}
        onMouseMove={stopBgEvents}
        onMouseDown={stopBgEvents}
        onWheel={stopBgEvents}
        onTouchStart={stopBgEvents}
        onTouchMove={stopBgEvents}
      >
        <button
          type="button"
          className="upload_close"
          onClick={handleClose}
          aria-label="Close"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        <div className="upload_header">
          <h1 className="upload_title">
            <span className="upload_sparkle">✦</span>
            Add to Your Space
          </h1>
        </div>

        <div className="upload_body">
          <div
            className="upload_image_area"
            onClick={() => fileInputRef.current?.click()}
          >
            {imagePreview ? (
              <img src={imagePreview} alt="preview" className="upload_image_preview" />
            ) : (
              <div className="upload_image_placeholder">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <path d="m21 15-5-5L5 21" />
                </svg>
                <div>Upload photo or video</div>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              hidden
              onChange={handleFileChange}
            />
          </div>

          <div className="upload_form">
            <input
              type="text"
              className="upload_title_input"
              placeholder="Name this piece..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <textarea
              className="upload_body_input"
              placeholder="Your thoughts, feelings, or story..."
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <div className="upload_meta">
              <div className="upload_meta_item">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="18" rx="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
                <span>{today}</span>
              </div>
              <div
                className="upload_meta_item upload_meta_clickable"
                onClick={!locationActive ? activateLocation : undefined}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
                {locationActive ? (
                  <input
                    ref={locationInputRef}
                    className="upload_location_input"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    onBlur={handleLocationBlur}
                    placeholder="Where..."
                  />
                ) : (
                  <span>{location || 'Add Location'}</span>
                )}
              </div>
              <label className="upload_meta_item upload_theme_wrap">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 7h18M3 12h18M3 17h18" />
                </svg>
                <span className="upload_theme_label">
                  {themeChoice === 'auto'
                    ? 'Auto'
                    : themeOptions.find((t) => String(t.id) === themeChoice)?.name ?? 'Auto'}
                </span>
                <svg className="upload_theme_arrow" width="8" height="8" viewBox="0 0 8 8" fill="none">
                  <path d="M1 2.5 L4 5.5 L7 2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <select
                  className="upload_theme_select"
                  value={themeChoice}
                  onChange={(e) => setThemeChoice(e.target.value)}
                >
                  <option value="auto">Auto</option>
                  {themeOptions.map((t) => (
                    <option key={t.id} value={String(t.id)}>{t.name}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </div>

        <div
          className="upload_footer"
          style={success ? { justifyContent: 'space-between', alignItems: 'center', gap: 16 } : undefined}
        >
          {success ? (
            <>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: '#4ade80', fontSize: 13, fontWeight: 600, padding: '6px 12px', borderRadius: 999, background: 'rgba(8, 12, 30, 0.55)', border: '1px solid rgba(74, 222, 128, 0.45)' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <span>Added to Mindspace and Themes</span>
              </div>
              <div style={{ display: 'inline-flex', gap: 18, fontSize: 13 }}>
                <Link href="/" style={{ color: 'var(--glass-text-bright)', textDecoration: 'none' }}>Mindspace →</Link>
                <Link href="/themes" style={{ color: 'var(--glass-text-bright)', textDecoration: 'none' }}>Themes →</Link>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="upload_save"
              onClick={handleSave}
              disabled={!canSubmit}
              style={!canSubmit ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
            >
              {submitting ? 'Adding...' : 'Add to Space'}
              {!submitting && <span className="upload_save_arrow">→</span>}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
