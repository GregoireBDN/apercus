// The panel of the pull request previews (README.md).
//
// https://apercus.gbodin.cloud (tailnet only) opens on the menu: one row per
// project, its logo and what waits there. /app/<project> has its previews and
// a way back to the menu: one card each, named in the owner's words (the
// pull request body's « Aperçu » section), with « Ouvrir », « Tester », merge
// or fix, and its settings: its look, the demo sign-in and fresh demo data.
// Plain HTML forms, no script in the page.
//
// It holds no power of its own on purpose: it reads the index the engine
// writes (/data/public/index.json) and writes what the owner asks to
// /data/requests/<project>-pr-<n>.json, nothing else. bin/apercus (as
// `deploy`, started by the apercus-apply.path unit) checks each request
// against its own allow-list and applies it. No Docker socket, secret or
// database here.
//
// Merge: the card of a pull request waiting for the owner (`review` in the
// index) has « ✓ Fusionner », which confirms the tested commit and writes
// `merge: { id, sha, client }` to the same request file (`client` is the
// tailnet address of the device, from X-Forwarded-For, believed only when the
// connection comes from the proxy, PANEL_TRUSTED_PROXY). The engine checks
// with `tailscale whois` that it is the owner's and asks GitHub; its answer
// comes back in the index. « ✎ Corriger » is a plain link to the pull
// request's Claude thread, or to the pull request. Still no token here.
//
// How to test: /tester/<project>/<n> shows the « À tester » steps of the pull
// request body, one numbered step per line, the expected result apart.
//
// Home-screen icon: panel/icon.svg, inlined below as a 180 px PNG (ICON_PNG).
//
// Node's standard library only: nothing to install, run read-only by
// panel/compose.yml.
import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { BlockList, isIPv6 } from 'node:net'
import { join } from 'node:path'

const PUBLIC_DIR = process.env.PANEL_PUBLIC_DIR ?? '/data/public'
const REQUESTS_DIR = process.env.PANEL_REQUESTS_DIR ?? '/data/requests'
const CSS_FILE =
  process.env.PANEL_CSS_FILE ?? new URL('./panel.css', import.meta.url).pathname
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
    "default-src 'none'; style-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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
/** Its card on its project's page; `ask` opens a confirmation there. */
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
  { preview, client, looks = DEFAULT_LOOKS.map((l) => l.value) } = {},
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
  const look = form.get('look')
  const auto = form.get('autoSignIn')
  let changed = false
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

// Few words, an icon and a colour each (the owner reads them on the phone).
const MERGE_STATES = {
  sending: ['wait', '… Envoi'],
  asked: ['ok', '✓ Demandée'],
  merged: ['ok', '✓ Fusionnée'],
  'new-commit': ['warn', '↻ Nouvelle version'],
  refused: ['bad', '✕ Refusée'],
  'no-token': ['bad', '🔑 Jeton'],
  failed: ['bad', '⚠ GitHub'],
}
const pill = ([tone, text]) =>
  `<span class="pill ${tone}">${escape(text)}</span>`

/**
 * The merge row of every running card: « ✓ Fusionner » and « ✎ Corriger »,
 * always there. Fusionner is a link only when the pull request waits for the
 * owner (`review`), its tested commit is known and the token works; otherwise
 * it is greyed out, its label the merge's state when there is one
 * (« … Envoi », « ✓ Demandée », « ↻ Nouvelle version »…). After a refusal the
 * button works again and the outcome shows under the row.
 */
function review(preview, request, { confirmMerge, mergeEnabled }) {
  if (preview.state !== 'up') return ''
  const key = keyOf(preview)
  const fix = `<a class="btn ghost" href="${escape(fixLink(preview))}">✎ Corriger</a>`
  const canMerge = preview.review && preview.sha && mergeEnabled
  if (confirmMerge && canMerge) {
    // The confirmation is the tested commit on the button itself.
    return `<form method="post" action="/pr/${pathOf(preview)}" class="btns">
      <a class="btn ghost" href="${cardLink(preview)}">Annuler</a><button name="merge" value="${escape(preview.sha)}" class="btn ok"><span>✓ <code>${escape(preview.sha.slice(0, 7))}</code></span></button>
    </form>`
  }
  const off = (text) =>
    `<span class="btn ok off" aria-disabled="true">${escape(text)}</span>`
  const last =
    preview.merge && preview.merge.id === request.merge?.id
      ? preview.merge.outcome
      : undefined
  let slot
  let note = ''
  if (preview.review && mergePending(preview, request))
    slot = off(MERGE_STATES.sending[1])
  else if (preview.review && (last === 'asked' || last === 'merged'))
    slot = off(MERGE_STATES[last][1])
  else if (preview.review && mergeEnabled && !preview.sha)
    slot = off(MERGE_STATES['new-commit'][1])
  else if (canMerge) {
    slot = `<a class="btn ok" href="${cardLink(preview, 'merge')}">✓ Fusionner</a>`
    const outcome = MERGE_STATES[last]
    if (outcome) note = `<p class="merge-note">${pill(outcome)}</p>`
  } else slot = off('✓ Fusionner')
  return `<div class="btns">${slot}${fix}</div>${note}`
}

function tokenNotice(token) {
  if (!token || !token.expires) return ''
  const date = new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${token.expires}T00:00:00Z`))
  if (!token.enabled)
    return `<p class="notice">${pill(['bad', '🔑 Jeton expiré'])}</p>`
  return token.expiresSoon
    ? `<p class="notice">${pill(['warn', `🔑 Jeton · ${date}`])}</p>`
    : ''
}

/** The card's link to its test page, when its pull request says how to test. */
function steps(preview) {
  const count = testSteps(preview).length
  if (!count) return ''
  return `<a class="btn test" href="/tester/${pathOf(preview)}" aria-label="Comment tester, ${count} étape${count > 1 ? 's' : ''}">🧪 Tester · ${count}</a>`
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

// Each state's icon, always the same small size beside the title: its tone
// (orange = on its way, green = ready, grey = going, red = failed), its
// drawing and its name (title and label). Images take about 6 minutes.
const BUILD_MINUTES = 6
const ICONS = {
  hourglass:
    '<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  refresh:
    '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4.3L20 15M20 20v-5h-5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  alert: '<path d="M12 5.5v8.5M12 18.5v.5"/>',
}
const STATES = {
  building: ['wait', 'hourglass', 'Images en construction'],
  'build-failed': ['bad', 'alert', 'Échec des images'],
  starting: ['wait', 'play', 'Démarrage · ~1 min'],
  up: ['ok', 'check', 'Prêt'],
  failed: ['bad', 'alert', 'Échec'],
  removing: ['gone', 'trash', 'Suppression'],
}
const TRANSITIONS = new Set(['building', 'starting', 'removing'])

/** The icon of a preview's state; its name says the minutes left while
 * images build. */
export function stateBadge(preview, now = Date.now()) {
  if (preview.state === 'up' && preview.updating)
    return stateIcon(
      'ok busy',
      'refresh',
      'Prêt · nouvelle version en construction',
    )
  const [tone, icon, text] = STATES[preview.state] ?? STATES.starting
  if (preview.state !== 'building') return stateIcon(tone, icon, text)
  const since = Date.parse(preview.since ?? '')
  const left = Number.isNaN(since)
    ? BUILD_MINUTES
    : Math.max(1, BUILD_MINUTES - Math.floor((now - since) / 60000))
  return stateIcon(tone, icon, `${text} · ~${left} min`)
}
const stateIcon = (tone, icon, text) =>
  `<span class="badge ${tone}${TONES_BUSY.has(tone) ? ' busy' : ''}" role="img" aria-label="${escape(text)}" title="${escape(text)}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg></span>`
const TONES_BUSY = new Set(['wait', 'gone'])

/** Whether the page should refresh by itself: something is on its way. */
export const inTransition = (preview) =>
  TRANSITIONS.has(preview.state) ||
  (preview.state === 'up' && preview.updating === true)

// When the list next updates: the engine writes `checkedAt` when a
// sync ends and `checkEvery`, the timer's pause between two (generic:
// PREVIEW_SYNC_EVERY). The next one starts about checkEvery seconds later,
// plus the timer's random delay; the page refreshes itself just after it.
// The line is CSS only (no script in the page): its length comes from
// /next.css, a stylesheet of the same origin.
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

/** The line under the title bar: it fills up until the next check, moves
 * while a sync is on, and turns orange when none came for a while. */
function nextBar(next) {
  if (!next) return ''
  const text =
    next.state === 'soon'
      ? `Prochaine vérification dans ${next.seconds} s`
      : next.state === 'running'
        ? 'Vérification en cours'
        : `Dernière vérification il y a ${next.minutes} min`
  const kind = next.state === 'soon' ? '' : ` ${next.state}`
  return `<div class="next-bar${kind}" role="img" aria-label="${text}" title="${text}"><span></span></div>`
}

/** Beside « Tous » only when late: how long since the last check. */
const lateNote = (next) =>
  next?.state === 'late'
    ? `<span class="late-note" aria-hidden="true">⏱ ${next.minutes} min</span>`
    : ''

/** /next.css?s=<seconds left>&of=<seconds between two checks>: the
 * line's length, numbers only. */
export function nextStyle(params) {
  const int = (value) =>
    /^[1-9][0-9]{0,3}$/.test(value ?? '') ? Number(value) : null
  const of = int(params.get('of'))
  const s = int(params.get('s'))
  if (!of || !s || of > 3605 || s > of) return ''
  return `.next-bar{--from:${Math.round(((of - s) / of) * 1000) / 10}%;--for:${s}s}\n`
}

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

/** The look's round pill: the chosen look; with several looks offered, a
 * button that switches to the next one. */
function lookButton(action, looks, chosen) {
  if (!chosen) return ''
  const pill = `round look look-${escape(chosen.value)}`
  if (looks.length < 2)
    return `<span class="${pill}" title="Apparence">${escape(chosen.label)}</span>`
  const next = looks[(looks.indexOf(chosen) + 1) % looks.length]
  return `<form method="post" action="${action}"><button name="look" value="${escape(next.value)}" class="${pill}" aria-label="Apparence ${escape(chosen.label)}, passer à ${escape(next.label)}">${escape(chosen.label)}</button></form>`
}

/** A card's head: its title and sentence in the owner's words (the index's
 * `title` and `summary`, from the pull request body), its number under them,
 * its state on the right. */
function cardHead(preview) {
  const summary =
    typeof preview.summary === 'string'
      ? preview.summary.trim().slice(0, 200)
      : ''
  return `<header class="card-head">
      <div class="name">
        <h3 class="title">${escape(preview.title)}</h3>
        ${summary ? `<p class="summary">${escape(summary)}</p>` : ''}
        <a class="num" href="${escape(preview.pullUrl)}">#${preview.number}</a>
      </div>
      ${stateBadge(preview)}
    </header>`
}

/** A preview that cannot be opened (building, starting, failed, being
 * removed): its number, title and state only. */
function waitingCard(preview) {
  return `
  <article class="card${preview.state === 'removing' ? ' gone' : ''}" id="${keyOf(preview)}">
    ${cardHead(preview)}
  </article>`
}

// A card that can be opened: what the owner does most first (open it, how to
// test it), merge or fix, then one row of round settings: its look, the demo
// sign-in (🔑, green when on) and fresh demo data (↺, confirmed below).
function card(
  preview,
  request,
  { confirmReset, confirmMerge, mergeEnabled, looks, userAgent },
) {
  if (preview.state !== 'up') return waitingCard(preview)
  const key = keyOf(preview)
  // A look asked before that is no longer offered: the running one.
  const look = looks.some((l) => l.value === request.look)
    ? request.look
    : preview.look
  const auto = request.autoSignIn ?? preview.autoSignIn
  const busy = pending(preview, request, looks)
  const action = `/pr/${pathOf(preview)}`
  const chosen = looks.find((l) => l.value === look)
  return `
  <article class="card" id="${key}">
    ${cardHead(preview)}
    <div class="go">
      <a class="btn" href="${escape(outLink(preview.url, userAgent))}">Ouvrir ↗</a>
      ${steps(preview)}
    </div>
    ${review(preview, request, { confirmMerge, mergeEnabled })}
    <div class="bar">
      <span class="bar-label">Réglages</span>
      ${lookButton(action, looks, chosen)}
      <form method="post" action="${action}">
        <button name="autoSignIn" value="${auto ? 'off' : 'on'}" class="round${auto ? ' on' : ''}" aria-pressed="${auto}" aria-label="Connexion automatique au compte démo" title="Connexion auto">🔑</button>
      </form>
      <a class="round" href="${cardLink(preview, 'reset')}" aria-label="Données démo neuves" title="Données neuves">↺</a>
    </div>
    ${
      confirmReset
        ? `<form method="post" action="${action}" class="confirm">
      <span>Effacer et recharger les données démo ?</span>
      <div class="btns"><a class="btn ghost" href="${cardLink(preview)}">Annuler</a><button name="reset" value="confirm" class="btn danger">↺ Effacer</button></div>
    </form>`
        : ''
    }
    ${busy ? '<p class="toast">Application en cours…</p>' : ''}
  </article>`
}

/** /tester/<project>/<n>: the steps of one preview, big and numbered, for the phone. */
export async function renderTestPage(project, n, userAgent = '') {
  const index = await readIndex()
  const preview = findPreview(index, project, n)
  if (!preview) return null
  const list = testSteps(preview)
  const base = String(preview.url).replace(/\/$/, '')
  const items = list.map(
    (step, i) => `
    <li class="step">
      <span class="step-num">${i + 1}</span>
      <div class="step-body">
        <p class="step-do">${escape(step.action)}</p>
        ${step.expect ? `<p class="step-see">✓ ${escape(step.expect)}</p>` : ''}
      </div>
      ${step.path ? `<a class="step-go" href="${escape(outLink(base + step.path, userAgent))}" aria-label="Ouvrir ${escape(step.path)} sur l'aperçu">↗</a>` : ''}
    </li>`,
  )
  const canMerge =
    preview.review &&
    preview.state === 'up' &&
    preview.sha &&
    index.mergeToken?.enabled === true
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Tester ${escape(preview.label)} · Aperçus</title>
${HEAD_ICONS}
<link rel="stylesheet" href="/panel.css">
</head>
<body>
<main>
  <nav class="top">
    <a class="back" href="${cardLink(preview)}" aria-label="Retour">‹</a>
    <h1>🧪 Tester <a class="num" href="${escape(preview.pullUrl)}">${escape(preview.label)}</a></h1>
  </nav>
  <p class="test-title">${escape(preview.title)}</p>
  ${
    items.length
      ? `<ol class="steps">${items.join('')}</ol>`
      : '<p class="empty">Pas d\'étapes dans la pull request.</p>'
  }
  <div class="btns">
    <a class="btn" href="${escape(outLink(preview.url, userAgent))}">Ouvrir l'aperçu</a>
    ${canMerge ? `<a class="btn ok" href="${cardLink(preview, 'merge')}">✓ Fusionner</a>` : ''}
  </div>
</main>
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
      logo: LOGO_TYPES[logoExtension(p)] ? p.logo : '',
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
    ? `<img class="logo" src="/logos/${escape(project.logo)}" alt="" width="52" height="52">`
    : `<span class="logo letter" aria-hidden="true">${escape(project.label.slice(0, 1).toUpperCase())}</span>`

/** What waits in a project, in a few words. */
function projectStatus(previews) {
  const count = (test) => previews.filter(test).length
  const ready = count((p) => p.state === 'up')
  const coming = count((p) => ['building', 'starting'].includes(p.state))
  const failed = count((p) => ['failed', 'build-failed'].includes(p.state))
  const words = [
    ready && `${ready} prêt${ready > 1 ? 's' : ''}`,
    coming && `${coming} en préparation`,
    failed && `${failed} en échec`,
  ].filter(Boolean)
  return words.length ? words.join(' · ') : 'Aucun aperçu'
}

/** One page of the panel: it refreshes itself after the next check. */
function layout({ title, top, index, refresh, body }) {
  const next = nextCheck(index)
  const after = Math.min(refresh, refreshAfter(next) ?? Infinity)
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
${Number.isFinite(after) ? `<meta http-equiv="refresh" content="${after}">` : ''}
<title>${escape(title)}</title>
${HEAD_ICONS}
<link rel="stylesheet" href="/panel.css">
${next?.state === 'soon' ? `<link rel="stylesheet" href="/next.css?s=${next.seconds}&amp;of=${next.of}">` : ''}
</head>
<body>
<main>
  <nav class="top">
    ${top}
    ${lateNote(next)}
  </nav>
  ${nextBar(next)}
  ${tokenNotice(index.mergeToken)}
  ${body}
</main>
</body>
</html>`
}

/** The menu: one row per project. */
export async function renderMenu() {
  const index = await readIndex()
  const rows = projectsOf(index).map((project) => {
    const review = project.previews.filter((p) => p.review && p.sha).length
    return `<li><a class="app" href="/app/${project.name}">
      ${logo(project)}
      <span class="app-text">
        <span class="app-name">${escape(project.label)}</span>
        <span class="app-status">${projectStatus(project.previews)}</span>
      </span>
      ${review ? `<span class="pill warn">${review} à valider</span>` : ''}
      <span class="chevron" aria-hidden="true">›</span>
    </a></li>`
  })
  return layout({
    title: APP_NAME,
    top: `<h1>${escape(APP_NAME)}</h1>`,
    index,
    refresh: index.previews.some(inTransition) ? 15 : Infinity,
    body: rows.length
      ? `<ul class="apps">${rows.join('')}</ul>`
      : '<p class="empty">Aucune app.</p>',
  })
}

/** /app/<project>: its previews, those labelled `visuel` first (the index's
 * order), or null for an unknown project. */
export async function renderProject(name, url, userAgent = '') {
  const index = await readIndex()
  const project = projectsOf(index).find((p) => p.name === name)
  if (!project) return null
  const { previews, looks } = project
  const requests = await Promise.all(previews.map(readRequest))
  const busy = previews.some((p, i) => pending(p, requests[i], looks))
  const cards = previews.map((p, i) =>
    card(p, requests[i], {
      confirmReset: url.searchParams.get('reset') === keyOf(p),
      confirmMerge: url.searchParams.get('merge') === keyOf(p),
      mergeEnabled: index.mergeToken?.enabled === true,
      looks,
      userAgent,
    }),
  )
  return layout({
    title: `${project.label} · ${APP_NAME}`,
    top: `<a class="back" href="/" aria-label="Toutes les apps">‹</a>
    ${logo(project)}
    <h1>${escape(project.label)}</h1>`,
    index,
    refresh: busy ? 5 : previews.some(inTransition) ? 15 : Infinity,
    body: cards.length
      ? cards.join('')
      : '<p class="empty">Aucun aperçu pour le moment.</p>',
  })
}

// The page as a home-screen app: name, icon, full screen, the page's colours.
const HEAD_ICONS = `<link rel="icon" type="image/png" href="/apple-touch-icon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="${escape(APP_NAME)}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#eef1f6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f141c" media="(prefers-color-scheme: dark)">`

const MANIFEST = JSON.stringify({
  name: APP_NAME,
  short_name: APP_NAME,
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#eef1f6',
  theme_color: '#eef1f6',
  icons: [
    { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  ],
})

// icon.svg drawn at 180 × 180, 64 colours (iOS rounds the corners itself).
const ICON_PNG = Buffer.from(
  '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',
  'base64',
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
      return send(res, 200, await renderMenu())
    }
    const app = /^\/app\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && app) {
      const page = await renderProject(app[1], url, req.headers['user-agent'])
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
    if (req.method === 'GET' && url.pathname === '/next.css') {
      return send(
        res,
        200,
        nextStyle(url.searchParams),
        'text/css; charset=utf-8',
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
          Location: cardLink(preview),
        })
      }
      const next = nextRequest(await readRequest(preview), form, {
        preview,
        client: form.has('merge') ? await clientAddress(req) : null,
        looks: looksOf(
          index.projects?.find((p) => p?.name === preview.project),
        ).map((l) => l.value),
      })
      if (!next) return send(res, 400, 'Bad Request', 'text/plain')
      await writeRequest(preview, next)
      return send(res, 303, '', 'text/plain', {
        Location: cardLink(preview),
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
