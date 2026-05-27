let active = true
let startMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
let phaseTwoStartMs = 0

export function markOnboardingStart() {
  active = true
  startMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function markPhaseTwoStart() {
  phaseTwoStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function markOnboardingEnd() {
  active = false
}

export function isOnboardingActive() {
  return active
}

export function getOnboardingStart() {
  return startMs
}

export function getPhaseTwoStart() {
  return phaseTwoStartMs
}
