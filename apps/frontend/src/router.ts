// Path-based routing on the History API. The server answers every page path with index.html.
const listeners = new Set<() => void>()

export function subscribeToRoute(onChange: () => void) {
  listeners.add(onChange)
  window.addEventListener('popstate', onChange)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('popstate', onChange)
  }
}

export const currentPath = () => window.location.pathname

export function navigate(path: string) {
  if (path === currentPath()) return
  window.history.pushState(null, '', path)
  listeners.forEach((onChange) => onChange())
}

/** Swaps the current page's address without adding a history entry. */
export function replacePath(path: string) {
  window.history.replaceState(null, '', path)
  listeners.forEach((onChange) => onChange())
}

/** Follows plain clicks on links within the app without reloading, which would disconnect pending work. */
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link || link.target || link.hasAttribute('download') || link.origin !== window.location.origin) return
  event.preventDefault()
  if (link.pathname === currentPath()) return
  window.history.pushState(null, '', link.href)
  listeners.forEach((onChange) => onChange())
})
