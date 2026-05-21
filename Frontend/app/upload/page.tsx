'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

export default function UploadPage() {
  const router = useRouter()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [location, setLocation] = useState('')
  const [locationActive, setLocationActive] = useState(false)
  const locationInputRef = useRef<HTMLInputElement>(null)

  const today = new Date().toLocaleDateString('en-CA')

  const activateLocation = () => {
    setLocationActive(true)
    setTimeout(() => locationInputRef.current?.focus(), 0)
  }

  const handleLocationBlur = () => {
    if (!location.trim()) setLocationActive(false)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setImagePreview(URL.createObjectURL(file))
    }
  }

  const handleSave = () => {
    console.log('save', { title, body })
  }

  const handleClose = () => {
    setClosing(true)
    setTimeout(() => router.back(), 100)
  }

  return (
    <div className="upload_overlay">
      <div className={closing ? 'upload_card closing' : 'upload_card'}>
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
            </div>
          </div>
        </div>

        <div className="upload_footer">
          <button type="button" className="upload_save" onClick={handleSave}>
            Add to Space
            <span className="upload_save_arrow">→</span>
          </button>
        </div>
      </div>
    </div>
  )
}
