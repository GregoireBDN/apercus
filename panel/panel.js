// The panel's only script: it keeps the page up to date without reloading it.
//
// The server tells when the list changed (/events, a stream it keeps open);
// the script then asks for the same page again and puts in place only what
// differs: the top bar, the apps, the cards. What did not change stays where
// it is, so the scroll and what is open are kept. Without this script the
// page reloads itself as before (<noscript> in its head).
const here = () => location.pathname + location.search

let busy = false
let again = false

/** Asks for the page again; one request at a time, one more if asked meanwhile. */
async function refresh() {
  if (busy) {
    again = true
    return
  }
  busy = true
  try {
    const res = await fetch(here(), { cache: 'no-store' })
    if (res.ok)
      show(new DOMParser().parseFromString(await res.text(), 'text/html'))
  } catch {
    // Offline or the panel restarting: the stream reconnects and asks again.
  } finally {
    busy = false
    if (again) {
      again = false
      refresh()
    }
  }
}

/** One part of the page, replaced only when it differs. */
function swap(selector, next) {
  const old = document.querySelector(selector)
  const fresh = next.querySelector(selector)
  if (!old || !fresh) return Boolean(old) === Boolean(fresh)
  if (!old.isEqualNode(fresh)) old.replaceWith(document.adoptNode(fresh))
  return true
}

function show(next) {
  const list = document.querySelector('.list')
  const fresh = next.querySelector('.list')
  // A page of another shape (an error, a new version): the plain way.
  if (!list || !fresh || !swap('.apps', next)) return location.reload()
  document.title = next.title
  // The countdown's length comes from a stylesheet of its own.
  document.querySelector('link[href^="/next.css"]')?.remove()
  const style = next.querySelector('link[href^="/next.css"]')
  if (style) document.head.append(document.adoptNode(style))
  swap('.top', next)
  if (list.isEqualNode(fresh)) return
  // Card by card: one that did not change is kept as it is.
  const old = [...list.children]
  const nodes = [...fresh.children].map((node) => {
    const same = old.findIndex((kept) => kept.isEqualNode(node))
    return same < 0 ? document.adoptNode(node) : old.splice(same, 1)[0]
  })
  list.replaceChildren(...nodes)
}

// The seconds before the next check, counted down between two changes.
setInterval(() => {
  const text = document.querySelector('.sync:not(.late) > span[aria-hidden]')
  const seconds = /^(\d+) s$/.exec(text?.textContent ?? '')
  if (seconds)
    text.textContent = seconds[1] > 1 ? `${seconds[1] - 1} s` : 'en cours'
}, 1000)

const events = new EventSource('/events')
// On every (re)connection too: a change may have come while it was away.
events.addEventListener('open', refresh)
events.addEventListener('change', refresh)
// Back on the page (a phone wakes up): what happened meanwhile.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
// Should the stream stay silent: once a minute anyway.
setInterval(refresh, 60_000)
