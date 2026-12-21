import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Moon, Sun } from 'lucide-react'

const storageKey = 'confluxia-theme'
const darkModeQuery = '(prefers-color-scheme: dark)'

function storedTheme() {
  try {
    const value = localStorage.getItem(storageKey)
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null
  }
}

function subscribeToSystemTheme(onChange: () => void) {
  const systemTheme = window.matchMedia(darkModeQuery)
  systemTheme.addEventListener('change', onChange)
  return () => systemTheme.removeEventListener('change', onChange)
}

function systemIsDark() {
  return window.matchMedia(darkModeQuery).matches
}

export function ThemeToggle() {
  const [preference, setPreference] = useState(storedTheme)
  const systemDark = useSyncExternalStore(subscribeToSystemTheme, systemIsDark)
  const theme = preference ?? (systemDark ? 'dark' : 'light')
  const isDark = theme === 'dark'

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function toggleTheme() {
    const next = isDark ? 'light' : 'dark'
    setPreference(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // The selected theme still applies for the current page.
    }
  }

  return (
    <button type="button" className="theme-toggle" aria-label="Dark mode" aria-pressed={isDark}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={toggleTheme}>
      {isDark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    </button>
  )
}
