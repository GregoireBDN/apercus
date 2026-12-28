// The panel's only script: the page answers at once and never reloads.
//
// - Up to date: the server tells when the list changed (/events, a stream it
//   keeps open); the script asks for the page again and puts in place only
//   what differs. What did not change stays where it is, so the scroll and
//   what is open are kept.
// - A tap answers at once: an app's tab shows the cards' outlines until its
//   list comes, a button or a setting shows that it works until the answer.
//   The links and forms are the page's own: without this script they load a
//   page as before, which then reloads itself (<noscript> in its head).
// - « Ouvrir » on a preview that is off starts it, then opens it when it runs.
const here = () => location.pathname + location.search
const isList = (path) => path === '/' || /^\/app\/[^/]+$/.test(path)

// « Ouvrir » on a preview that is off starts it: its card's id, to open it by
// itself once it runs, unless it takes longer than this.
const OPEN_WITHIN = 5 * 60_000
let opening = null

/** The preview being opened runs now, and the page is looked at: go. */
function openReady() {
  if (!opening || document.hidden) return
  if (Date.now() - opening.at > OPEN_WITHIN) return (opening = null)
  const link = document.getElementById(opening.card)?.querySelector('a.open')
  if (!link) return
  opening = null
  location.assign(link.href)
}

let turn = 0
let lost = false

/** Asks for a page of the panel and shows it; a later ask wins over an
 * earlier one still on its way. False when it could not be shown. */
async function load(address, options) {
  const mine = ++turn
  try {
    const res = await fetch(address, { cache: 'no-store', ...options })
    if (!res.ok) return false
    const next = new DOMParser().parseFromString(await res.text(), 'text/html')
    if (mine !== turn) return true
    const url = new URL(res.url)
    if (!show(next)) return false
    openReady()
    return { address: url.pathname + url.search }
  } catch {
    return false
  }
}

/** The same page again. Offline or the panel restarting: the stream
 * reconnects and asks again, nothing to do here. */
const refresh = () => load(here())

/** One part of the page, replaced only when it differs. */
function swap(selector, next) {
  const old = document.querySelector(selector)
  const fresh = next.querySelector(selector)
  if (!old || !fresh) return Boolean(old) === Boolean(fresh)
  if (!old.isEqualNode(fresh)) old.replaceWith(document.adoptNode(fresh))
  return true
}

const tellLost = () => {
  const mark = document.querySelector('.lost')
  if (mark) mark.hidden = !lost
}

function show(next) {
  const list = document.querySelector('.list')
  const fresh = next.querySelector('.list')
  // A page of another shape (an error, a new version): the plain way.
  if (!list || !fresh || !swap('.apps', next)) return false
  document.title = next.title
  if (list.isEqualNode(fresh)) return true
  // Card by card: one that did not change is kept as it is.
  const old = [...list.children]
  const nodes = [...fresh.children].map((node) => {
    const same = old.findIndex((kept) => kept.isEqualNode(node))
    return same < 0 ? document.adoptNode(node) : old.splice(same, 1)[0]
  })
  list.replaceChildren(...nodes)
  return true
}

/** A card's outline, shown while an app's list is on its way. */
function outline() {
  const card = document.createElement('article')
  card.className = 'card skel'
  card.setAttribute('aria-hidden', 'true')
  for (const part of ['sk-tag', 'sk-title', 'sk-line', 'sk-btn']) {
    const block = document.createElement('i')
    block.className = part
    card.append(block)
  }
  return card
}

/** Another app: its tab at once, outlines for its cards, then its list. */
function open(tab) {
  for (const other of document.querySelectorAll('.app-tab'))
    other.removeAttribute('aria-current')
  tab.setAttribute('aria-current', 'page')
  const count = Number(tab.querySelector('.count')?.textContent) || 1
  const list = document.querySelector('.list')
  list.setAttribute('aria-busy', 'true')
  list.replaceChildren(...Array.from({ length: Math.min(count, 6) }, outline))
  // The page on a phone, the list in its own frame on a wide screen.
  scrollTo(0, 0)
  list.scrollTo(0, 0)
}

// A link to a page of the panel: shown here, the address follows.
document.addEventListener('click', async (event) => {
  const link = event.target.closest?.('a[href]')
  if (
    !link ||
    event.defaultPrevented ||
    event.button ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    link.target ||
    link.origin !== location.origin ||
    !isList(link.pathname) ||
    !document.querySelector('.list')
  )
    return
  event.preventDefault()
  const address = link.pathname + link.search
  if (link.pathname !== location.pathname && link.matches('.app-tab'))
    open(link)
  else link.classList.add('loading')
  const shown = await load(address)
  if (!shown) return location.assign(link.href)
  if (shown.address) history.pushState(null, '', shown.address)
  document.querySelector('.list').removeAttribute('aria-busy')
})

// A button of a card (a setting, a merge, fresh data): it shows that it
// works, the request goes, the card comes back as the panel now has it.
document.addEventListener('submit', async (event) => {
  const form = event.target
  const button = event.submitter
  if (form.method !== 'post' || !document.querySelector('.list')) return
  event.preventDefault()
  const body = new URLSearchParams(new FormData(form))
  if (button?.name) body.set(button.name, button.value)
  const card = form.closest('.card')?.id
  if (body.get('preview') === 'on') opening = { card, at: Date.now() }
  else if (body.get('preview') === 'off' && opening?.card === card)
    opening = null
  if (button) {
    button.classList.add('loading')
    // A switch or a choice: as asked, before the answer.
    if (button.matches('.switch'))
      button.setAttribute(
        'aria-pressed',
        String(button.getAttribute('aria-pressed') !== 'true'),
      )
    if (button.closest('.seg'))
      for (const choice of button.closest('.seg').children)
        choice.setAttribute('aria-pressed', String(choice === button))
  }
  const shown = await load(form.action, { method: 'POST', body })
  // Refused, or the panel away: the plain way, which says why.
  if (!shown) return location.reload()
  if (shown.address) history.replaceState(null, '', shown.address)
})

addEventListener('popstate', refresh)

const events = new EventSource('/events')
// On every (re)connection too: a change may have come while it was away.
events.addEventListener('open', () => {
  lost = false
  tellLost()
  refresh()
})
events.addEventListener('change', refresh)
events.addEventListener('error', () => {
  lost = true
  tellLost()
})
// Back on the page (a phone wakes up): what happened meanwhile.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
// Should the stream stay silent: once a minute anyway.
setInterval(refresh, 60_000)
