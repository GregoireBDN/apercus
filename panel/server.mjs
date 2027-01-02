// The panel of the pull request previews (README.md, DESIGN.md).
//
// https://apercus.gbodin.cloud (tailnet only) opens on « Tout »: every
// project's previews, those waiting for the owner first. The apps are tabs
// under the top bar, on every page; /app/<project> has one project's
// previews. One card each, named in the owner's words (the pull request
// body's « Aperçu » section): its state and three dots on top, then one button
// per thing it has: the server (« Démarrer le serveur », then « Ouvrir le
// site » and what stops it) and the phone app (« Créer l'app Expo », then
// « Ouvrir l'app » or its code, and what removes it), and « Fusionner ». The
// rest is behind the dots, one tile each (test, fix, the demo sign-in and
// data). Plain HTML forms: what is open (the tiles, a
// confirmation) is in the address.
//
// Up to date at once: the page's only script (panel.js, served from here)
// listens to /events, a stream that says when the index or a request file
// changed, then asks for the page again and replaces only what differs.
// Without the script the page reloads itself after each check (<noscript>).
//
// It holds no power of its own on purpose: it reads the index the engine
// writes (/data/public/index.json) and writes what the owner asks to
// /data/requests/<project>-pr-<n>.json, nothing else. bin/apercus (as
// `deploy`, started by the apercus-apply.path unit) checks each request
// against its own allow-list and applies it. No Docker socket, secret or
// database here.
//
// Asleep by default: a preview runs only while the owner uses it. « Démarrer le
// serveur » asks the engine to wake it (`preview: { want, at }` in the request
// file); « Ouvrir le site » goes through /ouvrir/<project>/<n>, which
// writes the time and goes on to the preview: the engine puts it back to sleep
// `sleepAfter` seconds after the last one.
//
// Merge: the card of a pull request waiting for the owner (`review` in the
// index) has « Fusionner », which confirms the tested commit and writes
// `merge: { id, sha, client }` to the same request file (`client` is the
// tailnet address of the device, from X-Forwarded-For, believed only when the
// connection comes from the proxy, PANEL_TRUSTED_PROXY). The engine checks
// with `tailscale whois` that it is the owner's and asks GitHub; its answer
// comes back in the index. « Corriger » is a plain link to the pull
// request's Claude thread, or to the pull request. Still no token here.
//
// The phone app: a project with one has its own buttons on each card, apart
// from the server's: they ask the engine to publish or remove the pull
// request's app (`expo: { id, do }` in the request file) and open it, by its
// link on a phone, by its code on a computer.
//
// How to test: /tester/<project>/<n> shows the « À tester » steps of the pull
// request body, one numbered step per line, the expected result apart.
//
// Home-screen icon: panel/icon.svg, inlined below as a 180 px PNG (ICON_PNG).
// Fonts: panel/fonts/, served from /fonts/ (nothing comes from another site).
//
// Node's standard library only: nothing to install, run read-only by
// panel/compose.yml.
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import {
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { BlockList, isIPv6 } from 'node:net'
import { join } from 'node:path'

const PUBLIC_DIR = process.env.PANEL_PUBLIC_DIR ?? '/data/public'
const REQUESTS_DIR = process.env.PANEL_REQUESTS_DIR ?? '/data/requests'
const CSS_FILE =
  process.env.PANEL_CSS_FILE ?? new URL('./panel.css', import.meta.url).pathname
const SCRIPT_FILE =
  process.env.PANEL_SCRIPT_FILE ??
  new URL('./panel.js', import.meta.url).pathname
const FONTS_DIR =
  process.env.PANEL_FONTS_DIR ?? new URL('./fonts', import.meta.url).pathname
// The panel's version, in each page: a tab left open through an update reloads
// itself, so it never shows new cards with the old style (panel.js).
const BUILD = createHash('sha256')
  .update(
    [CSS_FILE, SCRIPT_FILE, new URL(import.meta.url).pathname]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\0'),
  )
  .digest('hex')
  .slice(0, 12)
const ORIGIN = process.env.PANEL_ORIGIN ?? 'https://apercus.gbodin.cloud'
const PORT = Number(process.env.PANEL_PORT ?? 8080)
const MAX_BODY = 1024
// The only link « Corriger » may open besides the pull request (generic:
// PANEL_THREAD_LINK_PATTERN, the same as the engine's).
const THREAD_LINK = new RegExp(
  process.env.PANEL_THREAD_LINK_PATTERN ??
    '^https://claude\\.ai/code/project/[A-Za-z0-9_]+\\?thread=[A-Za-z0-9_]+$',
)

const TAILNET = new BlockList()
TAILNET.addSubnet('100.64.0.0', 10, 'ipv4')
TAILNET.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')
const APP_NAME = process.env.PANEL_APP_NAME ?? 'Aperçus'

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )

const validNumber = (value) => /^[1-9][0-9]{0,5}$/.test(value)
const validProject = (value) => /^[a-z][a-z0-9]{0,19}$/.test(value)
/** A preview's name on the page and in its request file: `capi-pr-12`. */
const keyOf = (preview) => `${preview.project}-pr-${preview.number}`
const pathOf = (preview) => `${preview.project}/${preview.number}`
/** Its card on its project's page; `ask` opens its settings (`reglages`) or
 * a confirmation (`merge`, `reset`) there. */
const cardLink = (preview, ask) =>
  `/app/${preview.project}${ask ? `?${ask}=${keyOf(preview)}` : ''}#${keyOf(preview)}`
const findPreview = (index, project, n) =>
  validProject(project) && validNumber(n)
    ? index.previews.find(
        (p) => p.project === project && String(p.number) === n,
      )
    : undefined
const validSha = (value) =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const validId = (value) =>
  typeof value === 'string' && /^[0-9a-z]{1,32}$/.test(value)
const plainAddress = (value) => String(value ?? '').replace(/^::ffff:/, '')

export function isTailnet(address) {
  try {
    return TAILNET.check(address, isIPv6(address) ? 'ipv6' : 'ipv4')
  } catch {
    return false
  }
}

/**
 * The tailnet address of the device behind the request: the last
 * X-Forwarded-For entry, the one the proxy added, believed only when the
 * connection comes from the proxy itself. `null` otherwise (the engine then
 * refuses the merge).
 */
export async function clientAddress(req) {
  const proxy = process.env.PANEL_TRUSTED_PROXY ?? 'caddy'
  let proxies
  try {
    proxies = (await lookup(proxy, { all: true })).map((a) =>
      plainAddress(a.address),
    )
  } catch {
    return null
  }
  if (!proxies.includes(plainAddress(req.socket.remoteAddress))) return null
  const forwarded = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  const last = plainAddress(forwarded.at(-1))
  return last && isTailnet(last) ? last : null
}

const validPath = (value) =>
  typeof value === 'string' && /^\/[A-Za-z0-9/_.~?=&%-]{0,100}$/.test(value)

/**
 * The test steps of a preview, checked again: at most 8, plain text of 200
 * characters, an optional path on the preview. Each is split at its first
 * « → » into what to do and what to see.
 */
export function testSteps(preview) {
  if (!Array.isArray(preview.steps)) return []
  return preview.steps
    .filter((step) => step && typeof step.text === 'string' && step.text.trim())
    .slice(0, 8)
    .map((step) => {
      const text = step.text.replace(/\s+/g, ' ').trim().slice(0, 200)
      const cut = text.indexOf('→')
      return {
        action: (cut >= 0 ? text.slice(0, cut) : text).trim(),
        expect: cut >= 0 ? text.slice(cut + 1).trim() : '',
        path: validPath(step.path) ? step.path : '',
      }
    })
}

// The only address « Ouvrir dans Expo » may have: an update of Expo's, on the
// channel of that pull request.
const EXPO_ADDRESS =
  /^exp:\/\/u\.expo\.dev\/([0-9a-f-]{36})\?runtime-version=(exposdk%3A[0-9.]{1,11})&channel-name=pr-([1-9][0-9]{0,5})$/
const EXPO_STATES = ['none', 'building', 'ready', 'cutting', 'cut', 'failed']

/** The phone app of a preview, checked again; null when its project has none.
 * `url` opens it, `qr` is the same address as a picture drawn by Expo. */
export function expoApp(preview) {
  const expo = preview.expo
  if (!expo || !EXPO_STATES.includes(expo.state)) return null
  const parts = EXPO_ADDRESS.exec(String(expo.url ?? ''))
  const mine = parts && parts[3] === String(preview.number)
  return {
    state: expo.state,
    url: mine ? expo.url : '',
    qr: mine
      ? `https://qr.expo.dev/eas-update?projectId=${parts[1]}&runtimeVersion=${parts[2]}&channel=pr-${parts[3]}`
      : '',
    commit: /^[0-9a-f]{7}$/.test(expo.commit) ? expo.commit : '',
    behind: expo.behind === true,
    needsPreview: expo.needsPreview === true,
    since: expo.since,
    asked: expo.asked,
  }
}

/** The link of « Corriger »: the pull request's Claude thread, or the pull request. */
export function fixLink(preview) {
  return typeof preview.threadUrl === 'string' &&
    THREAD_LINK.test(preview.threadUrl)
    ? preview.threadUrl
    : preview.pullUrl
}

export async function readIndex() {
  try {
    const index = JSON.parse(
      await readFile(join(PUBLIC_DIR, 'index.json'), 'utf8'),
    )
    return Array.isArray(index.previews) ? index : { previews: [], visual: [] }
  } catch {
    return { previews: [], visual: [] }
  }
}

export async function readRequest(preview) {
  try {
    const request = JSON.parse(
      await readFile(join(REQUESTS_DIR, `${keyOf(preview)}.json`), 'utf8'),
    )
    return request && typeof request === 'object' && !Array.isArray(request)
      ? request
      : {}
  } catch {
    return {}
  }
}

/**
 * The request for a pull request after one form post, or `null` when the
 * form holds nothing the panel offers. Only the allow-listed settings are
 * kept, whatever the file held before.
 */
export function nextRequest(
  current,
  form,
  {
    preview,
    client,
    looks = DEFAULT_LOOKS.map((l) => l.value),
    now = Date.now(),
  } = {},
) {
  const next = {}
  if (looks.includes(current.look)) next.look = current.look
  if (typeof current.autoSignIn === 'boolean')
    next.autoSignIn = current.autoSignIn
  if (
    typeof current.reset === 'string' &&
    /^[0-9a-z]{1,32}$/.test(current.reset)
  ) {
    next.reset = current.reset
  }
  // A merge asked before is kept, so a setting changed meanwhile can't lose it.
  const merge = current.merge
  if (
    merge &&
    typeof merge === 'object' &&
    validId(merge.id) &&
    validSha(merge.sha) &&
    (merge.client === null || isTailnet(String(merge.client)))
  ) {
    next.merge = { id: merge.id, sha: merge.sha, client: merge.client }
  }
  // Started or stopped by hand before: kept, with its time.
  if (validAsk(current.preview)) {
    next.preview = { want: current.preview.want, at: current.preview.at }
  }
  const { expo } = current
  if (expo && validId(expo.id) && EXPO_ASKS.includes(expo.do)) {
    next.expo = { id: expo.id, do: expo.do }
  }
  if (current.pin === true) next.pin = true
  const look = form.get('look')
  const auto = form.get('autoSignIn')
  let changed = false
  // Start or stop the preview: the engine gives the latest asks their place.
  const want = form.get('preview')
  if (want === 'on' || want === 'off') {
    next.preview = { want, at: Math.floor(now / 1000) }
    changed = true
  }
  const pin = form.get('pin')
  if (pin === 'on' || pin === 'off') {
    if (pin === 'on') next.pin = true
    else delete next.pin
    changed = true
  }
  // Publish or remove its phone app, once per id.
  if (EXPO_ASKS.includes(form.get('expo')) && expoApp(preview ?? {})) {
    next.expo = { id: randomBytes(6).toString('hex'), do: form.get('expo') }
    changed = true
  }
  if (looks.includes(look)) {
    next.look = look
    changed = true
  }
  if (auto === 'on' || auto === 'off') {
    next.autoSignIn = auto === 'on'
    changed = true
  }
  if (form.get('reset') === 'confirm') {
    next.reset = randomBytes(6).toString('hex')
    changed = true
  }
  // Only the commit the preview runs, of a pull request waiting for review.
  const sha = form.get('merge')
  if (sha !== null) {
    if (!preview?.review || !validSha(sha) || sha !== preview.sha) return null
    next.merge = {
      id: randomBytes(6).toString('hex'),
      sha,
      client: client ?? null,
    }
    changed = true
  }
  return changed ? next : null
}

const EXPO_ASKS = ['publish', 'cut']

/** What the owner asked of a preview: `on` or `off`, and when (seconds). */
const validAsk = (ask) =>
  Boolean(ask) &&
  typeof ask === 'object' &&
  (ask.want === 'on' || ask.want === 'off') &&
  Number.isInteger(ask.at) &&
  ask.at > 0

async function writeRequest(preview, request) {
  const file = join(REQUESTS_DIR, `${keyOf(preview)}.json`)
  const tmp = join(
    REQUESTS_DIR,
    `.${keyOf(preview)}.${randomBytes(4).toString('hex')}.tmp`,
  )
  await writeFile(tmp, JSON.stringify(request), { mode: 0o640 })
  await rename(tmp, file)
}

/** A merge asked that the engine has not answered yet. */
function mergePending(preview, request) {
  return (
    (request.merge?.id !== undefined &&
      request.merge.id !== preview.merge?.id) ||
    preview.merge?.outcome === 'sending'
  )
}

/** What the owner asked that the engine has not applied yet. */
// A look no longer offered (`looks`) waits for nothing: the engine drops it.
function pending(preview, request, looks = DEFAULT_LOOKS) {
  return (
    mergePending(preview, request) ||
    (looks.some((l) => l.value === request.look) &&
      request.look !== preview.look) ||
    (request.autoSignIn !== undefined &&
      request.autoSignIn !== preview.autoSignIn) ||
    (request.reset !== undefined && request.reset !== preview.reset)
  )
}

// The panel's own icons (DESIGN.md): a 24 grid, 2 px strokes, square ends.
// Written in the page, since the policy allows no image from elsewhere.
const ICONS = {
  open: '<path d="M7 17L17 7M9 7h8v8"/>',
  test: '<path d="M10 6h10M10 12h10M10 18h10M3.5 6l1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17"/>',
  merge:
    '<circle cx="7" cy="6" r="2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="12" r="2"/><path d="M7 8v8M7 9c0 3 3 3 8 3"/>',
  fix: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4"/>',
  all: '<path d="M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  hourglass:
    '<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  bell: '<path d="M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  refresh:
    '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4.3L20 15M20 20v-5h-5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  cross: '<path d="M6 6l12 12M18 6L6 18"/>',
  you: '<path d="M5 12h13M13 6l6 6-6 6"/>',
  pin: '<path d="M9 4h6M10 4v6l-3 4h10l-3-4V4M12 14v6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M15.5 15.5L20 20"/>',
  stop: '<path d="M7 7h10v10H7z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  phone: '<path d="M7 3h10v18H7zM11 17.5h2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM20 17v3h-3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M15 8l3 3"/>',
}
const ico = (name) =>
  `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`
/** A square of one of the test card's colours with its icon: never alone,
 * its word comes beside it. */
const chip = (tone, icon, word = '') =>
  `<span class="state s-${tone}"><span class="chip">${ico(icon)}</span>${escape(word)}</span>`
/** A sentence with its chip: what a card or the page has to say. */
const note = (cls, tone, icon, text) =>
  `<p class="${cls}">${chip(tone, icon)}<span>${escape(text)}</span></p>`

// What became of a merge, in a few words: on the greyed button while it is on
// its way or done, under the row when the owner can ask again.
const MERGE_STATES = {
  sending: ['wait', 'hourglass', 'Envoi'],
  asked: ['ready', 'check', 'Fusion demandée'],
  merged: ['ready', 'check', 'Fusionnée'],
  'new-commit': ['wait', 'refresh', 'Nouvelle version'],
  refused: ['bad', 'cross', 'Refusée par GitHub'],
  'no-token': ['bad', 'key', 'Jeton GitHub absent'],
  failed: ['bad', 'cross', 'GitHub ne répond pas'],
}

/**
 * The decision of a running card, for its bar. « Fusionner » is there only
 * when the pull request waits for the owner (`review`), its tested commit is
 * known and the token works; a greyed button says the merge's state in its
 * place (« Envoi », « Fusion demandée », « Nouvelle version », « Fusion
 * coupée »), and nothing shows on a card that is not to validate. After a
 * refusal the button works again and the outcome shows in the card. Asked to
 * confirm, the whole bar becomes the question (`confirm`).
 */
function review(preview, request, { confirmMerge, mergeEnabled }) {
  const canMerge = preview.review && preview.sha && mergeEnabled
  if (confirmMerge && canMerge) {
    // The confirmation names the tested commit; the button says the verb.
    return {
      confirm: `<form method="post" action="/pr/${pathOf(preview)}" class="card-bar asking">
      <p>Fusionner la version testée <code>${escape(preview.sha.slice(0, 7))}</code> ?</p>
      <a class="btn" href="${cardLink(preview)}">Annuler</a><button name="merge" value="${escape(preview.sha)}" class="btn merge">${ico('merge')}Fusionner</button>
    </form>`,
    }
  }
  const off = (text) =>
    `<span class="btn off" aria-disabled="true">${escape(text)}</span>`
  const last =
    preview.merge && preview.merge.id === request.merge?.id
      ? preview.merge.outcome
      : undefined
  if (!preview.review) return { slot: '' }
  if (mergePending(preview, request))
    return { slot: off(MERGE_STATES.sending[2]) }
  if (last === 'asked' || last === 'merged')
    return { slot: off(MERGE_STATES[last][2]) }
  if (mergeEnabled && !preview.sha)
    return { slot: off(MERGE_STATES['new-commit'][2]) }
  if (!canMerge) return { slot: off('Fusion coupée') }
  const [tone, icon, text] = MERGE_STATES[last] ?? []
  return {
    slot: `<a class="btn merge" href="${cardLink(preview, 'merge')}">${ico('merge')}Fusionner</a>`,
    outcome: text ? note('note merge-note', tone, icon, text) : '',
  }
}

function tokenNotice(token) {
  if (!token || !token.expires) return ''
  const date = new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${token.expires}T00:00:00Z`))
  if (!token.enabled)
    return note(
      'notice',
      'bad',
      'key',
      'Jeton GitHub expiré : la fusion est coupée.',
    )
  return token.expiresSoon
    ? note('notice', 'review', 'key', `Le jeton GitHub expire le ${date}`)
    : ''
}

/** What GitHub's list of pull requests suffers from, from the index: not
 * read at all for some projects (the engine then changes nothing of theirs),
 * or read without a token, at a slow pace. */
function githubNotice(github) {
  const unread = Array.isArray(github?.unread)
    ? github.unread.filter((label) => typeof label === 'string' && label)
    : []
  if (unread.length)
    return note(
      'notice',
      'bad',
      'hourglass',
      `GitHub ne répond pas pour ${unread.join(' et ')} : rien ne démarre pour l'instant.`,
    )
  const every = github?.every
  if (!Number.isInteger(every) || every <= 0) return ''
  const minutes = Math.max(1, Math.round(every / 60))
  return note(
    'notice',
    'review',
    'hourglass',
    `Sans jeton GitHub, la liste se met à jour toutes les ${minutes} min.`,
  )
}

/** The tile to the card's test page, when its pull request says how to test. */
function testTile(preview) {
  const count = testSteps(preview).length
  if (!count) return ''
  return linkTile('Tester', 'test', `/tester/${pathOf(preview)}`, {
    more: `${count} étape${count > 1 ? 's' : ''}`,
  })
}

// The looks a preview can take, from its project in the index (LOOKS): a short
// lowercase value and its label. None named: staging, production.
const DEFAULT_LOOKS = [
  { value: 'staging', label: 'Staging' },
  { value: 'production', label: 'Production' },
]
export function looksOf(project) {
  const looks = Array.isArray(project?.looks)
    ? project.looks.filter(
        (l) =>
          l &&
          typeof l.value === 'string' &&
          /^[a-z][a-z0-9-]{0,19}$/.test(l.value) &&
          typeof l.label === 'string' &&
          l.label.trim(),
      )
    : []
  return looks.length
    ? looks
        .slice(0, 4)
        .map((l) => ({ value: l.value, label: l.label.trim().slice(0, 20) }))
    : DEFAULT_LOOKS
}

// Each state's tag at the top of its card: a chip in one of the test card's
// colours (yellow = the owner's turn, green = ready, cyan = on its way, red =
// failed, grey = going), its icon, and always its word. The time left is in
// its own block (`waitBar`); until the engine timed some, images take about 6
// minutes and a start about one.
const BUILD_SECONDS = 360
const START_SECONDS = 60
const STATES = {
  building: ['wait', 'hourglass', 'Construction'],
  'build-failed': ['bad', 'cross', 'Échec des images'],
  starting: ['wait', 'play', 'Démarrage'],
  up: ['ready', 'check', 'Prête'],
  failed: ['bad', 'cross', 'Échec'],
  removing: ['gone', 'trash', 'Suppression'],
  idle: ['off', 'stop', 'Éteint'],
  asleep: ['off', 'stop', 'Éteint'],
  queued: ['off', 'hourglass', "En attente d'une place"],
  'no-image': ['off', 'cross', "Pas d'images pour ce commit"],
}
const TRANSITIONS = new Set(['building', 'starting', 'removing'])
// Off: a preview that sleeps, its data kept, or was never opened (`idle`).
// « Démarrer le serveur » starts it.
const OFF = new Set(['asleep', 'idle'])
// Not running: off, waiting for a place (`queued`), or without images for its
// commit (`no-image`).
const WITHOUT = new Set([...OFF, 'queued', 'no-image'])
/** Holds one of the server's places: its containers exist, or are coming. */
const holdsPlace = (preview) =>
  ['up', 'starting', 'failed'].includes(preview.state)
// The engine takes a request within seconds; one left this long unanswered
// (seconds) is over: the button comes back.
const ASK_LOST = 180
/** A start or a stop asked on the panel that the engine has not done yet. */
function askPending(preview, request) {
  if (!validAsk(request.preview)) return ''
  if (request.preview.want === 'on') {
    // Asked again after a failure: « Réessayer ».
    const again =
      preview.state === 'failed' &&
      request.preview.at * 1000 > Date.parse(preview.since ?? '')
    return (OFF.has(preview.state) || again) &&
      Date.now() / 1000 - request.preview.at < ASK_LOST
      ? 'on'
      : ''
  }
  if (!OFF.has(preview.state) && preview.state !== 'removing') return 'off'
  return ''
}
/** How long a preview stays awake (`sleepAfter`, seconds), in words. */
function awakeFor(index) {
  const minutes = Math.round((Number(index.sleepAfter) || 7200) / 60)
  return minutes % 60 ? `${minutes} min` : `${minutes / 60} h`
}
/** How long ago, in words. The same as `ago` in panel.js. */
export function ago(gone) {
  if (gone < 90) return "à l'instant"
  if (gone < 3600) return `il y a ${Math.round(gone / 60)} min`
  if (gone < 86_400) return `il y a ${Math.round(gone / 3600)} h`
  return `il y a ${Math.round(gone / 86_400)} j`
}

/** Words as they are looked for: no accents, no capitals. */
const plain = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
/** Whether a preview answers to what the owner looks for: every word is in its
 * title, its sentence, its number or its app's name. */
function matches(preview, label, query) {
  const text = plain(
    `${preview.title} ${preview.summary ?? ''} #${preview.number} ${label}`,
  )
  return plain(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

/** Seconds as a length: « 1 h 20 », « 12 min ». The same words as `lasts` in
 * panel.js. */
export function lasts(left) {
  const minutes = Math.max(1, Math.round(left / 60))
  const rest = minutes % 60
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, '0')}` : ''}`
}

// « Prolonger » shows when less than this is left (seconds).
const SOON_OFF = 3600
/** When a running preview turns itself off: `sleepAfter` after the last time
 * it was opened. « Prolonger » near the end: as if it was just opened. */
function sleepWords(preview, request, sleepAfter, now = Date.now()) {
  if (!validAsk(request.preview) || request.preview.want !== 'on') return ''
  const until = (request.preview.at + sleepAfter) * 1000
  const left = (until - now) / 1000
  if (left <= 0) return ''
  const longer =
    left < SOON_OFF
      ? ` <form method="post" action="/pr/${pathOf(preview)}" class="bar-form"><button name="preview" value="on" class="text-link">Prolonger</button></form>`
      : ''
  return `S'éteint dans <span data-until="${until}">${lasts(left)}</span>${longer}`
}

/** The places of the server: how many run, of how many, in cells. Twice in the
 * page, panel.css shows one: under the apps on a wide screen (`side`), one line
 * above the list on a phone. */
function places(index, previews, side = false) {
  const max = Number.isInteger(index.slots?.max) ? index.slots.max : 0
  if (max < 1 || max > 12) return ''
  const used = Math.min(previews.filter(holdsPlace).length, max)
  const auto = Number.isInteger(index.slots?.auto) ? index.slots.auto : max
  const cells = Array.from({ length: max }, (_, i) =>
    i < used ? '<i class="on"></i>' : '<i></i>',
  ).join('')
  const rule =
    index.slots.autoStart === 'none'
      ? `Un aperçu s'éteint seul ${awakeFor(index)} après ta dernière ouverture.`
      : `Jusqu'à ${auto} démarrent tout seuls, les suivants à ta demande.`
  const all =
    used > 1
      ? `<form method="post" action="/arreter"><button name="tout" value="1" class="btn small stop-all">${ico('stop')}Tout arrêter</button></form>`
      : ''
  return `<section class="places${side ? ' side' : ''}" aria-label="Places du serveur">
      <p><b>${used} ${used > 1 ? 'places prises' : 'place prise'} sur ${max}</b></p>
      <div class="meter" aria-hidden="true">${cells}</div>${all}
      ${side ? `<p class="places-rule">${rule}</p>` : ''}
    </section>`
}
const FAILURES = new Set(['failed', 'build-failed'])
/** Waiting for the owner's answer: its pull request is ready for review, and
 * its preview runs or can be opened. */
const awaitsOwner = (preview) =>
  preview.review === true &&
  (OFF.has(preview.state) || ['up', 'starting'].includes(preview.state))

const seconds = (value, otherwise) =>
  Number.isInteger(value) && value > 0 && value < 7200 ? value : otherwise
/** How long a start takes, in seconds: as the last ones did. */
const startTakes = (preview) => seconds(preview.takes, START_SECONDS)

/** What is on its way until « Ouvrir le site »: in words, since when and for
 * how many seconds. Null when nothing is. */
export function wait(preview, request = {}) {
  const asked = request.preview?.want === 'on' ? request.preview.at * 1000 : NaN
  if (askPending(preview, request) === 'on')
    return {
      word: 'Démarrage',
      since: asked,
      takes: startTakes(preview),
    }
  const since = Date.parse(preview.since ?? '')
  if (preview.state === 'building')
    return {
      word: 'Construction',
      since,
      takes: seconds(preview.buildTakes, BUILD_SECONDS) + startTakes(preview),
    }
  if (preview.state !== 'starting') return null
  return {
    word: 'Démarrage',
    // From the tap when it just came, so the time does not start over.
    since: since - asked > 0 && since - asked < 60_000 ? asked : since,
    takes: startTakes(preview),
  }
}

/** Seconds as the panel says them: « ~40 s », « ~4 min ». The same words as
 * `about` in panel.js, which counts down every second. */
export const about = (left) =>
  left > 90
    ? `~${Math.round(left / 60)} min`
    : `~${Math.max(5, Math.ceil(left / 5) * 5)} s`

/** The time left and its bar, moved every second by panel.js from `data-since`
 * and `data-takes` of the block that holds them (`waitData`). */
const isKnown = (on) => !Number.isNaN(on.since)
const waitData = (on) =>
  isKnown(on)
    ? ` data-since="${Math.round(on.since)}" data-takes="${on.takes}"`
    : ''
const waitGone = (on, now = Date.now()) =>
  isKnown(on) ? Math.max(0, (now - on.since) / 1000) : 0
const waitLeft = (on) =>
  waitGone(on) >= on.takes ? 'bientôt' : about(on.takes - waitGone(on))
const waitBar = (on) =>
  `<progress max="100" value="${Math.min(96, Math.round((waitGone(on) / on.takes) * 100))}" aria-label="${on.word}"></progress>`

// A start from nothing, step by step: the engine names the one it is at, and
// the site's line says it. A preview that only wakes up has none.
const STEPS = { build: 'Construction', images: 'Images', data: 'Données' }

const REASONS = {
  config: 'Les réglages Docker du projet ne sont pas valables.',
  refused: 'Refusé par les règles de sécurité des aperçus.',
  images: "Les images n'ont pas pu être téléchargées.",
  data: 'La préparation des données de démo a échoué.',
  start: "Les conteneurs n'ont pas démarré.",
  health: "Le serveur a démarré, mais le site n'a pas répondu.",
}
const RUN_LINK =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/
/** Why it failed, in a sentence; for its images, where GitHub says it. */
function failWords(preview) {
  if (preview.state === 'build-failed')
    return `La construction des images a échoué sur GitHub.${RUN_LINK.test(preview.run) ? ` <a class="text-link" ${leave(preview.run)}>Voir l'erreur</a>` : ''}`
  return Object.hasOwn(REASONS, preview.why)
    ? escape(REASONS[preview.why])
    : 'Échec'
}

/** A preview's state: its colour, its icon, its word. */
export function stateOf(preview) {
  if (preview.state === 'up') {
    const word = awaitsOwner(preview) ? 'À valider' : 'Prête'
    if (preview.updating) return ['wait', 'refresh', `${word} · mise à jour`]
    return awaitsOwner(preview)
      ? ['review', 'you', word]
      : ['ready', 'check', word]
  }
  if (OFF.has(preview.state) && awaitsOwner(preview))
    return ['review', 'you', 'À valider · éteint']
  return STATES[preview.state] ?? STATES.starting
}
/** On the card itself, for panel.js (did it change?) and panel.css (the colour
 * of the outline that says so). The group's title says it to the owner. */
const stateData = (preview) => {
  const [tone, , word] = stateOf(preview)
  return ` data-state="${escape(preview.state)}" data-tone="${tone}" data-word="${word}"`
}

/** Whether the page should refresh by itself: something is on its way. */
export const inTransition = (preview) =>
  TRANSITIONS.has(preview.state) ||
  (preview.state === 'up' && preview.updating === true)

// When the list next updates: the engine writes `checkedAt` when a
// sync ends and `checkEvery`, the timer's pause between two (generic:
// PREVIEW_SYNC_EVERY). The next one starts about checkEvery seconds later,
// plus the timer's random delay; the page refreshes itself just after it.
// The page says nothing of it while all goes well (its script follows the
// stream); only a list left unchecked for a while is told.
const RANDOM_DELAY = 5
const LATE_MINUTES = 10

/** The next check: `soon` (seconds left of `of`), `running` (due: a sync is
 * on, or about to be), `late` (none for LATE_MINUTES, `minutes` since the
 * last), or null when the index does not say. */
export function nextCheck(index, now = Date.now()) {
  const checked = Date.parse(index?.checkedAt ?? '')
  if (Number.isNaN(checked)) return null
  const every =
    Number.isInteger(index.checkEvery) &&
    index.checkEvery >= 5 &&
    index.checkEvery <= 3600
      ? index.checkEvery
      : 30
  const of = every + RANDOM_DELAY
  const left = Math.ceil((checked + of * 1000 - now) / 1000)
  if (left > 0) return { state: 'soon', seconds: Math.min(left, of), of }
  const minutes = Math.floor((now - checked) / 60000)
  if (minutes < LATE_MINUTES) return { state: 'running' }
  return { state: 'late', minutes }
}

/** Seconds before the page refreshes itself, for the next check. */
export function refreshAfter(next) {
  if (!next) return null
  if (next.state === 'soon') return next.seconds + 2
  return next.state === 'running' ? 10 : 60
}

/** In the top bar, shown by the script when the stream is lost: the page
 * may be out of date. */
const LOST = `<span class="lost" role="status" hidden>${ico('hourglass')}Hors ligne</span>`

/** Under the top bar only when late: how long since the last check, in a
 * sentence. */
const lateNotice = (next) =>
  next?.state === 'late'
    ? note(
        'notice late-note',
        'review',
        'hourglass',
        `La liste n'a pas été vérifiée depuis ${next.minutes} min.`,
      )
    : ''

/**
 * A preview's address as a link that leaves the panel. On an iPhone or iPad
 * the panel, once on the home screen, would open it in an in-app Safari view
 * (no tabs, no sign-in kept): `x-safari-https://` (iOS 17) opens Safari
 * itself. Elsewhere the address as is.
 */
export function outLink(href, userAgent = '') {
  return /\b(iPhone|iPad|iPod)\b/.test(String(userAgent)) &&
    /^https:\/\//.test(href)
    ? `x-safari-${href}`
    : href
}

/** The address of a link that leaves the panel, in a new tab: the panel stays
 * where it was. Only the web's: `x-safari-https://` and `exp://` open an app,
 * and would leave an empty tab behind. */
const leave = (href) =>
  `href="${escape(href)}"${/^https?:\/\//.test(href) ? ' target="_blank" rel="noopener"' : ''}`

/** « Ouvrir » on a preview that runs: through the panel, which notes the time
 * (it stays awake from there), then to the preview, or to one of its test
 * steps (`step`, from 1). */
const openLink = (preview, userAgent, step) =>
  outLink(
    `${ORIGIN}/ouvrir/${pathOf(preview)}${step ? `?etape=${step}` : ''}`,
    userAgent,
  )

/** A card's top line: its state, then its mark (the pull request's number and
 * the commit it runs, a link to the pull request; on « Tout », its app's logo
 * first), and alone at the end the three dots that open the rest (`more`). */
function cardTop(preview, more = '', pinned = false) {
  // Pinned, its group no longer says that it waits for the owner.
  const mine = pinned && awaitsOwner(preview)
  return `<header class="card-top">
      <h3 class="title">${escape(preview.title)}</h3>
      ${mine ? chip('review', 'you', 'À valider') : ''}${pinned ? `<span class="pinned" title="Épinglé">${ico('pin')}</span>` : ''}${more}
    </header>`
}

/** Its number, which leads to the pull request, and when it last changed. */
function cardMeta(preview, project) {
  const when =
    Number.isInteger(preview.updated) && preview.updated > 0
      ? `<span class="when" title="Dernière modification">, <span data-at="${preview.updated}">${ago(Date.now() / 1000 - preview.updated)}</span></span>`
      : ''
  return `<a class="meta" ${leave(preview.pullUrl)}>${project ? logo(project) : ''}<span>#${preview.number}${when}</span></a>`
}

/** Its sentence in the owner's words (the index's `summary`, from the pull
 * request body), then its number. */
function cardText(preview, project, withSummary = true) {
  const summary =
    withSummary && typeof preview.summary === 'string'
      ? preview.summary.trim().slice(0, 200)
      : ''
  // The site's first screen, taken by the engine.
  const image = /^[0-9a-f]{8}$/.test(preview.image ?? '')
    ? `<img class="shot" src="/images/${keyOf(preview)}.jpg?v=${preview.image}" alt="" width="56" height="70">`
    : ''
  return `<div class="card-text${image ? ' pictured' : ''}">
      ${summary ? `<p class="summary">${escape(summary)}</p>` : ''}
      ${cardMeta(preview, project)}
      ${image}
    </div>`
}

/** A button of a card's bar that asks one thing of the engine. `only`: its
 * icon alone, a square at the end of its row, named for a screen reader. */
const askButton = (preview, field, value, cls, inside, only = '') =>
  `<form method="post" action="/pr/${pathOf(preview)}" class="bar-form"><button name="${field}" value="${value}" class="btn${cls}"${only ? ` aria-label="${only}"` : ''}>${inside}</button></form>`

/** One thing of a preview, the site or its phone app: its name, its state in
 * words, and at its end what can be asked of it. `on`: on its way, its line
 * fills up at the bottom and says the time left. */
function thing(kind, name, [tone, icon], words, { on, acts = '' } = {}) {
  return `<div class="thing s-${tone}${on ? ' wait' : ''}" data-thing="${kind}"${on ? waitData(on) : ''}>
      <span class="chip">${ico(icon)}</span>
      <div class="what"><b>${name}</b><div class="says">${words}</div></div>
      ${acts ? `<div class="acts">${acts}</div>` : ''}${on ? waitBar(on) : ''}
    </div>`
}
const onWay = (word, on) =>
  `${word}, <span class="wait-left">${waitLeft(on)}</span>`

/** What starts the server; `last`: every place is taken, it asks first. */
const startButton = (preview, last) =>
  last
    ? `<a class="btn start" href="${cardLink(preview, 'lancer')}" aria-label="Démarrer le serveur">${ico('play')}Démarrer</a>`
    : askButton(
        preview,
        'preview',
        'on',
        ' start',
        `${ico('play')}Démarrer`,
        'Démarrer le serveur',
      )
const startAndOpen = (preview, userAgent) =>
  leave(outLink(`${ORIGIN}/lancer/${pathOf(preview)}`, userAgent))

/** The site's line: « Démarrer » while it is off, then « Ouvrir » and the red
 * square that stops it; what is on its way, or why it failed. */
function siteThing(preview, request, { userAgent, last, sleepAfter }) {
  const line = (look, words, more) => thing('site', 'Site', look, words, more)
  const ask = askPending(preview, request)
  const stop = (name) =>
    askButton(preview, 'preview', 'off', ' second', ico('stop'), name)
  const stopServer = stop('Arrêter le serveur')
  if (ask === 'off') return line(['wait', 'hourglass'], 'Arrêt…')
  const on = wait(preview, request)
  if (ask === 'on')
    return line(['wait', 'play'], onWay('Démarrage', on), { on })
  if (on)
    return line(
      ['wait', preview.state === 'building' ? 'hourglass' : 'play'],
      onWay(
        preview.state === 'building'
          ? STEPS.build
          : (STEPS[preview.step] ?? on.word),
        on,
      ),
      { on, acts: stopServer },
    )
  if (preview.state === 'up')
    return line(
      preview.updating ? ['wait', 'refresh'] : ['ready', 'check'],
      preview.updating
        ? 'Mise à jour…'
        : sleepWords(preview, request, sleepAfter) || 'En marche',
      {
        acts: `<a class="btn primary open" ${leave(openLink(preview, userAgent))} aria-label="Ouvrir le site">Ouvrir ${ico('open')}</a>${stopServer}`,
      },
    )
  if (FAILURES.has(preview.state))
    return line(['bad', 'cross'], failWords(preview), {
      acts:
        (preview.state === 'failed'
          ? askButton(
              preview,
              'preview',
              'on',
              ' start',
              `${ico('refresh')}Réessayer`,
            )
          : '') +
        `<a class="btn" ${leave(fixLink(preview))}>${ico('fix')}Corriger</a>${stopServer}`,
    })
  if (OFF.has(preview.state))
    return line(['off', 'stop'], 'Éteint', {
      acts:
        startButton(preview, last) +
        (last
          ? ''
          : `<a class="btn second" ${startAndOpen(preview, userAgent)} aria-label="Démarrer, puis ouvrir le site" title="Démarrer, puis ouvrir le site">${ico('open')}</a>`),
    })
  if (preview.state === 'queued')
    return line(['off', 'hourglass'], "En attente d'une place", {
      acts: stop("Retirer de l'attente"),
    })
  return line(['off', 'cross'], "Pas d'images pour ce commit", {
    acts: stopServer,
  })
}

/** The phone app's line, for a project that has one: « Créer », then « Ouvrir »
 * on a phone or its code to scan on a computer, whose browser cannot open Expo
 * Go (panel.css shows one of the two), and the bin that removes it. `canAsk`:
 * the token works. */
function expoThing(preview, request, canAsk) {
  const app = expoState(preview, request)
  if (!app) return ''
  const line = (look, words, more) =>
    thing('expo', 'App Expo', look, words, more)
  if (app.state === 'cutting') return line(['wait', 'trash'], 'Suppression…')
  const on = app.state === 'building' && {
    word: 'Création',
    since: Date.parse(app.since ?? ''),
    takes: EXPO_MINUTES * 60,
  }
  if (!expoUrl(app)) {
    if (on) return line(['wait', 'hourglass'], onWay('Création', on), { on })
    const failed = app.state === 'failed'
    const words = failed ? "N'a pas pu être publiée" : 'Pas encore créée'
    return line(
      failed ? ['bad', 'cross'] : ['off', 'phone'],
      canAsk ? words : `${words}. Jeton GitHub à renouveler`,
      {
        acts:
          canAsk &&
          askButton(
            preview,
            'expo',
            'publish',
            ' start',
            failed ? `${ico('refresh')}Réessayer` : `${ico('plus')}Créer`,
            failed ? "Réessayer l'app Expo" : "Créer l'app Expo",
          ),
      },
    )
  }
  const acts =
    `<a class="btn primary expo-open" href="${escape(app.url)}" aria-label="Ouvrir l'app">Ouvrir ${ico('open')}</a>` +
    `<a class="btn primary expo-scan" href="${escape(app.qr)}" target="_blank" rel="noreferrer">${ico('qr')}Code QR</a>` +
    (canAsk
      ? askButton(
          preview,
          'expo',
          'cut',
          ' second',
          ico('trash'),
          "Supprimer l'app Expo",
        )
      : '')
  // The version that is there stays open to all while a newer one comes.
  if (on) return line(['ready', 'check'], onWay('Mise à jour', on), { on, acts })
  if (app.state === 'failed')
    return line(['bad', 'cross'], "La mise à jour n'a pas pu être publiée", {
      acts,
    })
  if (app.needsPreview && preview.state !== 'up')
    return line(['off', 'phone'], "Démarre d'abord le site", { acts })
  return line(['ready', 'check'], 'Prête', { acts })
}

/** A card's bar: a line for its site, one for its phone app, and « Fusionner »
 * (`slot`) when it is to validate. */
function cardBar(preview, request, options) {
  return `<div class="card-bar">
      ${siteThing(preview, request, options)}
      ${expoThing(preview, request, options.canAsk)}
      ${options.slot ?? ''}
    </div>`
}

/** Whether a preview that is off fits on one line: its title, « Démarrer » and
 * the dots. One with a phone app, there or on its way, keeps its two lines. */
function isFlat(preview, request) {
  if (!OFF.has(preview.state) || awaitsOwner(preview)) return false
  if (askPending(preview, request)) return false
  const app = expoState(preview, request)
  return !app || (!expoUrl(app) && ['none', 'cut'].includes(app.state))
}

/** A preview that does not run (off, building, starting, failed, being
 * removed): its state, number and title; minutes gone while it builds, a way
 * out when it failed. */
function waitingCard(
  preview,
  project,
  request,
  {
    confirmStart,
    confirmMerge,
    last,
    openSettings,
    mergeEnabled,
    userAgent,
    sleepAfter,
  },
) {
  const off = OFF.has(preview.state)
  // Asleep, it can still be merged as it was tested.
  const decision =
    off && preview.sha
      ? review(preview, request, { confirmMerge, mergeEnabled })
      : { slot: '' }
  const action = `/pr/${pathOf(preview)}`
  const removing = preview.state === 'removing'
  const open = openSettings && !removing
  const flat = isFlat(preview, request)
  let bar = ''
  if (decision.confirm) bar = decision.confirm
  else if (off && confirmStart && last) {
    // Every place taken: starting this one puts another back in the queue.
    bar = `<form method="post" action="${action}" class="card-bar asking">
      <p>Toutes les places sont prises. Démarrer celui-ci met en attente « ${escape(last.title)} » (#${last.number}).</p>
      <a class="btn" href="${cardLink(preview)}">Annuler</a><button name="preview" value="on" class="btn primary">${ico('play')}Démarrer</button>
    </form>`
  } else if (flat)
    bar = `<div class="card-bar">${startButton(preview, last)}</div>`
  else if (!removing)
    bar = cardBar(preview, request, {
      userAgent,
      last,
      sleepAfter,
      canAsk: mergeEnabled,
      slot: decision.slot,
    })
  const more = removing ? '' : moreLink(preview, open)
  return `
  <article class="card${removing ? ' gone' : ''}${flat ? ' flat' : ''}${open ? ' open' : ''}" id="${keyOf(preview)}"${stateData(preview)} tabindex="-1">
    <div class="card-main">
    ${cardTop(preview, flat ? '' : more, request.pin === true)}
    ${cardText(preview, project, awaitsOwner(preview))}
    ${decision.outcome ?? ''}
    </div>
    ${bar}
    ${flat ? more : ''}
    ${
      open
        ? `<section class="settings" aria-label="Actions et réglages">
      ${flat ? offTiles(preview, request, { userAgent, last, canAsk: mergeEnabled }) : expoTiles(preview, request, mergeEnabled)}
      ${pinTile(preview, request)}
      ${linkTile('Voir sur GitHub', 'open', preview.pullUrl)}
    </section>`
        : ''
    }
  </article>`
}

// Publishing the phone app takes about 3 minutes on GitHub.
const EXPO_MINUTES = 3
/** Where the phone app is, with what was just asked and not sent yet. */
function expoState(preview, request) {
  const app = expoApp(preview)
  if (!app) return null
  const { expo } = request
  if (expo && validId(expo.id) && expo.id !== app.asked)
    return {
      ...app,
      state: expo.do === 'cut' ? 'cutting' : 'building',
      since: '',
    }
  return app
}
const expoBusy = (app) => app?.state === 'building' || app?.state === 'cutting'

const expoUrl = (app) => (app.state === 'cutting' ? '' : app.url)

/** One action or setting, in its own tile: its name, its control at its end.
 * `form` makes the tile a form posting to that address. */
const tile = (name, control, { form = '', cls = '' } = {}) => {
  const inside = `<h4>${name}</h4><div class="tile-ctl">${control}</div>`
  return form
    ? `<form method="post" action="${form}" class="tile${cls}">${inside}</form>`
    : `<div class="tile${cls}">${inside}</div>`
}

/** A tile that opens something, or posts one value: the tile's words are the
 * button's, which holds its icon alone. `more` is a detail in grey. */
const named = (name, more) =>
  more ? `${name} <span class="tile-why">${more}</span>` : name
const linkTile = (name, icon, href, { more, cls } = {}) =>
  tile(
    named(name, more),
    `<a class="btn small only" ${leave(href)} aria-label="${name}">${ico(icon)}</a>`,
    { cls },
  )
const askTile = (preview, field, value, name, icon, more) =>
  tile(
    named(name, more),
    `<button name="${field}" value="${value}" class="btn small only" aria-label="${name}">${ico(icon)}</button>`,
    { form: `/pr/${pathOf(preview)}` },
  )
/** Keeps a card on top of the list, whatever its state. */
const pinTile = (preview, request) =>
  request.pin === true
    ? askTile(preview, 'pin', 'off', 'Ne plus épingler', 'pin')
    : askTile(preview, 'pin', 'on', 'Épingler en haut', 'pin')

/** Behind the dots: publish the phone app again when it has one (« en
 * retard »: the pull request moved since), or why it cannot be asked. */
function expoTiles(preview, request, canAsk) {
  const app = expoState(preview, request)
  if (!app || !expoUrl(app) || expoBusy(app)) return ''
  if (!canAsk)
    return tile(
      'App Expo',
      '<span class="tile-why">Jeton GitHub à renouveler</span>',
      { cls: ' double' },
    )
  return askTile(
    preview,
    'expo',
    'publish',
    'Régénérer Expo',
    'refresh',
    app.behind ? 'en retard' : '',
  )
}

/** Behind the dots of a preview on one line: what its line leaves out. */
function offTiles(preview, request, { userAgent, last, canAsk }) {
  const open = last
    ? ''
    : tile(
        'Démarrer, puis ouvrir',
        `<a class="btn small only" ${startAndOpen(preview, userAgent)} aria-label="Démarrer, puis ouvrir le site">${ico('open')}</a>`,
      )
  if (!expoState(preview, request)) return open
  return (
    open +
    (canAsk
      ? askTile(preview, 'expo', 'publish', "Créer l'app Expo", 'plus')
      : tile(
          'App Expo',
          '<span class="tile-why">Jeton GitHub à renouveler</span>',
          { cls: ' double' },
        ))
  )
}

/** The three dots at the end of a card's top line: they open the rest of it. */
const moreLink = (preview, open) =>
  `<a class="btn plus" href="${cardLink(preview, open ? '' : 'reglages')}" aria-expanded="${open}" aria-label="Plus d'actions">${ico('more')}</a>`

/** The rest of a card, open: one tile each. What it can do first (`actions`),
 * then its settings: the demo sign-in, fresh demo data (confirmed first, in
 * its tile), the phone app (`expo`), and the look when its project offers
 * several: one alone is not a setting. */
function settings(
  preview,
  { action, looks, chosen, auto, confirmReset, actions, expo },
) {
  const choices = looks
    .map(
      (l) =>
        `<button name="look" value="${escape(l.value)}" aria-pressed="${l === chosen}">${escape(l.label)}</button>`,
    )
    .join('')
  const look =
    chosen && looks.length > 1
      ? tile('Apparence', `<div class="seg">${choices}</div>`, {
          form: action,
          cls: ' double',
        })
      : ''
  const signIn = tile(
    'Connexion démo',
    `<button name="autoSignIn" value="${auto ? 'off' : 'on'}" class="switch" aria-pressed="${auto}" aria-label="Connexion automatique au compte démo"><span></span></button>`,
    { form: action },
  )
  const data = confirmReset
    ? tile(
        'Effacer et recharger la démo&nbsp;?',
        `<a class="btn small" href="${cardLink(preview, 'reglages')}">Annuler</a><button name="reset" value="confirm" class="btn small danger">Effacer</button>`,
        { form: action, cls: ' double' },
      )
    : linkTile('Recharger la démo', 'refresh', cardLink(preview, 'reset'))
  return `<section class="settings" aria-label="Actions et réglages">
      ${actions}
      ${signIn}
      ${data}
      ${expo}
      ${look}
    </section>`
}

// A card whose server runs: what it is on top (.card-main), the three dots at
// the end of its first line, then its bar (.card-bar): the server's row, the
// phone app's, and « Fusionner » when it is to validate. Behind the dots, under
// the bar, one tile each: how to test, fix, then the settings. The tiles open
// through the address (?reglages=), like a confirmation, so they also work
// without the script.
function card(
  preview,
  request,
  {
    project,
    openSettings,
    confirmReset,
    confirmMerge,
    mergeEnabled,
    looks,
    userAgent,
    confirmStart,
    last,
    sleepAfter,
  },
) {
  if (preview.state !== 'up')
    return waitingCard(preview, project, request, {
      confirmStart,
      confirmMerge,
      last,
      openSettings,
      mergeEnabled,
      userAgent,
      sleepAfter,
    })
  // A look asked before that is no longer offered: the running one.
  const look = looks.some((l) => l.value === request.look)
    ? request.look
    : preview.look
  const auto = request.autoSignIn ?? preview.autoSignIn
  const busy = pending(preview, request, looks)
  const chosen = looks.find((l) => l.value === look)
  const open = openSettings || confirmReset
  const decision = review(preview, request, { confirmMerge, mergeEnabled })
  return `
  <article class="card${open ? ' open' : ''}" id="${keyOf(preview)}"${stateData(preview)} tabindex="-1">
    <div class="card-main">
    ${cardTop(preview, moreLink(preview, open), request.pin === true)}
    ${cardText(preview, project)}
    ${decision.outcome ?? ''}
    ${busy ? `<p class="pending"><span class="work" aria-hidden="true"><span></span></span>Application en cours…</p>` : ''}
    </div>
    ${
      decision.confirm ??
      cardBar(preview, request, {
        userAgent,
        sleepAfter,
        canAsk: mergeEnabled,
        slot: decision.slot,
      })
    }
    ${
      open
        ? settings(preview, {
            action: `/pr/${pathOf(preview)}`,
            looks,
            chosen,
            auto,
            confirmReset,
            actions: [
              testTile(preview),
              linkTile('Corriger', 'fix', fixLink(preview)),
              pinTile(preview, request),
            ].join(''),
            expo: expoTiles(preview, request, mergeEnabled),
          })
        : ''
    }
  </article>`
}

/** /attendre/<project>/<n>: the tab of « Démarrer, puis ouvrir ». It says what
 * is left, and becomes the site when it answers (`data-go`, followed by
 * panel.js; a button without it). */
export async function renderWaitPage(project, n, userAgent = '') {
  const index = await readIndex()
  const preview = findPreview(index, project, n)
  if (!preview) return null
  const request = await readRequest(preview)
  const ready = preview.state === 'up' && !askPending(preview, request)
  return `<!doctype html>
<html lang="fr" data-build="${BUILD}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<noscript><meta http-equiv="refresh" content="5"></noscript>
<title>${escape(preview.title)}</title>
${HEAD_ICONS}
<link rel="stylesheet" href="/panel.css">
<script src="/panel.js" defer></script>
</head>
<body>
<div class="shell page waiting">
  <header class="top">
    <a class="back" href="${cardLink(preview)}" aria-label="Retour">${ico('back')}</a>
    <h1 class="wordmark">${ready ? 'Ça y est' : 'Ça arrive'}</h1>
    ${LOST}
  </header>
  <main class="list">
    <article class="card" id="${keyOf(preview)}"${stateData(preview)}${ready ? ` data-go="/ouvrir/${pathOf(preview)}"` : ''}>
      <div class="card-main">
        ${cardTop(preview)}
        ${cardText(preview)}
      </div>
      <div class="card-bar">${siteThing(preview, request, { userAgent, last: null, sleepAfter: Number(index.sleepAfter) || 7200 })}</div>
    </article>
    <p class="summary">Cette page devient le site dès qu'il répond.</p>
  </main>
  <div class="floor"></div>
</div>
</body>
</html>`
}

/** What is on its way, at the bottom of every list: panel.js hides the one
 * whose card is on the screen, and a touch leads to its card. */
function soonBar(rows) {
  const coming = rows
    .map(({ preview, request }) => ({ preview, on: wait(preview, request) }))
    .filter(({ on }) => on)
  return `<div class="soons">${coming
    .slice(0, 3)
    .map(
      ({ preview, on }) =>
        `<a class="soon wait" href="${cardLink(preview)}" data-card="${keyOf(preview)}"${waitData(on)}>${waitBar(on)}<span>${escape(preview.title)}</span><b class="wait-left">${waitLeft(on)}</b></a>`,
    )
    .join('')}</div>`
}

/** /tester/<project>/<n>: the steps of one preview, big and numbered, for the phone. */
export async function renderTestPage(project, n, userAgent = '') {
  const index = await readIndex()
  const preview = findPreview(index, project, n)
  if (!preview) return null
  const list = testSteps(preview)
  const items = list.map(
    (step, i) => `
    <li class="step">
      <label class="step-tick"><input type="checkbox" data-step="${i}" aria-label="Étape ${i + 1} testée"><span class="step-num">${i + 1}</span>${ico('check')}</label>
      <div class="step-body">
        <p class="step-do">${escape(step.action)}</p>
        ${step.expect ? `<p class="step-see">${ico('check')}<span>${escape(step.expect)}</span></p>` : ''}
      </div>
      ${step.path ? `<a class="step-go" ${leave(openLink(preview, userAgent, i + 1))} aria-label="Ouvrir ${escape(step.path)} sur l'aperçu">${ico('open')}</a>` : ''}
    </li>`,
  )
  const canMerge =
    preview.review &&
    preview.state === 'up' &&
    preview.sha &&
    index.mergeToken?.enabled === true
  const owner = projectsOf(index).find((p) => p.name === preview.project)
  const app = expoApp(preview)
  return `<!doctype html>
<html lang="fr" data-build="${BUILD}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Tester ${escape(preview.label)} · Aperçus</title>
${HEAD_ICONS}
<link rel="stylesheet" href="/panel.css">
<script src="/panel.js" defer></script>
</head>
<body>
<div class="shell page">
  <header class="top">
    <a class="back" href="${cardLink(preview)}" aria-label="Retour">${ico('back')}</a>
    <h1 class="wordmark">Tester</h1>
    <span class="ticked" data-ticks="${keyOf(preview)}:${escape(preview.version)}" role="status" hidden></span>
    <a class="meta" ${leave(preview.pullUrl)}>${owner ? logo(owner) : ''}#${preview.number}</a>
  </header>
  <main class="list">
    <p class="summary">${escape(preview.title)}</p>
    ${
      items.length
        ? `<ol class="steps">${items.join('')}</ol>`
        : empty(
            "Pas d'étapes",
            "La pull request n'a pas de section « À tester ».",
          )
    }
    <div class="dock"><div class="row ${canMerge ? 'lead' : 'one'}">
      <a class="btn primary" ${leave(openLink(preview, userAgent))}>Ouvrir l'aperçu ${ico('open')}</a>
      ${canMerge ? `<a class="btn merge" href="${cardLink(preview, 'merge')}">${ico('merge')}Fusionner</a>` : ''}
    </div>${app?.url && !['cutting', 'cut'].includes(app.state) ? `<a class="btn dock-expo expo-open" href="${escape(app.url)}">${ico('phone')}Ouvrir dans Expo</a>` : ''}</div>
  </main>
</div>
</body>
</html>`
}

/** The projects of the index, in its order, each with its looks, its logo
 * and its previews. */
export function projectsOf(index) {
  const projects = Array.isArray(index.projects) ? index.projects : []
  return projects
    .filter((p) => p && validProject(p.name))
    .map((p) => ({
      name: p.name,
      label: String(p.label || p.name).slice(0, 30),
      logo: LOGO_TYPES[logoExtension(p)]
        ? p.logo + (/^[0-9a-f]{8}$/.test(p.logoHash) ? `?v=${p.logoHash}` : '')
        : '',
      looks: looksOf(p),
      previews: index.previews.filter((preview) => preview.project === p.name),
    }))
}

// A project's logo: the file the engine copied to public/logos/, named after
// the project. Served as an image only.
const LOGO_TYPES = { svg: 'image/svg+xml', png: 'image/png' }
const logoExtension = (project) =>
  typeof project.logo === 'string' &&
  project.logo.startsWith(`${project.name}.`)
    ? project.logo.slice(project.name.length + 1)
    : ''

/** Its logo, or its first letter when it has none. */
const logo = (project) =>
  project.logo
    ? `<img class="logo" src="/logos/${escape(project.logo)}" alt="" width="32" height="32">`
    : `<span class="logo letter" aria-hidden="true">${escape(project.label.slice(0, 1).toUpperCase())}</span>`

/** One tab of the apps: its picture, its name and its count: the previews
 * waiting for the owner, in yellow, or else those that run; none, no count. */
function appTab({ href, picture, label, previews, current }) {
  const review = previews.filter(awaitsOwner).length
  // Those that run or are on their way; the pull requests without one don't count.
  const total = previews.filter((p) => !WITHOUT.has(p.state)).length
  const count = review
    ? `<span class="count attn" aria-label="${review} à valider">${review}</span>`
    : total
      ? `<span class="count" aria-label="${total} aperçu${total > 1 ? 's' : ''}">${total}</span>`
      : ''
  return `<a class="app-tab" href="${href}"${current ? ' aria-current="page"' : ''}>
      ${picture}
      <span class="app-name">${escape(label)}</span>
      ${count}
    </a>`
}

/** The choice of the app, on every page: « Tout » first, then one tab per
 * project. `current` is a project's name, or '' for « Tout ». */
function appTabs(projects, previews, current, slots) {
  const tabs = [
    appTab({
      href: '/',
      picture: `<span class="logo letter" aria-hidden="true">${ico('all')}</span>`,
      label: 'Tout',
      previews,
      current: current === '',
    }),
    ...projects.map((project) =>
      appTab({
        href: `/app/${project.name}`,
        picture: logo(project),
        label: project.label,
        previews: project.previews,
        current: current === project.name,
      }),
    ),
  ]
  return `<nav class="apps" aria-label="Apps">${tabs.join('')}${slots}</nav>`
}

/** Nothing to show: the test card without its colours, and how to fill it. */
const empty = (title, text) =>
  `<div class="empty"><div class="no-signal" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
    <p><b>${escape(title)}</b>${escape(text)}</p></div>`

// The list, sorted by what it asks of the owner; the index's order (`visuel`
// first) is kept inside each group.
const GROUPS = [
  ['À valider', awaitsOwner],
  ['En marche', (p) => ['up', 'starting'].includes(p.state) && !awaitsOwner(p)],
  ['En préparation', (p) => p.state === 'building'],
  ['En échec', (p) => FAILURES.has(p.state)],
  ['En cours de suppression', (p) => p.state === 'removing'],
  ['En attente', (p) => p.state === 'queued' || p.state === 'no-image'],
  ['Éteints', (p) => OFF.has(p.state) && !awaitsOwner(p)],
]

// How many of those that are off show before « Voir les autres ».
const OFF_SHOWN = 5
/** Those that are off: the latest to change or to be stopped first, and the
 * first five only, unless the whole list is asked (`?tous`). One whose tiles or
 * question are open is always there. */
function foldOff(rows, url) {
  const latest = (r) =>
    Math.max(
      Number(r.preview.updated) || 0,
      validAsk(r.request.preview) ? r.request.preview.at : 0,
    )
  const sorted = [...rows].sort((a, b) => latest(b) - latest(a))
  if (url.searchParams.has('tous')) return { shown: sorted, more: 0, all: true }
  const open = (r) =>
    ['reglages', 'lancer', 'merge', 'reset'].some(
      (ask) => url.searchParams.get(ask) === keyOf(r.preview),
    )
  const shown = sorted.filter((r, i) => i < OFF_SHOWN || open(r))
  return { shown, more: sorted.length - shown.length, all: false }
}
const foldLink = (path, { shown, more, all }) =>
  more
    ? `<a class="btn fold" href="${path}?tous=1" data-plain>Voir ${more > 1 ? `les ${more} autres` : "l'autre"}</a>`
    : all && shown.length > OFF_SHOWN
      ? `<a class="btn fold" href="${path}" data-plain>Replier</a>`
      : ''

/** One page of the panel: the top bar, the apps, then the list. Its script
 * keeps it up to date; without it, it reloads itself after the next check. */
function layout({
  title,
  index,
  refresh,
  tabs,
  body,
  path,
  query,
  soon,
  bell,
}) {
  const next = nextCheck(index)
  const after = Math.min(refresh, refreshAfter(next) ?? Infinity)
  return `<!doctype html>
<html lang="fr" data-build="${BUILD}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
${Number.isFinite(after) ? `<noscript><meta http-equiv="refresh" content="${after}"></noscript>` : ''}
<title>${escape(title)}</title>
${HEAD_ICONS}
<link rel="stylesheet" href="/panel.css">
<script src="/panel.js" defer></script>
</head>
<body>
<div class="shell">
  <header class="top">
    <a class="brand" href="/"><img class="mire" src="${ICON_URL}" alt="" width="28" height="28"><h1 class="wordmark">${escape(APP_NAME)}</h1></a>
    ${LOST}
    <form class="search" role="search" action="${path}">${ico('search')}<input type="search" name="q" value="${escape(query)}" maxlength="60" placeholder="Chercher" aria-label="Chercher un aperçu" autocomplete="off" enterkeyhint="search"></form>
    ${bell}
    <button class="keys-help" aria-label="Raccourcis clavier" title="Raccourcis clavier" hidden>?</button>
  </header>
  ${tabs}
  <main class="list">
    ${lateNotice(next)}
    ${tokenNotice(index.mergeToken)}
    ${githubNotice(index.github)}
    ${body}
  </main>
  <div class="floor">${soon}</div>
</div>
</body>
</html>`
}

/**
 * The list of the previews: every project's on « / » (`name` empty, each
 * card then shows its app's logo), or one project's on /app/<project>. Null
 * for an unknown project.
 */
export async function renderList(name, url, userAgent = '') {
  const index = await readIndex()
  const projects = projectsOf(index)
  const project = projects.find((p) => p.name === name)
  if (name && !project) return null
  const shown = project ? [project] : projects
  const path = project ? `/app/${project.name}` : '/'
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 60)
  // In the index's order, each with its project and what was asked of it.
  const every = await Promise.all(
    index.previews
      .map((preview) => ({
        preview,
        owner: projects.find((p) => p.name === preview.project),
      }))
      .filter((row) => row.owner)
      .map(async (row) => ({
        ...row,
        request: await readRequest(row.preview),
      })),
  )
  const rows = every.filter(
    (row) =>
      shown.includes(row.owner) &&
      (!query || matches(row.preview, row.owner.label, query)),
  )
  const busy = rows.some(
    (r) =>
      pending(r.preview, r.request, r.owner.looks) ||
      askPending(r.preview, r.request) ||
      expoBusy(expoState(r.preview, r.request)),
  )
  // Every place taken: the preview the next start puts back in the queue.
  const last =
    index.slots?.last &&
    findPreview(
      index,
      index.slots.last.project,
      String(index.slots.last.number),
    )
  const asked = (what, preview) => url.searchParams.get(what) === keyOf(preview)
  const pinned = (r) => r.request.pin === true && r.preview.state !== 'removing'
  const groups = [['Épinglés'], ...GROUPS].map(([label, test]) => {
    const mine = rows.filter((r) =>
      test ? test(r.preview) && !pinned(r) : pinned(r),
    )
    const fold = label === 'Éteints' && !query && foldOff(mine, url)
    const cards = (fold ? fold.shown : mine).map((r) =>
        card(r.preview, r.request, {
          project: project ? null : r.owner,
          openSettings: asked('reglages', r.preview),
          confirmReset: asked('reset', r.preview),
          confirmMerge: asked('merge', r.preview),
          mergeEnabled: index.mergeToken?.enabled === true,
          looks: r.owner.looks,
          userAgent,
          confirmStart: asked('lancer', r.preview),
          last: last || null,
          sleepAfter: Number(index.sleepAfter) || 7200,
        }),
      )
    return cards.length
      ? `<h2 class="label">${label} <span>${mine.length}</span></h2>${cards.join('')}${fold ? foldLink(path, fold) : ''}`
      : ''
  }).join('')
  const known = index.previews.filter((p) =>
    projects.some((o) => o.name === p.project),
  )
  return layout({
    title: project ? `${project.label} · ${APP_NAME}` : APP_NAME,
    index,
    refresh: busy
      ? 5
      : rows.some((r) => inTransition(r.preview))
        ? 15
        : Infinity,
    tabs: appTabs(
      projects,
      known,
      project ? project.name : '',
      places(index, known, true),
    ),
    path,
    query,
    soon: soonBar(every),
    bell: bellButton(await readPush()),
    body:
      (query && (groups || empty(`Rien pour « ${query} »`, 'Cherche un mot du titre, ou un numéro.'))) ||
      (groups &&
        places(index, known) + groups) ||
      (project
        ? empty(
            `Aucun aperçu pour ${project.label}`,
            'Une pull request ouverte apparaît ici.',
          )
        : projects.length
          ? empty(
              'Aucun aperçu',
              'Une pull request ouverte sur une de tes apps apparaît ici.',
            )
          : empty('Aucune app', 'Un projet se déclare dans projects/.')),
  })
}

// icon.svg drawn at 180 × 180, 64 colours (iOS rounds the corners itself).
const ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAMAAAAKE/YAAAAAq1BMVEXs6eDowi7T09Dbzp3GvJM1s8KurKbOrCpIplqvnaNdm31XmmOkmJmVk4xekHdOi1tsa2ZdXFk6o7VBmFdAlFA8i1IiWF21UqCjVJlTUk43UqkhVVofU1nWQjq+PDSrQWCfQFxvN2NcQm5HRoVFOm1ETGM/QYhEK2U6KngtTLAvI1MkN3YeK1MdNzkYKy0qKigqJFIqIU4hIR4bGxocFxoYGBYVFRQUFBQUFBOLxk3SAAABEklEQVR42u3SR1OCMRSG0SD2igXsDQVsgIoC//+Xuc3mnfl2zDjn2WfuuUlKSbVbqd2N1Ol2aO88dX+bGr6mCjQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDT0StFrqfWt1OFJqnsWOrpIPdylnq5SJa7zPk89xmv7SUcm8XF6ccxm/gXQ0NDQ0NDQ0ND/Ef2RGhyk9neq+qOqt6/Q5811aPxd9busuuykSlz0uDTq+aVRizRmNq2azRsFDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDb0q9B/2yyxUbrr11gAAAABJRU5ErkJggg==',
  'base64',
)

// The icon's address carries its hash: browsers keep a tab icon for days, so a
// new drawing needs a new address to show up.
const ICON_URL = `/apple-touch-icon.png?v=${createHash('sha256').update(ICON_PNG).digest('hex').slice(0, 8)}`

// The page as a home-screen app: name, icon, full screen, the page's colours.
const HEAD_ICONS = `<link rel="icon" type="image/png" href="${ICON_URL}">
<link rel="apple-touch-icon" href="${ICON_URL}">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="${escape(APP_NAME)}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#ece9e0" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#151514" media="(prefers-color-scheme: dark)">`

const MANIFEST = JSON.stringify({
  name: APP_NAME,
  short_name: APP_NAME,
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ece9e0',
  theme_color: '#ece9e0',
  icons: [{ src: ICON_URL, sizes: '180x180', type: 'image/png' }],
})

// ---- « Te prévenir »: a notification when a preview is ready or failed ----
//
// The engine holds the key and sends (lib/push.py), without any content; the
// device then asks /nouvelle.json for the words. Here: the key's public half
// on the bell, and one file per device, requests/push-<hash>.json.

// The browsers' own push services only (lib/push.py checks it again).
const PUSH_ENDPOINT =
  /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]{1,40}\.push\.apple\.com|[a-z0-9-]{1,40}\.notify\.windows\.com)\/[A-Za-z0-9_\-./:=%?&~+]{1,900}$/
const MAX_DEVICES = 20
const deviceFile = (endpoint) =>
  `push-${createHash('sha256').update(endpoint).digest('hex').slice(0, 24)}.json`

/** The key's public half, and the last start that ended. */
async function readPush() {
  try {
    const push = JSON.parse(
      await readFile(join(PUBLIC_DIR, 'push.json'), 'utf8'),
    )
    return /^[A-Za-z0-9_-]{87}$/.test(push.key) ? push : null
  } catch {
    return null
  }
}

// Shown by panel.js, where the browser can be told.
const bellButton = (push) =>
  push
    ? `<button class="bell" data-key="${push.key}" aria-pressed="false" aria-label="Me prévenir quand un site est prêt" title="Me prévenir quand un site est prêt" hidden>${ico('bell')}</button>`
    : ''

/** What the notification says. */
async function news() {
  const last = (await readPush())?.last
  const preview =
    last &&
    findPreview(await readIndex(), String(last.project), String(last.number))
  if (!preview || !['up', 'failed'].includes(last.state))
    return { title: APP_NAME, body: 'Un aperçu a changé.', url: '/', tag: 'x' }
  const ready = last.state === 'up'
  return {
    title: ready ? 'Ton site est prêt' : 'Le démarrage a échoué',
    body: String(preview.title).slice(0, 120),
    url: ready ? `/ouvrir/${pathOf(preview)}` : cardLink(preview),
    tag: keyOf(preview),
  }
}

/** A device to tell, or no longer. Null when its address is not one. */
async function setDevice(form) {
  const endpoint = form.get('endpoint') ?? ''
  if (!PUSH_ENDPOINT.test(endpoint)) return 400
  const file = join(REQUESTS_DIR, deviceFile(endpoint))
  if (form.get('do') === 'off') {
    await rm(file, { force: true })
    return 204
  }
  const devices = (await readdir(REQUESTS_DIR)).filter((name) =>
    /^push-[0-9a-f]{24}\.json$/.test(name),
  )
  // Said again at each visit: written once.
  if (devices.includes(deviceFile(endpoint))) return 204
  if (devices.length >= MAX_DEVICES) return 409
  await writeFile(`${file}.tmp`, JSON.stringify({ endpoint }), { mode: 0o640 })
  await rename(`${file}.tmp`, file)
  return 204
}

// The service worker: notifications only, it keeps no page.
const WORKER = `addEventListener('install', () => skipWaiting())
addEventListener('activate', (event) => event.waitUntil(clients.claim()))
addEventListener('push', (event) => {
  event.waitUntil(
    fetch('/nouvelle.json')
      .then((res) => res.json())
      // Away from the tailnet: the phone still asks for a notification.
      .catch(() => ({ title: '${APP_NAME}', body: 'Un aperçu a changé.', url: '/', tag: 'x' }))
      .then(({ title, body, url, tag }) =>
        registration.showNotification(title, { body, tag, renotify: true, icon: '${ICON_URL}', data: url }),
      ),
  )
})
addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(clients.openWindow(event.notification.data || '/'))
})
`

// /events: a stream (server-sent events) that says « change » when the index
// or a request file changed, so every open page updates at once. The files
// are looked at once a second, and only while a page listens. Nothing of
// their content goes through it.
const MAX_LISTENERS = 32
const listeners = new Set()
let watch = null
let seen = null
let beats = 0

/** What changes when the engine writes the index or the panel a request. */
async function stamp() {
  const times = await Promise.all(
    [join(PUBLIC_DIR, 'index.json'), REQUESTS_DIR].map((path) =>
      stat(path).then(
        (s) => s.mtimeMs,
        () => 0,
      ),
    ),
  )
  return times.join(':')
}

async function beat() {
  const now = await stamp()
  // A comment every 20 s keeps the proxy from closing a quiet stream.
  const line =
    seen !== null && now !== seen
      ? 'event: change\ndata: 1\n\n'
      : ++beats % 20 === 0
        ? ': still here\n\n'
        : ''
  seen = now
  if (line) for (const res of listeners) res.write(line)
}

function listen(req, res) {
  if (listeners.size >= MAX_LISTENERS)
    return send(res, 503, 'Service Unavailable', 'text/plain')
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
  })
  res.write('retry: 3000\n\n')
  listeners.add(res)
  req.on('close', () => {
    listeners.delete(res)
    if (!listeners.size) {
      clearInterval(watch)
      watch = null
    }
  })
  if (!watch) {
    // Looked at now too: a change of the first second is told as well.
    seen = null
    beat().catch(() => {})
    watch = setInterval(() => beat().catch(() => {}), 1000)
    watch.unref()
  }
}

/** The looks its project offers, by value. */
const looksIn = (index, preview) =>
  looksOf(index.projects?.find((p) => p?.name === preview.project)).map(
    (l) => l.value,
  )

async function readForm(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) return null
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

function send(
  res,
  status,
  body,
  type = 'text/html; charset=utf-8',
  extra = {},
) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra })
  res.end(body)
}

export async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://panel.invalid')
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      return send(
        res,
        200,
        await renderList('', url, req.headers['user-agent']),
      )
    }
    const app = /^\/app\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && app) {
      const page = await renderList(app[1], url, req.headers['user-agent'])
      return page
        ? send(res, 200, page)
        : send(res, 404, 'Not found', 'text/plain')
    }
    const image = /^\/logos\/([a-z][a-z0-9]{0,19}\.(svg|png))$/.exec(
      url.pathname,
    )
    if (req.method === 'GET' && image) {
      const file = await readFile(join(PUBLIC_DIR, 'logos', image[1])).catch(
        () => null,
      )
      return file
        ? send(res, 200, file, LOGO_TYPES[image[2]], {
            'Cache-Control': 'public, max-age=3600',
          })
        : send(res, 404, 'Not found', 'text/plain')
    }
    // iOS also asks for the -precomposed name when it adds the page.
    if (
      req.method === 'GET' &&
      (url.pathname === '/apple-touch-icon.png' ||
        url.pathname === '/apple-touch-icon-precomposed.png')
    ) {
      return send(res, 200, ICON_PNG, 'image/png', {
        'Cache-Control': 'public, max-age=86400',
      })
    }
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
      return send(res, 200, MANIFEST, 'application/manifest+json')
    }
    const shot = /^\/images\/([a-z][a-z0-9]{0,19}-pr-[1-9][0-9]{0,5}\.jpg)$/.exec(
      url.pathname,
    )
    if (req.method === 'GET' && shot) {
      const file = await readFile(join(PUBLIC_DIR, 'images', shot[1])).catch(
        () => null,
      )
      return file
        ? send(res, 200, file, 'image/jpeg', {
            'Cache-Control': 'private, max-age=86400',
          })
        : send(res, 404, 'Not found', 'text/plain')
    }
    if (req.method === 'GET' && url.pathname === '/sw.js') {
      return send(res, 200, WORKER, 'text/javascript; charset=utf-8')
    }
    if (req.method === 'GET' && url.pathname === '/nouvelle.json') {
      return send(res, 200, JSON.stringify(await news()), 'application/json')
    }
    if (req.method === 'POST' && url.pathname === '/cloche') {
      if (req.headers.origin !== ORIGIN)
        return send(res, 403, 'Forbidden', 'text/plain')
      const form = await readForm(req)
      if (!form) return send(res, 413, 'Payload Too Large', 'text/plain')
      const status = await setDevice(form)
      return send(res, status, '', 'text/plain')
    }
    const tester = /^\/tester\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && tester) {
      const page = await renderTestPage(
        tester[1],
        tester[2],
        req.headers['user-agent'],
      )
      return page
        ? send(res, 200, page)
        : send(res, 404, 'Not found', 'text/plain')
    }
    const font = /^\/fonts\/([A-Za-z0-9-]{1,40}\.woff2)$/.exec(url.pathname)
    if (req.method === 'GET' && font) {
      const file = await readFile(join(FONTS_DIR, font[1])).catch(() => null)
      return file
        ? send(res, 200, file, 'font/woff2', {
            'Cache-Control': 'public, max-age=86400',
          })
        : send(res, 404, 'Not found', 'text/plain')
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      return listen(req, res)
    }
    if (req.method === 'GET' && url.pathname === '/panel.js') {
      return send(
        res,
        200,
        await readFile(SCRIPT_FILE),
        'text/javascript; charset=utf-8',
      )
    }
    if (req.method === 'GET' && url.pathname === '/panel.css') {
      return send(res, 200, await readFile(CSS_FILE), 'text/css; charset=utf-8')
    }
    // Read by the gbodin.cloud portal's server (Homepage, on the proxy network).
    if (req.method === 'GET' && url.pathname === '/index.json') {
      return send(
        res,
        200,
        JSON.stringify(await readIndex()),
        'application/json',
      )
    }
    const waiting = /^\/attendre\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && waiting) {
      const page = await renderWaitPage(
        waiting[1],
        waiting[2],
        req.headers['user-agent'],
      )
      return page
        ? send(res, 200, page)
        : send(res, 404, 'Not found', 'text/plain')
    }
    // « Démarrer, puis ouvrir », in a new tab: the start is asked, then the tab
    // waits. A link, since a phone's other browser can't be handed a form; not
    // from another site's page. Every place taken: its card asks first.
    const launch = /^\/lancer\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && launch) {
      const site = req.headers['sec-fetch-site']
      if (site && site !== 'same-origin' && site !== 'none')
        return send(res, 403, 'Forbidden', 'text/plain')
      const index = await readIndex()
      const preview = findPreview(index, launch[1], launch[2])
      if (!preview) return send(res, 404, 'Not found', 'text/plain')
      if (OFF.has(preview.state) && index.slots?.last)
        return send(res, 303, '', 'text/plain', {
          Location: cardLink(preview, 'lancer'),
        })
      if (OFF.has(preview.state))
        await writeRequest(
          preview,
          nextRequest(
            await readRequest(preview),
            new URLSearchParams('preview=on'),
            { looks: looksIn(index, preview) },
          ),
        )
      return send(res, 303, '', 'text/plain', {
        Location: `/attendre/${pathOf(preview)}`,
      })
    }
    // « Ouvrir » on a preview that runs: the time is written, then the preview.
    // One that went to sleep meanwhile: its card, where it can be woken.
    const opened = /^\/ouvrir\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && opened) {
      const index = await readIndex()
      const preview = findPreview(index, opened[1], opened[2])
      if (!preview) return send(res, 404, 'Not found', 'text/plain')
      if (preview.state !== 'up')
        return send(res, 303, '', 'text/plain', {
          Location: cardLink(preview),
        })
      const next = nextRequest(
        await readRequest(preview),
        new URLSearchParams('preview=on'),
        { looks: looksIn(index, preview) },
      )
      await writeRequest(preview, next)
      const step = testSteps(preview)[Number(url.searchParams.get('etape')) - 1]
      return send(res, 303, '', 'text/plain', {
        Location: String(preview.url).replace(/\/$/, '') + (step?.path || '/'),
      })
    }
    // « Tout arrêter »: every preview that holds a place, or waits for one.
    if (req.method === 'POST' && url.pathname === '/arreter') {
      if (req.headers.origin !== ORIGIN)
        return send(res, 403, 'Forbidden', 'text/plain')
      const index = await readIndex()
      for (const preview of index.previews) {
        if (!holdsPlace(preview) && preview.state !== 'queued') continue
        const next = nextRequest(
          await readRequest(preview),
          new URLSearchParams('preview=off'),
          { looks: looksIn(index, preview) },
        )
        await writeRequest(preview, next)
      }
      const from = String(req.headers['x-panel-page'] ?? '').split('?')[0]
      return send(res, 303, '', 'text/plain', {
        Location: /^\/app\/[a-z][a-z0-9]{0,19}$/.test(from) ? from : '/',
      })
    }
    const match = /^\/pr\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'POST' && match) {
      // Same-origin forms only: a page elsewhere in the browser can't post here.
      if (req.headers.origin !== ORIGIN)
        return send(res, 403, 'Forbidden', 'text/plain')
      const type = String(req.headers['content-type'] ?? '')
        .split(';')[0]
        .trim()
      if (type !== 'application/x-www-form-urlencoded') {
        return send(res, 415, 'Unsupported Media Type', 'text/plain')
      }
      // Asked from « Tout » (panel.js says so): back to « Tout », not to the
      // app's own page, where the owner would have to look for the card.
      const back = (link) => {
        const page = String(req.headers['x-panel-page'] ?? '')
        if (!/^\/(?!\/)/.test(page)) return link
        const from = new URL(page, ORIGIN)
        // Asked from its waiting page: it stays there.
        if (from.pathname === `/attendre/${pathOf(preview)}`)
          return from.pathname
        const to = new URL(link, ORIGIN)
        if (from.pathname === '/') to.pathname = '/'
        for (const name of ['q', 'tous'])
          if (from.searchParams.has(name))
            to.searchParams.set(name, from.searchParams.get(name).slice(0, 60))
        return to.pathname + to.search + to.hash
      }
      const index = await readIndex()
      const preview = findPreview(index, match[1], match[2])
      if (!preview) return send(res, 404, 'Not found', 'text/plain')
      const form = await readForm(req)
      if (!form) return send(res, 413, 'Payload Too Large', 'text/plain')
      if (form.has('merge') && index.mergeToken?.enabled !== true) {
        return send(res, 409, 'Conflict', 'text/plain')
      }
      // A new commit deployed since the confirmation: back to the card, which
      // says so; nothing is asked.
      if (
        form.has('merge') &&
        validSha(form.get('merge')) &&
        preview.review &&
        form.get('merge') !== preview.sha
      ) {
        return send(res, 303, '', 'text/plain', {
          Location: back(cardLink(preview)),
        })
      }
      const next = nextRequest(await readRequest(preview), form, {
        preview,
        client: form.has('merge') ? await clientAddress(req) : null,
        looks: looksIn(index, preview),
      })
      if (!next) return send(res, 400, 'Bad Request', 'text/plain')
      await writeRequest(preview, next)
      // A setting changed: back to the card with its settings still open.
      const setting = form.has('look') || form.has('autoSignIn')
      return send(res, 303, '', 'text/plain', {
        Location: back(cardLink(preview, setting ? 'reglages' : '')),
      })
    }
    return send(res, 404, 'Not found', 'text/plain')
  } catch {
    // Paths and errors are not logged: nothing here is worth keeping.
    return send(res, 500, 'Internal Server Error', 'text/plain')
  }
}

if (
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  createServer(handle).listen(PORT, () => {
    console.log(`preview panel on :${PORT}`)
  })
}
