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
const here = () => location.pathname + location.search
const isList = (path) => path === '/' || /^\/app\/[^/]+$/.test(path)

// What the owner looks for, and the whole list asked: they stay in the address
// whatever is touched next.
const KEPT = ['q', 'tous']
function keep(address) {
  const url = new URL(address, location.origin)
  const now = new URLSearchParams(location.search)
  for (const name of KEPT)
    if (now.has(name) && !url.searchParams.has(name))
      url.searchParams.set(name, now.get(name))
  return url.pathname + url.search
}

let turn = 0
let lost = false
// The card last touched: when the list is sorted again, it is the one that
// stays under the owner's eyes.
let touched = ''
// The server's clock minus this device's, for the time left.
let skew = 0

/** Asks for a page of the panel and shows it; a later ask wins over an
 * earlier one still on its way. False when it could not be shown. */
async function load(address, options) {
  const mine = ++turn
  try {
    const res = await fetch(address, { cache: 'no-store', ...options })
    if (!res.ok) return false
    const date = Date.parse(res.headers.get('Date') ?? '')
    if (!Number.isNaN(date)) skew = date - Date.now()
    const next = new DOMParser().parseFromString(await res.text(), 'text/html')
    if (mine !== turn) return true
    const url = new URL(res.url)
    if (!show(next)) return false
    return { address: url.pathname + url.search }
  } catch {
    return false
  }
}

// The panel was updated since this page came: new cards, but the old style and
// this old script. The whole page comes again.
const BUILD = document.documentElement.dataset.build
let outdated = false

/** The same page again. Offline or the panel restarting: the stream
 * reconnects and asks again, nothing to do here. Updated: the page reloads,
 * but not under the fingers of someone who types. */
async function refresh() {
  await load(here())
  if (outdated && document.activeElement !== field) location.reload()
}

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

// ---- The time left: counted down every second ----

/** The same words as `ago` in server.mjs. */
function ago(gone) {
  if (gone < 90) return "à l'instant"
  if (gone < 3600) return `il y a ${Math.round(gone / 60)} min`
  if (gone < 86_400) return `il y a ${Math.round(gone / 3600)} h`
  return `il y a ${Math.round(gone / 86_400)} j`
}

/** The same words as `lasts` in server.mjs. */
function lasts(left) {
  const minutes = Math.max(1, Math.round(left / 60))
  const rest = minutes % 60
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, '0')}` : ''}`
}

/** The same words as `about` in server.mjs. */
const about = (left) =>
  left > 90
    ? `~${Math.round(left / 60)} min`
    : `~${Math.max(5, Math.ceil(left / 5) * 5)} s`

let title = document.title
// A start that ended while the owner was on another tab.
let ready = false

/** The browser tab says the time left of the first to come, then « Prête ». */
function tellTitle() {
  const left = [...document.querySelectorAll('.soon, .waiting .wait')]
    .filter((block) => block.dataset.since)
    .map(
      (block) =>
        Number(block.dataset.takes) -
        (Date.now() + skew - Number(block.dataset.since)) / 1000,
    )
  const first = Math.min(...left)
  const word = ready
    ? 'Prête · '
    : left.length
      ? `${first > 0 ? about(first) : 'bientôt'} · `
      : ''
  if (document.title !== word + title) document.title = word + title
}

/** A site that answers, its card out of sight: said at the bottom. */
function tellReady(card) {
  if (document.hidden) ready = true
  const open = card.querySelector('.btn.open')
  if (!open || inView(card.getBoundingClientRect())) return
  const words = `Prête\u00a0: ${card.querySelector('.title').textContent}`
  const link = open.cloneNode(true)
  link.className = 'btn small'
  const toast = say(words, link)
  toast.classList.add('good')
  link.addEventListener('click', () => toast.remove())
  setTimeout(() => toast.remove(), 12_000)
}

/** A few words at the bottom of the screen, with one thing to do. */
function say(words, action) {
  const toast = document.createElement('div')
  toast.className = 'toast'
  toast.setAttribute('role', 'status')
  const text = document.createElement('p')
  text.textContent = words
  toast.append(text, action)
  document.querySelector('.floor').append(toast)
  return toast
}

/** What is on its way shows at the bottom only while its card does not. */
function hideSeen() {
  for (const soon of document.querySelectorAll('.soon')) {
    const card = document.getElementById(soon.dataset.card)
    soon.hidden = Boolean(card) && inView(card.getBoundingClientRect())
  }
}
addEventListener('scroll', hideSeen, { passive: true, capture: true })

/** To a card: it comes to the middle of the screen and lights up. */
function goTo(card) {
  card.scrollIntoView({
    block: 'center',
    behavior: still.matches ? 'auto' : 'smooth',
  })
  light(card)
}
function light(card) {
  card.classList.add('changed')
  card.addEventListener('animationend', (event) => {
    if (event.target === card) card.classList.remove('changed')
  })
}

// The waiting page: the site answers, this tab becomes the site.
function follow() {
  const go = document.querySelector('[data-go]')
  if (go) location.replace(go.dataset.go)
}

function tick() {
  hideSeen()
  tellTitle()
  for (const mark of document.querySelectorAll('[data-at]')) {
    const text = ago((Date.now() + skew) / 1000 - Number(mark.dataset.at))
    if (mark.textContent !== text) mark.textContent = text
  }
  for (const mark of document.querySelectorAll('[data-until]')) {
    const left = (Number(mark.dataset.until) - Date.now() - skew) / 1000
    if (mark.textContent !== lasts(left)) mark.textContent = lasts(left)
  }
  for (const block of document.querySelectorAll('.wait[data-since]')) {
    const gone = (Date.now() + skew - Number(block.dataset.since)) / 1000
    const takes = Number(block.dataset.takes)
    const text = gone >= takes ? 'bientôt' : about(takes - gone)
    const left = block.querySelector('.wait-left')
    if (left.textContent !== text) left.textContent = text
    // Never full before it is ready.
    block.querySelector('progress').value = Math.min(
      96,
      Math.max(0, (gone / takes) * 100),
    )
  }
}

// ---- The list, sorted again without losing anyone ----

const SWIPE = ['swiping', 'swipe-on', 'swipe-off', 'armed', 'back']

/** A part of the list without what the script itself moves in it (the time
 * left, the outline of a change): two parts with the same source are the same. */
function source(node) {
  const copy = node.cloneNode(true)
  copy.classList.remove('changed', 'leaving', ...SWIPE)
  copy.removeAttribute('style')
  for (const soon of copy.querySelectorAll('.soon')) soon.hidden = false
  for (const mark of copy.querySelectorAll('[data-until], [data-at]'))
    mark.textContent = ''
  for (const block of copy.querySelectorAll('.wait[data-since]')) {
    block.querySelector('.wait-left').textContent = ''
    block.querySelector('progress').removeAttribute('value')
  }
  return copy.outerHTML
}

const still = matchMedia('(prefers-reduced-motion: reduce)')
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'
const cardsOf = (list) => [...list.querySelectorAll(':scope > .card[id]')]
const inView = (box) => box.bottom > 0 && box.top < innerHeight
const stateOf = (card) => card.dataset.word ?? ''

/** Puts the new parts in the list. The card the owner looks at stays at the
 * same height of the screen; the others slide from where they were. */
function arrange(list, nodes) {
  const before = new Map(
    cardsOf(list).map((card) => [
      card.id,
      { box: card.getBoundingClientRect(), state: stateOf(card) },
    ]),
  )
  // The page on a phone, the list in its own frame on a wide screen.
  const scroller =
    getComputedStyle(list).overflowY === 'auto'
      ? list
      : document.scrollingElement
  const scrolled = scroller.scrollTop
  const focused = document.activeElement?.closest?.('.card[id]')?.id
  for (const card of cardsOf(list))
    for (const move of card.getAnimations()) if (move.id) move.cancel()
  list.replaceChildren(...nodes)
  const after = cardsOf(list).filter((card) => before.has(card.id))
  const seen = (card) => inView(before.get(card.id).box)
  const held =
    after.find((card) => card.id === touched && seen(card)) ??
    (scrolled > 0 ? after.find(seen) : undefined)
  // The keyboard stays on its card, even drawn again.
  if (focused && document.activeElement === document.body)
    document.getElementById(focused)?.focus({ preventScroll: true })
  scroller.scrollTop = scrolled
  if (held) {
    const away =
      held.getBoundingClientRect().top - before.get(held.id).box.top
    if (Math.abs(away) > 1) scroller.scrollTop += away
  }
  for (const card of after) {
    const { box, state } = before.get(card.id)
    if (state !== stateOf(card)) {
      light(card)
    }
    const now = card.getBoundingClientRect()
    const from = box.top - now.top
    // What the three dots open unfolds.
    if (!still.matches && card.id === touched && now.height - box.height > 40)
      card.animate(
        [
          {
            clipPath: `inset(0 0 ${now.height - box.height}px 0 round 12px)`,
          },
          { clipPath: 'inset(0 0 0 0 round 12px)' },
        ],
        { id: 'unfold', duration: 280, easing: EASE },
      )
    if (still.matches || Math.abs(from) < 1 || !(inView(box) || inView(now)))
      continue
    card.animate([{ translate: `0 ${from}px` }, { translate: '0 0' }], {
      id: 'move',
      duration: 360,
      easing: EASE,
    })
  }
  // One that just came, among others that were there.
  if (after.length && !still.matches)
    for (const card of cardsOf(list))
      if (!before.has(card.id))
        card.animate([{ opacity: 0 }, { opacity: 1 }], {
          id: 'come',
          duration: 200,
        })
}

function show(next) {
  outdated = next.documentElement.dataset.build !== BUILD
  if (outdated) return false
  const list = document.querySelector('.list')
  const fresh = next.querySelector('.list')
  // A page of another shape (an error, a new version): the plain way.
  if (!list || !fresh || !swap('.apps', next)) return false
  title = next.title
  const bar = document.querySelector('.soons')
  const coming = next.querySelector('.soons')
  if (bar && coming && source(bar) !== source(coming))
    bar.replaceWith(document.adoptNode(coming))
  // Card by card: one that did not change is kept as it is.
  const old = [...list.children].map((node) => [source(node), node])
  const count = old.length
  const nodes = [...fresh.children].map((node) => {
    const html = source(node)
    const same = old.findIndex(([kept]) => kept === html)
    return same < 0 ? document.adoptNode(node) : old.splice(same, 1)[0][1]
  })
  const unchanged =
    nodes.length === count &&
    nodes.every((node, i) => node === list.children[i])
  const waited = new Set(
    [...document.querySelectorAll('.card[id]:has(.wait[data-thing="site"])')]
      .filter((card) => card.dataset.state !== 'up')
      .map((card) => card.id),
  )
  if (!unchanged) arrange(list, nodes)
  for (const id of waited) {
    const card = document.getElementById(id)
    if (card?.dataset.state === 'up') tellReady(card)
  }
  markLeaving()
  tick()
  follow()
  showTicks()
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

// Whatever is touched in a card: that card is the one to keep in sight.
document.addEventListener(
  'click',
  (event) => {
    const card = event.target.closest?.('.card[id]')
    if (card) touched = card.id
  },
  true,
)

// On an iPhone, in Safari itself (not from the home screen), an
// `x-safari-https://` link is a plain new tab.
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[href^="x-safari-https://"]')
  if (!link || navigator.standalone) return
  event.preventDefault()
  window.open(link.getAttribute('href').slice(9), '_blank', 'noopener')
})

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
  // What is on its way, at the bottom: to its card, on this page or on « Tout ».
  if (link.matches('.soon')) {
    touched = link.dataset.card
    if (!document.getElementById(touched)) {
      const shown = await load('/?tous=1')
      if (!shown) return location.assign(link.href)
      history.pushState(null, '', '/?tous=1')
      if (field) field.value = ''
    }
    const card = document.getElementById(touched)
    if (card) goTo(card)
    return
  }
  // A card's link names its app's page: from « Tout », it opens on « Tout ».
  const path =
    location.pathname === '/' && link.closest('.card') ? '/' : link.pathname
  const address =
    link.dataset.plain === undefined
      ? keep(path + link.search)
      : link.pathname + link.search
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
  if (
    (button?.name === 'preview' && button.value === 'off') ||
    button?.name === 'tout'
  )
    return stopLater(form.action, body, button.closest('.card'))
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
  await post(form.action, body)
})

async function post(action, body) {
  const shown = await load(action, {
    method: 'POST',
    body,
    headers: { 'X-Panel-Page': here() },
  })
  // Refused, or the panel away: the plain way, which says why.
  if (!shown) return location.reload()
  if (shown.address) history.replaceState(null, '', shown.address)
}

// ---- Stopping: five seconds to change one's mind ----

const UNDO = 5000
// The stop that waits: its address and body, the cards it turns off.
let leaving = null

function markLeaving() {
  for (const card of document.querySelectorAll('.card[id]'))
    card.classList.toggle(
      'leaving',
      Boolean(leaving) &&
        (leaving.card
          ? leaving.card === card.id
          : Boolean(card.querySelector('button[value="off"][name="preview"]'))),
    )
}

/** Holds a stop for five seconds, with « Annuler » at the bottom. */
function stopLater(action, body, card) {
  // Another one was waiting: it goes now.
  sendStop()
  const name = card?.querySelector('.title')?.textContent
  const undo = document.createElement('button')
  undo.className = 'btn small'
  undo.textContent = 'Annuler'
  const toast = say(
    name ? `«\u00a0${name}\u00a0» s'arrête` : "Tous les aperçus s'arrêtent",
    undo,
  )
  toast.classList.add('undo')
  undo.addEventListener('click', () => {
    clearTimeout(leaving?.timer)
    leaving = null
    toast.remove()
    markLeaving()
  })
  leaving = { action, body, card: card?.id, toast }
  leaving.timer = setTimeout(sendStop, UNDO)
  markLeaving()
}

function sendStop() {
  if (!leaving) return
  const { action, body, timer, toast } = leaving
  clearTimeout(timer)
  leaving = null
  toast.remove()
  markLeaving()
  return post(action, body)
}

// The page goes away before the five seconds: the stop still counts.
addEventListener('pagehide', () => {
  if (!leaving) return
  const { action, body, timer, toast } = leaving
  clearTimeout(timer)
  leaving = null
  toast.remove()
  fetch(action, { method: 'POST', body, keepalive: true }).catch(() => {})
})

// ---- Looking for one: the list follows each letter ----

const field = document.querySelector('.search input')
let typing = 0
function look() {
  const url = new URL(location.href)
  url.hash = ''
  for (const name of [...url.searchParams.keys()])
    if (name !== 'tous') url.searchParams.delete(name)
  if (field.value.trim()) url.searchParams.set('q', field.value.trim())
  history.replaceState(null, '', url)
  touched = ''
  scrollTo(0, 0)
  document.querySelector('.list').scrollTo(0, 0)
  return load(here()).then(() => outdated && location.reload())
}
field?.addEventListener('input', () => {
  clearTimeout(typing)
  typing = setTimeout(look, 150)
})
field?.form.addEventListener('submit', (event) => {
  event.preventDefault()
  field.blur()
  clearTimeout(typing)
  look()
})

addEventListener('popstate', () => {
  if (field) field.value = new URLSearchParams(location.search).get('q') ?? ''
  refresh()
})
// ---- The steps already tested, kept on this device until a new version ----

const ticks = document.querySelector('[data-ticks]')
const ticksKey = ticks && `teste:${ticks.dataset.ticks}`
function readTicks() {
  try {
    const kept = JSON.parse(localStorage.getItem(ticksKey) ?? '[]')
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}
function showTicks() {
  if (!ticks) return
  const kept = readTicks()
  const boxes = [...document.querySelectorAll('[data-step]')]
  for (const box of boxes) box.checked = kept.includes(box.dataset.step)
  const done = boxes.filter((box) => box.checked).length
  ticks.hidden = !done
  ticks.textContent =
    done === boxes.length ? 'Tout est testé' : `${done} sur ${boxes.length}`
}
document.addEventListener('change', (event) => {
  if (!ticks || !event.target.matches('[data-step]')) return
  const done = [...document.querySelectorAll('[data-step]:checked')]
  try {
    // The older versions of the same preview are forgotten.
    const mine = ticksKey.slice(0, ticksKey.lastIndexOf(':') + 1)
    for (const key of Object.keys(localStorage))
      if (key.startsWith(mine)) localStorage.removeItem(key)
    localStorage.setItem(
      ticksKey,
      JSON.stringify(done.map((box) => box.dataset.step)),
    )
  } catch {
    // Private browsing: the ticks last as long as the page.
    return
  }
  showTicks()
})

// ---- A card pushed aside with the finger: right starts, left stops ----

const ARMED = 96
let swipe = null
const startOf = (card) =>
  card.querySelector(
    '.btn.start[name="preview"], a.btn.start[href*="lancer="]',
  )
const stopOf = (card) =>
  card.querySelector('.btn[name="preview"][value="off"]')

document.addEventListener('pointerdown', (event) => {
  const card = event.target.closest?.('.card[id]')
  // The very edges belong to the phone (back, next).
  if (
    event.pointerType !== 'touch' ||
    !event.isPrimary ||
    !card ||
    document.querySelector('.waiting') ||
    event.clientX < 24 ||
    event.clientX > innerWidth - 24
  )
    return
  swipe = { card, x: event.clientX, y: event.clientY, id: event.pointerId }
})
document.addEventListener('pointermove', (event) => {
  if (!swipe || event.pointerId !== swipe.id) return
  const dx = event.clientX - swipe.x
  const dy = event.clientY - swipe.y
  const { card } = swipe
  if (!swipe.on) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) swipe = null
    if (!swipe || Math.abs(dx) < 12) return
    swipe.on = true
    card.setPointerCapture(event.pointerId)
    card.classList.add('swiping')
  }
  const button = dx > 0 ? startOf(card) : stopOf(card)
  swipe.button = Math.abs(dx) >= ARMED ? button : null
  card.classList.toggle('swipe-on', dx > 0 && Boolean(button))
  card.classList.toggle('swipe-off', dx < 0 && Boolean(button))
  card.classList.toggle('armed', Boolean(swipe.button))
  // Nothing to do that way: it resists.
  card.style.setProperty('--dx', `${button ? dx : dx / 6}px`)
})
function letGo(event) {
  if (!swipe || event.pointerId !== swipe.id) return
  const { card, on, button } = swipe
  swipe = null
  if (!on) return
  // The finger that let go is not a tap on what was under it.
  const mute = (click) => {
    if (!click.isTrusted) return
    click.preventDefault()
    click.stopImmediatePropagation()
  }
  addEventListener('click', mute, { capture: true, once: true })
  setTimeout(() => removeEventListener('click', mute, true), 60)
  card.classList.add('back')
  card.style.setProperty('--dx', '0px')
  setTimeout(() => {
    card.classList.remove(...SWIPE)
    card.removeAttribute('style')
  }, 220)
  if (event.type === 'pointerup') button?.click()
}
document.addEventListener('pointerup', letGo)
document.addEventListener('pointercancel', letGo)

// ---- The bell: a notification when a site is ready ----

async function ring() {
  const bell = document.querySelector('.bell')
  if (!bell) return
  const show = (on) => bell.setAttribute('aria-pressed', String(on))
  const tell = (what, endpoint) =>
    fetch('/cloche', {
      method: 'POST',
      body: new URLSearchParams({ do: what, endpoint }),
    }).then((res) => res.ok)
  const note = (words) => {
    const toast = say(words, '')
    setTimeout(() => toast.remove(), 6000)
  }
  const able =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  if (!able) {
    // On an iPhone, only the app on the home screen may be told.
    if (!/iPhone|iPad/.test(navigator.userAgent)) return
    bell.hidden = false
    bell.addEventListener('click', () =>
      note('Ajoute d’abord Aperçus à ton écran d’accueil, puis ouvre-le de là.'),
    )
    return
  }
  const known = await navigator.serviceWorker.getRegistration()
  let device = await known?.pushManager.getSubscription()
  if (device && Notification.permission !== 'granted') device = null
  show(Boolean(device))
  bell.hidden = false
  // Said again at each visit: the engine forgets a device that went silent.
  if (device) tell('on', device.endpoint).catch(() => {})
  bell.addEventListener('click', async () => {
    bell.disabled = true
    try {
      if (device) {
        await tell('off', device.endpoint)
        await device.unsubscribe()
        device = null
        note('Tu ne seras plus prévenu.')
      } else if ((await Notification.requestPermission()) !== 'granted') {
        note('Ton appareil refuse les notifications d’Aperçus.')
      } else {
        const worker = await navigator.serviceWorker.register('/sw.js')
        await navigator.serviceWorker.ready
        const made = await worker.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: bell.dataset.key,
        })
        if (!(await tell('on', made.endpoint))) {
          await made.unsubscribe()
          throw new Error('refused')
        }
        device = made
        note('Tu seras prévenu quand un site est prêt.')
      }
    } catch {
      note('Ça n’a pas marché. Réessaie.')
    }
    show(Boolean(device))
    bell.disabled = false
  })
}

// ---- The keyboard ----

const KEYS = [
  ['/', 'Chercher'],
  ['J', 'Carte suivante'],
  ['K', 'Carte précédente'],
  ['D', 'Démarrer le serveur'],
  ['O', 'Ouvrir le site'],
  ['A', 'Arrêter le serveur'],
  ['?', 'Cette liste'],
]
const help = document.querySelector('.keys-help')
function showKeys() {
  let box = document.querySelector('dialog.keys')
  if (!box) {
    box = document.createElement('dialog')
    box.className = 'keys'
    const name = document.createElement('h2')
    name.className = 'title'
    name.textContent = 'Raccourcis clavier'
    const list = document.createElement('ul')
    for (const [key, what] of KEYS) {
      const line = document.createElement('li')
      const cap = document.createElement('kbd')
      cap.textContent = key
      line.append(cap, what)
      list.append(line)
    }
    const close = document.createElement('button')
    close.className = 'btn'
    close.textContent = 'Fermer'
    close.addEventListener('click', () => box.close())
    box.append(name, list, close)
    box.addEventListener('click', (event) => {
      if (event.target === box) box.close()
    })
    document.body.append(box)
  }
  box.showModal()
}
if (help) {
  help.hidden = false
  help.addEventListener('click', showKeys)
}
function pick(step) {
  const cards = [...document.querySelectorAll('.list > .card[id]')]
  const now = cards.indexOf(document.activeElement?.closest?.('.card[id]'))
  const next =
    cards[Math.min(cards.length - 1, Math.max(0, now < 0 ? 0 : now + step))]
  if (!next) return
  touched = next.id
  next.focus({ preventScroll: true })
  next.scrollIntoView({ block: 'nearest' })
}
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || !help) return
  if (event.target.matches('input')) {
    if (event.key === 'Escape') event.target.blur()
    return
  }
  if (document.querySelector('dialog[open]')) return
  const card = document.activeElement?.closest?.('.card[id]')
  const act = {
    '/': () => field.focus(),
    '?': showKeys,
    j: () => pick(1),
    k: () => pick(-1),
    d: () => card && startOf(card)?.click(),
    o: () => card?.querySelector('.btn.open')?.click(),
    a: () => card && stopOf(card)?.click(),
  }[event.key.toLowerCase()]
  if (!act || event.repeat) return
  event.preventDefault()
  act()
})

tick()
follow()
showTicks()
ring().catch(() => {})
setInterval(tick, 1000)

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
  if (document.hidden) return
  ready = false
  refresh()
})
// Should the stream stay silent: once a minute anyway.
setInterval(refresh, 60_000)
