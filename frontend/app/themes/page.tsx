import ThemesClient, { type Theme } from './themes-client'

const BACKEND_URL = 'http://127.0.0.1:8000'

export default async function ThemesPage() {
  let initialData: Theme[] | null = null
  try {
    const res = await fetch(`${BACKEND_URL}/themes`, { cache: 'no-store' })
    if (res.ok) {
      initialData = (await res.json()) as Theme[]
    }
  } catch {
    initialData = null
  }
  return <ThemesClient initialData={initialData} />
}
