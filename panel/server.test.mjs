// Tests of the previews' settings panel: `node --test panel/`.
import assert from 'node:assert/strict'
import {
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  mkdir,
  rm,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

const ORIGIN = 'https://apercus.gbodin.cloud'
const root = await mkdtemp(join(tmpdir(), 'panel-'))
process.env.PANEL_PUBLIC_DIR = join(root, 'public')
process.env.PANEL_REQUESTS_DIR = join(root, 'requests')
process.env.PANEL_ORIGIN = ORIGIN
process.env.PANEL_TRUSTED_PROXY = '127.0.0.1'
await mkdir(process.env.PANEL_PUBLIC_DIR)
await mkdir(process.env.PANEL_REQUESTS_DIR)

const preview = (number, extra = {}) => ({
  project: 'capi',
  number,
  label: `Capi #${number}`,
  title: `Title ${number}`,
  labels: [],
  visual: false,
  state: 'up',
  version: `pr-${number}-abcdef0`,
  url: `https://capi-pr-${number}.gbodin.cloud`,
  pullUrl: `https://github.com/GregoireBDN/capi/pull/${number}`,
  look: 'staging',
  autoSignIn: true,
  reset: '',
  ...extra,
})
const SHA14 = 'a'.repeat(40)
const THREAD = 'https://claude.ai/code/project/chan_01Abc?thread=cmsg_01Def'
const previews = [
  preview(12, {
    visual: true,
    labels: ['visuel'],
    title: 'Verre <script>alert(1)</script>',
    summary: 'Une phrase <b>en français</b>.',
  }),
  preview(13),
  preview(14, {
    visual: true,
    labels: ['visuel'],
    review: true,
    sha: SHA14,
    threadUrl: THREAD,
    steps: [
      { text: 'Comptes › touche un compte → la liste tient', path: '/comptes' },
      { text: 'Budget <b>gras</b> › rien', path: 'javascript:alert(1)' },
      { text: '   ', path: '/x' },
    ],
  }),
  preview(15, {
    visual: true,
    labels: ['visuel'],
    review: true,
    sha: '',
    threadUrl: 'https://evil.example/"><b>x',
  }),
]
const PROJECTS = [
  { name: 'capi', label: 'Capi' },
  { name: 'temply', label: 'Temply' },
]
const writeIndex = (
  list = previews,
  mergeToken = { enabled: true, expires: '2027-11-29', expiresSoon: false },
  github = undefined,
) =>
  writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
    JSON.stringify({
      projects: PROJECTS,
      previews: list,
      visual: list.filter((p) => p.visual),
      mergeToken,
      github,
    }),
  )
await writeIndex()
const PUSH_KEY = 'B' + 'x'.repeat(86)
const writePush = (last = null) =>
  writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'push.json'),
    JSON.stringify({ key: PUSH_KEY, last }),
  )

const {
  handle,
  nextRequest,
  outLink,
  isTailnet,
  stateOf,
  wait,
  about,
  lasts,
  ago,
  inTransition,
  testSteps,
  nextCheck,
  refreshAfter,
} = await import('./server.mjs')
let server
let base
before(async () => {
  server = createServer(handle)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const post = (path, body, headers = {}) =>
  fetch(base + path, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: ORIGIN,
      ...headers,
    },
    body,
  })
const request = async (n, project = 'capi') =>
  JSON.parse(
    await readFile(
      join(process.env.PANEL_REQUESTS_DIR, `${project}-pr-${n}.json`),
      'utf8',
    ),
  )

test('the page lists every preview, visual first, titles escaped, no script', async () => {
  const res = await fetch(base + '/app/capi')
  const html = await res.text()
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/)
  assert.match(html, /#12/)
  assert.match(html, /#13</)
  assert.match(html, /<h3 class="title">Title 13<\/h3>/)
  assert.ok(html.indexOf('id="capi-pr-12"') < html.indexOf('id="capi-pr-13"'))
  // Those waiting for the owner come first, under their own title.
  assert.ok(html.indexOf('id="capi-pr-14"') < html.indexOf('id="capi-pr-12"'))
  assert.ok(html.indexOf('À valider <span>2<') < html.indexOf('En marche <span>2<'))
  // The apps are tabs, on every page: this one is the current.
  assert.match(
    html,
    /<a class="app-tab" href="\/app\/capi" aria-current="page">/,
  )
  assert.match(html, /<a class="app-tab" href="\/">/)
  assert.doesNotMatch(html, /class="back"/)
  // Icons are drawn: no emoji anywhere.
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u)
  assert.match(html, /Verre &lt;script&gt;/)
  assert.match(html, /<p class="summary">Une phrase &lt;b&gt;en français/)
  // One script, the panel's own file: none written in the page.
  assert.deepEqual(html.match(/<script[^>]*>/g), [
    '<script src="/panel.js" defer>',
  ])
  assert.match(
    res.headers.get('content-security-policy'),
    /script-src 'self'; connect-src 'self';/,
  )
})

test('a setting from the page is written as a request', async () => {
  const res = await post('/pr/capi/12', 'look=production')
  assert.equal(res.status, 303)
  assert.deepEqual(await request(12), { look: 'production' })
  await post('/pr/capi/12', 'autoSignIn=off')
  assert.deepEqual(await request(12), { look: 'production', autoSignIn: false })
  await post('/pr/capi/12', 'reset=confirm')
  assert.match((await request(12)).reset, /^[0-9a-f]{12}$/)
  // Back to the card, its settings still open.
  assert.equal(
    res.headers.get('location'),
    '/app/capi?reglages=capi-pr-12#capi-pr-12',
  )
  // Folded: one line that opens them. Open: the sign-in off now (asked),
  // fresh data asks to confirm.
  const closed = cardOf(await page('/app/capi'), 12)
  assert.match(
    closed,
    /<a class="btn plus" href="\/app\/capi\?reglages=capi-pr-12#capi-pr-12" aria-expanded="false"/,
  )
  assert.doesNotMatch(closed, /name="autoSignIn"/)
  const html = cardOf(await page('/app/capi?reglages=capi-pr-12'), 12)
  assert.match(
    html,
    /name="autoSignIn" value="on" class="switch" aria-pressed="false"/,
  )
  assert.match(
    html,
    /<a class="btn small only" href="\/app\/capi\?reset=capi-pr-12#capi-pr-12"/,
  )
  // The confirmation takes the row's place, the settings stay open.
  const asked = cardOf(await page('/app/capi?reset=capi-pr-12'), 12)
  assert.match(
    asked,
    /<button name="reset" value="confirm" class="btn small danger">/,
  )
  assert.match(asked, /name="autoSignIn"/)
})

test('on an iPhone, a preview opens in Safari itself, not an in-app view', async () => {
  const iphone = {
    headers: {
      'user-agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    },
  }
  const html = await (await fetch(base + '/app/capi', iphone)).text()
  assert.match(
    cardOf(html, 14),
    /href="x-safari-https:\/\/apercus\.gbodin\.cloud\/ouvrir\/capi\/14" aria-label="Ouvrir le site">Ouvrir/,
  )
  const test = await (await fetch(base + '/tester/capi/14', iphone)).text()
  assert.match(
    test,
    /href="x-safari-https:\/\/apercus\.gbodin\.cloud\/ouvrir\/capi\/14\?etape=1"/,
  )
  assert.match(
    test,
    /href="x-safari-https:\/\/apercus\.gbodin\.cloud\/ouvrir\/capi\/14">Ouvrir l'aperçu/,
  )
  const desktop = await (await fetch(base + '/app/capi')).text()
  assert.match(
    cardOf(desktop, 14),
    /href="https:\/\/apercus\.gbodin\.cloud\/ouvrir\/capi\/14" target="_blank" rel="noopener" aria-label="Ouvrir le site">Ouvrir/,
  )
  assert.equal(
    outLink('javascript:x', iphone.headers['user-agent']),
    'javascript:x',
  )
})

test('asked from « Tout », the answer stays on « Tout »', async () => {
  const ask = (headers) => post('/pr/capi/15', 'autoSignIn=off', headers)
  assert.equal(
    (await ask({ 'X-Panel-Page': '/' })).headers.get('location'),
    '/?reglages=capi-pr-15#capi-pr-15',
  )
  for (const page of ['/app/capi', 'https://evil.example'])
    assert.equal(
      (await ask({ 'X-Panel-Page': page })).headers.get('location'),
      '/app/capi?reglages=capi-pr-15#capi-pr-15',
    )
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-15.json'))
})

test('one look only: not a setting, not shown', async () => {
  await writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
    JSON.stringify({
      previews: previews.map((p) => ({ ...p, look: 'local' })),
      visual: previews.filter((p) => p.visual),
      projects: [
        {
          name: 'capi',
          label: 'Capi',
          looks: [{ value: 'local', label: 'Dév' }],
        },
      ],
    }),
  )
  try {
    const html = cardOf(await page('/app/capi?reglages=capi-pr-12'), 12)
    assert.doesNotMatch(html, /name="look"/)
    assert.match(html, /name="autoSignIn"/)
    assert.doesNotMatch(html, /Apparence/)
  } finally {
    await writeIndex()
  }
})

test('the looks come from the index; an unknown one is refused', async () => {
  const looks = [
    { value: 'staging', label: 'Staging' },
    { value: 'local', label: 'Dév' },
    { value: 'Bad Value', label: 'x' },
    { value: 'production', label: '<b>Prod</b>' },
  ]
  await writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
    JSON.stringify({
      previews,
      visual: previews.filter((p) => p.visual),
      projects: [{ name: 'capi', label: 'Capi', looks }],
    }),
  )
  try {
    const html = cardOf(await page('/app/capi?reglages=capi-pr-12'), 12)
    // One button per look; its own (production, asked before) is pressed.
    assert.match(html, /name="look" value="production" aria-pressed="true"/)
    assert.match(html, /name="look" value="staging" aria-pressed="false"/)
    assert.match(html, /&lt;b&gt;Prod/)
    assert.doesNotMatch(html, /Bad Value/)
    assert.equal((await post('/pr/capi/12', 'look=local')).status, 303)
    assert.equal((await request(12)).look, 'local')
    assert.equal((await post('/pr/capi/12', 'look=preview')).status, 400)
  } finally {
    await writeIndex()
  }
})

test('a post from another origin, or without one, is refused', async () => {
  assert.equal(
    (
      await post('/pr/capi/13', 'look=production', {
        Origin: 'https://evil.example',
      })
    ).status,
    403,
  )
  const res = await fetch(base + '/pr/capi/13', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'look=production',
  })
  assert.equal(res.status, 403)
  assert.ok(
    !(await readdir(process.env.PANEL_REQUESTS_DIR)).includes(
      'capi-pr-13.json',
    ),
  )
})

test('only the allow-listed settings, for a running preview', async () => {
  assert.equal((await post('/pr/capi/13', 'look=prod-data')).status, 400)
  assert.equal(
    (await post('/pr/capi/13', 'DATABASE_URL=postgres://x/finances')).status,
    400,
  )
  assert.equal((await post('/pr/capi/99', 'look=production')).status, 404)
  assert.equal((await post('/pr/capi/..%2F12', 'look=production')).status, 404)
  assert.equal(
    (
      await post('/pr/capi/13', 'look=production', {
        'Content-Type': 'application/json',
      })
    ).status,
    415,
  )
  assert.equal((await post('/pr/capi/13', 'x='.padEnd(2000, 'a'))).status, 413)
})

const EXPO =
  'exp://u.expo.dev/6a6abb04-faf4-4b92-8cde-3fb830de6766?runtime-version=exposdk%3A58.0.0&channel-name=pr-'
const withExpo = (number, expo, extra) =>
  preview(number, {
    expo: { state: 'ready', url: EXPO + number, commit: 'abcdef0', ...expo },
    ...extra,
  })

test('the phone app: open it, publish it again, remove it', async () => {
  await writeIndex([
    withExpo(60, { needsPreview: true }),
    withExpo(61, { needsPreview: true }, { state: 'idle' }),
    withExpo(62, { state: 'none', url: '', commit: '' }, { state: 'idle' }),
    withExpo(63, { state: 'building', behind: true }),
    withExpo(64, { state: 'failed', url: '' }),
    withExpo(65, { state: 'cut', url: '' }),
    withExpo(66, { behind: true }),
    // Another pull request's channel, or another site: no link.
    withExpo(67, { url: EXPO + '60' }),
    withExpo(68, { url: 'https://evil.example/pr-68' }),
    preview(69),
  ])
  try {
    const html = await page('/app/capi')
    const link = (n) => `href="${EXPO.replace('&', '&amp;')}${n}"`
    const opened = async (n) =>
      cardOf(await page(`/app/capi?reglages=capi-pr-${n}`), n)
    // The app has its own row in the bar, apart from the server's: it opens
    // on a phone, and its bin removes it.
    const ready = cardOf(html, 60)
    assert.match(ready, /class="btn primary open"[^>]*aria-label="Ouvrir le site">Ouvrir /)
    assert.match(
      ready,
      /class="btn primary expo-open" href="exp:[^"]*" aria-label="Ouvrir l'app">Ouvrir /,
    )
    assert.ok(ready.includes(link(60)))
    // A computer cannot open Expo Go: the code to scan.
    assert.match(
      ready,
      /class="btn primary expo-scan" href="https:\/\/qr\.expo\.dev\/eas-update\?projectId=[^"]*" target="_blank" rel="noreferrer">.*Code QR/,
    )
    assert.match(
      ready,
      /name="expo" value="cut" class="btn second" aria-label="Supprimer l'app Expo"/,
    )
    assert.doesNotMatch(ready, /value="publish"|Démarre d'abord/)
    // Publishing it again is behind the dots.
    assert.match(await opened(60), /Régénérer Expo[^]*value="publish"/)
    // Without its server: the link too, and what it needs.
    assert.ok(cardOf(html, 61).includes(link(61)))
    assert.match(cardOf(html, 61), /Démarre d'abord le site/)
    assert.match(cardOf(html, 61), /value="cut"/)
    // Off and never published: one line, the app is created behind the dots.
    assert.match(html, /class="card flat" id="capi-pr-62"/)
    assert.doesNotMatch(html, /class="card flat" id="capi-pr-6[01345]"/)
    assert.match(
      cardOf(html, 62),
      /name="preview" value="on" class="btn start" aria-label="Démarrer le serveur"/,
    )
    assert.doesNotMatch(cardOf(html, 62), /name="expo"/)
    assert.match(
      await opened(62),
      /name="expo" value="publish"[^>]*aria-label="Créer l'app Expo"/,
    )
    assert.doesNotMatch(cardOf(html, 62), /exp:\/\//)
    // On its way: the version before stays open, nothing to ask twice.
    assert.ok(cardOf(html, 63).includes(link(63)))
    assert.match(cardOf(html, 63), /Mise à jour, <span class="wait-left">~3 min/)
    assert.doesNotMatch(await opened(63), /value="publish"/)
    assert.match(cardOf(html, 64), /value="publish" class="btn start" aria-label="Réessayer l'app Expo"/)
    assert.match(cardOf(html, 65), /class="btn start" aria-label="Créer l'app Expo"/)
    assert.match(
      await opened(66),
      /Régénérer Expo <span class="tile-why">en retard</,
    )
    for (const n of [67, 68])
      assert.doesNotMatch(await opened(n), /exp:\/\/|evil/)
    assert.doesNotMatch(await opened(69), /Expo/)
    assert.ok((await page('/tester/capi/60')).includes(link(60)))

    assert.equal((await post('/pr/capi/62', 'expo=publish')).status, 303)
    const asked = await request(62)
    assert.equal(asked.expo.do, 'publish')
    assert.match(asked.expo.id, /^[0-9a-f]{12}$/)
    // Shown at once, before the engine sends it.
    assert.match(await opened(62), /Création, <span class="wait-left">~3 min/)
    assert.doesNotMatch(await opened(62), /name="expo"/)
    await post('/pr/capi/60', 'expo=cut')
    const cutting = await opened(60)
    assert.match(cutting, /Suppression…/)
    assert.doesNotMatch(cutting, /exp:\/\//)
    // A setting changed meanwhile keeps the ask.
    await post('/pr/capi/60', 'autoSignIn=off')
    assert.equal((await request(60)).expo.do, 'cut')
    assert.equal((await post('/pr/capi/60', 'expo=delete')).status, 400)
    // A project without a phone app.
    assert.equal((await post('/pr/capi/69', 'expo=publish')).status, 400)
    // No merge token: the links stay, nothing can be asked.
    await writeIndex([withExpo(61), withExpo(62, { state: 'none', url: '' })], {
      enabled: false,
    })
    const off = await page('/app/capi?reglages=capi-pr-61')
    assert.ok(cardOf(off, 61).includes(link(61)))
    assert.doesNotMatch(off, /name="expo"/)
    assert.match(cardOf(off, 61), /Jeton GitHub à renouveler/)
  } finally {
    for (const n of [60, 62])
      await rm(join(process.env.PANEL_REQUESTS_DIR, `capi-pr-${n}.json`))
    await writeIndex()
  }
})

test('nextRequest keeps nothing outside the allow-list from the old file', () => {
  const next = nextRequest(
    { look: 'production', DATABASE_URL: 'x', autoSignIn: 'yes', reset: '../x' },
    new URLSearchParams('autoSignIn=on'),
  )
  assert.deepEqual(next, { look: 'production', autoSignIn: true })
  // Only the looks the index offers.
  assert.equal(
    nextRequest({}, new URLSearchParams('look=local'), {
      looks: ['staging', 'local'],
    }).look,
    'local',
  )
  assert.equal(nextRequest({}, new URLSearchParams('look=local')), null)
})

test('the page has its own home-screen icon and manifest', async () => {
  const html = await (await fetch(base + '/app/capi')).text()
  assert.match(
    html,
    /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png\?v=[0-9a-f]{8}">/,
  )
  assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/)
  assert.match(html, /apple-mobile-web-app-title" content="Aperçus"/)
  const icon = await fetch(base + '/apple-touch-icon.png')
  assert.equal(icon.status, 200)
  assert.equal(icon.headers.get('content-type'), 'image/png')
  const bytes = Buffer.from(await icon.arrayBuffer())
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
  assert.equal(bytes.readUInt32BE(16), 180)
  assert.equal(
    (await fetch(base + '/apple-touch-icon-precomposed.png')).status,
    200,
  )
  const res = await fetch(base + '/manifest.webmanifest')
  assert.match(
    res.headers.get('content-security-policy'),
    /manifest-src 'self'/,
  )
  const manifest = await res.json()
  assert.equal(manifest.name, 'Aperçus')
  assert.equal(manifest.display, 'standalone')
  // The address changes with the drawing, so no browser keeps an old icon.
  assert.match(
    manifest.icons[0].src,
    /^\/apple-touch-icon\.png\?v=[0-9a-f]{8}$/,
  )
  assert.equal((await fetch(base + manifest.icons[0].src)).status, 200)
})

const page = async (path = '/app/capi') => (await fetch(base + path)).text()
const cardOf = (html, n) =>
  html.split(`id="capi-pr-${n}"`)[1].split('</article>')[0]

test('a pull request waiting for review: Fusionner, and Corriger to its thread', async () => {
  const html = await page('/app/capi')
  assert.match(
    cardOf(html, 14),
    /class="btn merge" href="\/app\/capi\?merge=capi-pr-14#capi-pr-14"><svg[^>]*>.*?<\/svg>Fusionner/,
  )
  assert.match(cardOf(html, 14), /^ data-state="up" data-tone="review" data-word="À valider"/)
  // Corriger is behind the three dots.
  const opened = async (n) =>
    cardOf(await page(`/app/capi?reglages=capi-pr-${n}`), n)
  assert.doesNotMatch(cardOf(html, 14), /Corriger/)
  assert.ok(
    (await opened(14)).includes(`href="${THREAD}" target="_blank" rel="noopener" aria-label="Corriger"`),
  )
  // No tested commit yet (a new one is building): Fusionner greyed out; a link
  // that is not a Claude thread is never shown, the pull request is.
  assert.doesNotMatch(cardOf(html, 15), /merge=capi-pr-15/)
  assert.match(
    cardOf(html, 15),
    /<span class="btn off" aria-disabled="true">Nouvelle version/,
  )
  assert.match(
    await opened(15),
    /href="https:\/\/github.com\/GregoireBDN\/capi\/pull\/15" target="_blank" rel="noopener" aria-label="Corriger"/,
  )
  assert.doesNotMatch(html + (await opened(15)), /evil\.example/)
  // Not waiting for the owner: no Fusionner, its state says it; Corriger stays.
  assert.doesNotMatch(cardOf(html, 13), /Fusionner/)
  assert.doesNotMatch(cardOf(html, 13), /class="btn (merge|off)"/)
  assert.match(cardOf(html, 13), /s-ready[^]*En marche/)
  assert.match(await opened(13), /Corriger/)
  assert.doesNotMatch(cardOf(html, 13), /merge=capi-pr-13/)
})

test('Fusionner confirms the tested commit first', async () => {
  const html = cardOf(await page('/app/capi?merge=capi-pr-14'), 14)
  assert.match(
    html,
    new RegExp(
      `Fusionner la version testée <code>aaaaaaa</code> \\?.*<button name="merge" value="${SHA14}" class="btn merge">`,
      's',
    ),
  )
})

test('a merge is written with the tested commit and the tailnet address from the proxy', async () => {
  const res = await post('/pr/capi/14', `merge=${SHA14}`, {
    'X-Forwarded-For': '100.101.102.103',
  })
  assert.equal(res.status, 303)
  const { merge } = await request(14)
  assert.match(merge.id, /^[0-9a-f]{12}$/)
  assert.deepEqual(
    { ...merge, id: 'x' },
    { id: 'x', sha: SHA14, client: '100.101.102.103' },
  )
  // A setting changed meanwhile keeps the merge asked.
  await post('/pr/capi/14', 'look=production')
  assert.deepEqual((await request(14)).merge, merge)
  // Not answered yet: the card says it is on its way and refreshes.
  const html = await page('/app/capi')
  assert.match(html, /http-equiv="refresh"/)
  assert.doesNotMatch(cardOf(html, 14), /merge=capi-pr-14/)
  assert.match(
    cardOf(html, 14),
    /<span class="btn off" aria-disabled="true">Envoi</,
  )
})

test('the client address: last X-Forwarded-For entry, tailnet only, from the proxy only', async () => {
  const client = async (xff) => {
    await post('/pr/capi/14', `merge=${SHA14}`, { 'X-Forwarded-For': xff })
    return (await request(14)).merge.client
  }
  assert.equal(await client('192.168.1.2'), null)
  assert.equal(await client('100.101.102.104, 192.168.1.2'), null)
  assert.equal(await client('8.8.8.8, 100.101.102.104'), '100.101.102.104')
  assert.equal(await client('fd7a:115c:a1e0::12'), 'fd7a:115c:a1e0::12')
  // Another container on the proxy network can't pass as the owner's phone.
  process.env.PANEL_TRUSTED_PROXY = '10.9.9.9'
  try {
    assert.equal(await client('100.101.102.103'), null)
  } finally {
    process.env.PANEL_TRUSTED_PROXY = '127.0.0.1'
  }
  assert.ok(isTailnet('100.64.0.1') && isTailnet('100.127.255.254'))
  assert.ok(
    !isTailnet('100.128.0.1') &&
      !isTailnet('fd7a:115c:a1e1::1') &&
      !isTailnet('x'),
  )
})

test('a merge only for the tested commit of a pull request waiting for review', async () => {
  assert.equal(
    (await post('/pr/capi/13', `merge=${'b'.repeat(40)}`)).status,
    400,
  )
  assert.equal((await post('/pr/capi/14', 'merge=../x')).status, 400)
  const before = (await request(14)).merge
  const moved = await post('/pr/capi/14', `merge=${'c'.repeat(40)}`)
  assert.equal(moved.status, 303)
  assert.deepEqual((await request(14)).merge, before)
  assert.equal(
    (
      await post('/pr/capi/14', `merge=${SHA14}`, {
        Origin: 'https://evil.example',
      })
    ).status,
    403,
  )
  await writeIndex(previews, {
    enabled: false,
    expires: '2026-11-01',
    expiresSoon: true,
  })
  try {
    assert.equal((await post('/pr/capi/14', `merge=${SHA14}`)).status, 409)
    assert.match(
      await page('/app/capi'),
      /class="notice".*Jeton GitHub expiré : la fusion est coupée\./,
    )
    assert.doesNotMatch(cardOf(await page('/app/capi'), 14), /merge=capi-pr-14/)
    assert.match(cardOf(await page('/app/capi'), 14), /class="btn off"/)
  } finally {
    await writeIndex()
  }
})

test("preview.sh's answer shows on the card; the token's expiry a month ahead", async () => {
  const { merge } = await request(14)
  const answered = previews.map((p) =>
    p.number === 14
      ? {
          ...p,
          look: 'production',
          merge: { id: merge.id, outcome: 'new-commit', at: '' },
        }
      : p,
  )
  await writeIndex(answered, {
    enabled: true,
    expires: '2026-12-20',
    expiresSoon: true,
  })
  try {
    const html = await page('/app/capi')
    assert.match(
      cardOf(html, 14),
      /<p class="note merge-note">.*Nouvelle version.*Fusionner<\/a>/s,
    )
    assert.match(html, /Le jeton GitHub expire le 20 déc\./)
  } finally {
    await writeIndex()
  }
})

test('previews on demand: every pull request is listed, started and stopped from its card', async () => {
  const slots = { auto: 3, max: 6, last: null }
  const write = (list, last = null) =>
    writeFile(
      join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
      JSON.stringify({
        projects: PROJECTS,
        previews: list,
        visual: [],
        mergeToken: { enabled: true, expires: '', expiresSoon: false },
        slots: { ...slots, last },
      }),
    )
  const list = [
    preview(30),
    preview(31, { state: 'starting' }),
    preview(32, { state: 'queued', version: '' }),
    preview(33, { state: 'idle', version: '', title: 'Sans <aperçu>' }),
    preview(34, { state: 'no-image', version: '' }),
  ]
  await write(list)
  const html = await (await fetch(base + '/app/capi')).text()
  const cardOf = (page, n) =>
    page.split(`id="capi-pr-${n}"`)[1].split('</article>')[0]
  // The places, under the apps and above the list: two of six, the pull requests without a preview don't count.
  assert.match(html, /<b>2 places prises sur 6<\/b>/)
  assert.equal(html.match(/<i class="on">/g).length, 4)
  assert.match(html, /aria-label="2 aperçus">2</)
  assert.match(html, />En attente <span>[\s\S]*>Éteints <span>/)
  // Never opened: its state, its title, and what starts its server.
  assert.match(cardOf(html, 33), /^ data-state="idle" data-tone="off"/)
  assert.match(cardOf(html, 33), /Sans &lt;aperçu&gt;/)
  assert.match(
    cardOf(html, 33),
    /<button name="preview" value="on" class="btn start" aria-label="Démarrer le serveur"/,
  )
  assert.doesNotMatch(cardOf(html, 33), /\/ouvrir\/|value="off"/)
  // Running, starting or queued: it can be stopped.
  assert.match(
    cardOf(html, 30),
    /Ouvrir le site[^]*name="preview" value="off" class="btn second" aria-label="Arrêter le serveur"/,
  )
  assert.match(cardOf(html, 31), /name="preview" value="off".*Arrêter/)
  assert.match(cardOf(html, 32), /En attente d'une place/)
  assert.match(cardOf(html, 32), /name="preview" value="off".*Retirer/)
  assert.match(cardOf(html, 34), /Pas d'images pour ce commit/)

  const started = await post('/pr/capi/33', 'preview=on')
  assert.equal(started.status, 303)
  const asked = await request(33)
  assert.equal(asked.preview.want, 'on')
  assert.ok(Math.abs(asked.preview.at - Date.now() / 1000) < 5)
  const waiting = await (await fetch(base + '/app/capi')).text()
  assert.match(cardOf(waiting, 33), /Démarrage, <span class="wait-left">/)
  assert.doesNotMatch(cardOf(waiting, 33), /<button/)
  assert.match(waiting, /http-equiv="refresh" content="5"/)

  await post('/pr/capi/30', 'preview=off')
  assert.equal((await request(30)).preview.want, 'off')
  const stopping = await (await fetch(base + '/app/capi')).text()
  assert.match(cardOf(stopping, 30), /Arrêt…/)
  assert.doesNotMatch(cardOf(stopping, 30), /value="off"/)
  // A setting changed later keeps the ask; anything else is refused.
  await post('/pr/capi/30', 'autoSignIn=off')
  assert.deepEqual(Object.keys(await request(30)).sort(), [
    'autoSignIn',
    'preview',
  ])
  assert.equal((await post('/pr/capi/31', 'preview=maybe')).status, 400)
  assert.deepEqual(
    nextRequest(
      { preview: { want: 'on', at: 'x' } },
      new URLSearchParams('look=local'),
      { looks: ['local'] },
    ),
    { look: 'local' },
  )

  // Every place taken: starting one more names the preview that will wait.
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-33.json'))
  await write(list, { project: 'capi', number: 31 })
  const full = await (await fetch(base + '/app/capi')).text()
  assert.match(
    cardOf(full, 33),
    /href="\/app\/capi\?lancer=capi-pr-33#capi-pr-33"/,
  )
  assert.doesNotMatch(cardOf(full, 33), /<button/)
  const confirm = await (
    await fetch(base + '/app/capi?lancer=capi-pr-33')
  ).text()
  assert.match(
    cardOf(confirm, 33),
    /Toutes les places sont prises\. Démarrer celui-ci met en attente « Title 31 » \(#31\)/,
  )
  assert.match(cardOf(confirm, 33), /<button name="preview" value="on"/)
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-30.json'))
  await writeIndex()
})

test('asleep: « Démarrer le serveur » wakes it, « Fusionner » takes the tested commit', async () => {
  const sha = 'a'.repeat(40)
  const asleep = (n, extra = {}) =>
    preview(n, { state: 'asleep', want: 'off', ...extra })
  const slots = { auto: 3, max: 6, last: null, autoStart: 'none' }
  const writeAsleep = () =>
    writeFile(
      join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
      JSON.stringify({
        projects: PROJECTS,
        previews: [
          asleep(50, { review: true, sha }),
          asleep(51, { review: true, sha: '' }),
          asleep(52),
          preview(53),
        ],
        visual: [],
        mergeToken: { enabled: true, expires: '', expiresSoon: false },
        slots,
        sleepAfter: 5400,
      }),
    )
  await writeAsleep()
  const page = async (query = '') =>
    (await fetch(`${base}/app/capi${query}`)).text()
  const cardOf = (html, n) =>
    html.split(`id="capi-pr-${n}"`)[1].split('</article>')[0]
  const html = await page()
  assert.match(html, /<b>1 place prise sur 6<\/b>/)
  assert.match(html, /s'éteint seul 90 min après ta dernière ouverture/)
  // Those to validate stay on top, off or not.
  assert.match(html, /aria-label="2 à valider">2</)
  assert.ok(html.indexOf('capi-pr-51"') < html.indexOf('En marche <span>'))
  assert.ok(html.indexOf('Éteints <span>') < html.indexOf('id="capi-pr-52"'))
  assert.match(cardOf(html, 50), /À valider · éteint/)
  assert.match(cardOf(html, 50), /value="on" class="btn start" aria-label="Démarrer le serveur"/)
  assert.match(cardOf(html, 50), /\?merge=capi-pr-50#capi-pr-50/)
  assert.match(
    cardOf(await page('?merge=capi-pr-50'), 50),
    new RegExp(`name="merge" value="${sha}"`),
  )
  // Never tested as it is now: nothing to merge yet.
  assert.doesNotMatch(cardOf(html, 51), /merge/)
  assert.doesNotMatch(cardOf(html, 50), /value="off"/)

  // « Ouvrir » on a running one: the time is written, then the preview.
  const link = /href="([^"]*)"[^>]*>Ouvrir/.exec(cardOf(html, 53))[1]
  assert.equal(link, `${ORIGIN}/ouvrir/capi/53`)
  const go = (path) => fetch(base + path, { redirect: 'manual' })
  const opened = await go('/ouvrir/capi/53')
  assert.equal(opened.status, 303)
  assert.equal(
    opened.headers.get('location'),
    'https://capi-pr-53.gbodin.cloud/',
  )
  const { want, at } = (await request(53)).preview
  assert.equal(want, 'on')
  assert.ok(Math.abs(at - Date.now() / 1000) < 5)
  // One that sleeps: its card, and nothing is asked.
  const back = await go('/ouvrir/capi/52')
  assert.equal(back.headers.get('location'), '/app/capi#capi-pr-52')
  await assert.rejects(request(52))
  assert.equal((await go('/ouvrir/capi/999')).status, 404)
  // A test step: its page on the preview, never another address.
  await writeIndex()
  assert.equal(
    (await go('/ouvrir/capi/14?etape=1')).headers.get('location'),
    'https://capi-pr-14.gbodin.cloud/comptes',
  )
  assert.equal(
    (await go('/ouvrir/capi/14?etape=//evil.example')).headers.get('location'),
    'https://capi-pr-14.gbodin.cloud/',
  )
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-14.json'))
  await writeAsleep()

  // A start asked hours ago is over: its button is back, not a wait.
  const ask = (seconds) =>
    writeFile(
      join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-52.json'),
      JSON.stringify({
        preview: { want: 'on', at: Math.floor(Date.now() / 1000) - seconds },
      }),
    )
  await ask(2)
  assert.match(cardOf(await page(), 52), /Démarrage, <span class="wait-left">/)
  await ask(7300)
  assert.match(cardOf(await page(), 52), /value="on"/)
  for (const n of [52, 53])
    await rm(join(process.env.PANEL_REQUESTS_DIR, `capi-pr-${n}.json`))
  await writeIndex()
})

test('each state has its tag; only a ready preview can be opened', async () => {
  const says = (extra) => stateOf(preview(1, extra)).join(' ')
  assert.match(says({ state: 'building' }), /^wait.*Construction$/)
  assert.match(says({ state: 'removing' }), /^gone.*Suppression$/)
  assert.match(says({ state: 'build-failed' }), /^bad.*Échec des images$/)
  assert.match(says({ updating: true }), /^wait.*Prête · mise à jour$/)
  assert.match(says({}), /^ready.*Prête$/)
  assert.match(says({ review: true }), /^review.*À valider$/)
  assert.ok(inTransition(preview(1, { state: 'starting' })))
  assert.ok(!inTransition(preview(1)))

  await writeIndex([
    preview(20, {
      visual: true,
      labels: ['visuel'],
      state: 'building',
      since: '',
    }),
    preview(21, { visual: true, labels: ['visuel'], state: 'removing' }),
    preview(22, { visual: true, labels: ['visuel'] }),
  ])
  const html = await (await fetch(base + '/app/capi')).text()
  assert.match(html, /http-equiv="refresh" content="15"/)
  assert.match(html, /class="card gone" id="capi-pr-21"/)
  // While images build: the time left until the site opens.
  assert.match(
    html.split('id="capi-pr-20"')[1].split('</article>')[0],
    /Construction, <span class="wait-left">~7 min<.*<progress max="100" value="0"/s,
  )
  const opens = [
    ...html.matchAll(/href="[^"]*\/ouvrir\/capi\/(\d+)"[^>]*>Ouvrir/g),
  ].map((m) => m[1])
  assert.deepEqual(opens, ['22'])
  await writeIndex()
})

test('the time left: as the last starts took, from the tap, never below « Bientôt prête »', () => {
  const since = '2026-11-29T08:00:00Z'
  const at = Date.parse(since)
  const starting = preview(1, { state: 'starting', since, takes: 40 })
  assert.deepEqual(wait(starting), {
    word: 'Démarrage',
    since: at,
    takes: 40,
  })
  // Asked on the panel a few seconds before: counted from there.
  const asked = { preview: { want: 'on', at: at / 1000 - 6 } }
  assert.equal(wait(starting, asked).since, at - 6000)
  // An old ask says nothing of this start.
  const old = { preview: { want: 'on', at: at / 1000 - 600 } }
  assert.equal(wait(starting, old).since, at)
  // Images first, then the start; nothing timed yet: about 7 minutes.
  const building = preview(1, { state: 'building', since })
  assert.equal(wait(building).takes, 420)
  assert.equal(wait({ ...building, buildTakes: 200, takes: 40 }).takes, 240)
  assert.equal(wait(preview(1)), null)
  assert.equal(about(240), '~4 min')
  assert.equal(about(38), '~40 s')
  assert.equal(about(1), '~5 s')
})

test('a start says its steps; a failure says why and can be tried again', async () => {
  const since = new Date(Date.now() - 60_000).toISOString()
  const run = 'https://github.com/GregoireBDN/capi/actions/runs/12'
  await writeIndex([
    preview(71, { state: 'starting', since, step: 'data' }),
    preview(72, { state: 'failed', since, why: 'health' }),
    preview(73, { state: 'build-failed', run }),
    preview(74, { state: 'build-failed', run: 'https://evil.example/' }),
    preview(75, { state: 'starting', since }),
  ])
  const page = async () => (await fetch(base + '/app/capi')).text()
  const html = await page()
  assert.match(cardOf(html, 71), /Données, <span class="wait-left">/)
  assert.match(cardOf(html, 75), /Démarrage, <span class="wait-left">/)
  assert.match(cardOf(html, 72), /le site n&#39;a pas répondu/)
  assert.match(cardOf(html, 72), /name="preview" value="on".*Réessayer/)
  assert.match(cardOf(html, 73), /actions\/runs\/12" target/)
  assert.doesNotMatch(cardOf(html, 73), /Réessayer/)
  assert.doesNotMatch(html, /evil/)
  await post('/pr/capi/72', 'preview=on')
  assert.match(cardOf(await page(), 72), /class="thing s-wait wait" data-thing="site"/)
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-72.json'))
  await writeIndex()
})

test('a running preview says when it turns off, and can be prolonged near the end', async () => {
  const file = join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-13.json')
  const html = async (ago) => {
    const at = Math.floor(Date.now() / 1000) - ago
    await writeFile(file, JSON.stringify({ preview: { want: 'on', at } }))
    return cardOf(await (await fetch(base + '/app/capi')).text(), 13)
  }
  const early = await html(0)
  assert.match(early, /S'éteint dans <span data-until="\d+">2 h</)
  assert.doesNotMatch(early, /Prolonger/)
  assert.match(
    await html(6000),
    />20 min<.*name="preview" value="on".*Prolonger/,
  )
  await rm(file)
  assert.equal(lasts(4800), '1 h 20')
  assert.equal(lasts(3900), '1 h 05')
  assert.equal(lasts(10), '1 min')
})

test('« Tout arrêter » stops what holds a place, and nothing from elsewhere', async () => {
  await writeIndex([
    preview(81),
    preview(82, { state: 'queued' }),
    preview(83, { state: 'asleep' }),
    preview(84, { state: 'building' }),
  ])
  assert.equal(
    (await post('/arreter', 'tout=1', { Origin: 'https://evil.example' }))
      .status,
    403,
  )
  const res = await post('/arreter', 'tout=1', { 'X-Panel-Page': '/app/capi' })
  assert.equal(res.headers.get('location'), '/app/capi')
  for (const n of [81, 82]) {
    assert.equal((await request(n)).preview.want, 'off')
    await rm(join(process.env.PANEL_REQUESTS_DIR, `capi-pr-${n}.json`))
  }
  await assert.rejects(request(83))
  await assert.rejects(request(84))
  await writeIndex()
})

test('find one: search, pin, and the older ones folded', async () => {
  const now = Math.floor(Date.now() / 1000)
  const off = Array.from({ length: 8 }, (_, i) =>
    preview(90 + i, {
      state: 'idle',
      updated: now - i * 7200 - 7200,
      title: i === 7 ? 'Dépenses <b>partagées</b>' : `Titre ${i}`,
    }),
  )
  await writeIndex([preview(12), ...off])
  const page = async (query = '') =>
    (await fetch(`${base}/app/capi${query}`)).text()
  const ids = (html) =>
    [...html.matchAll(/id="capi-pr-(\d+)"/g)].map((m) => Number(m[1]))
  const html = await page()
  assert.deepEqual(ids(html), [12, 90, 91, 92, 93, 94])
  assert.match(html, /href="\/app\/capi\?tous=1" data-plain>Voir les 3 autres/)
  assert.match(cardOf(html, 90), /data-at="\d+">il y a 2 h</)
  assert.equal(ids(await page('?tous=1')).length, 9)
  // One whose tiles are open is never folded.
  assert.ok(ids(await page('?reglages=capi-pr-97')).includes(97))
  // Accents, capitals, number; what is typed is escaped.
  assert.deepEqual(ids(await page('?q=DEPENSES%20partag')), [97])
  assert.deepEqual(ids(await page('?q=%2393')), [93])
  assert.match(await page('?q=%22%3E%3Cb%3E'), /Rien pour « &quot;&gt;&lt;b&gt; »/)
  // Pinned: first, in its own group, kept with the other settings.
  const res = await post('/pr/capi/96', 'pin=on', {
    'X-Panel-Page': '/?q=titre&tous=1',
  })
  assert.equal(res.headers.get('location'), '/?q=titre&tous=1#capi-pr-96')
  await post('/pr/capi/96', 'autoSignIn=off')
  assert.equal((await request(96)).pin, true)
  const pinned = await page()
  assert.deepEqual(ids(pinned).slice(0, 2), [96, 12])
  assert.match(pinned, /Épinglés <span>/)
  await post('/pr/capi/96', 'pin=off')
  assert.equal((await request(96)).pin, undefined)
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-96.json'))
  await writeIndex()
  assert.equal(ago(30), "à l'instant")
  assert.equal(ago(600), 'il y a 10 min')
  assert.equal(ago(200_000), 'il y a 2 j')
})

test('« Démarrer, puis ouvrir »: a tab that waits, then the site', async () => {
  const write = (extra) =>
    writeIndex([preview(12), preview(85, { takes: 40, ...extra })])
  await write({ state: 'idle' })
  const go = (path, headers) =>
    fetch(base + path, { redirect: 'manual', headers })
  const list = async (path = '/app/capi') => (await go(path)).text()
  assert.match(
    cardOf(await list('/app/capi?reglages=capi-pr-85'), 85),
    /\/lancer\/capi\/85" target="_blank" rel="noopener" aria-label="Démarrer, puis ouvrir le site"/,
  )
  const evil = await go('/lancer/capi/85', { 'sec-fetch-site': 'cross-site' })
  assert.equal(evil.status, 403)
  const res = await go('/lancer/capi/85')
  assert.equal(res.headers.get('location'), '/attendre/capi/85')
  assert.equal((await request(85)).preview.want, 'on')
  const waiting = await (await go('/attendre/capi/85')).text()
  assert.match(waiting, /class="wait-left">~40 s/)
  assert.doesNotMatch(waiting, /data-go/)
  // On its way: at the bottom of every list, the other app's too.
  assert.match(await list('/app/temply'), /class="soon wait"[^>]*capi-pr-85/)
  const stop = await post('/pr/capi/85', 'preview=off', {
    'X-Panel-Page': '/attendre/capi/85',
  })
  assert.equal(stop.headers.get('location'), '/attendre/capi/85')
  await rm(join(process.env.PANEL_REQUESTS_DIR, 'capi-pr-85.json'))
  await write({ state: 'up' })
  assert.match(
    await (await go('/attendre/capi/85')).text(),
    /data-go="\/ouvrir\/capi\/85"/,
  )
  assert.equal((await go('/attendre/capi/999')).status, 404)
  await writeIndex()
})

test('a card with test steps links to its test page; one without does not', async () => {
  const opened = (n) => page(`/app/capi?reglages=capi-pr-${n}`)
  assert.match(
    await opened(14),
    /Tester <span class="tile-why">2 étapes<[^]*href="\/tester\/capi\/14"/,
  )
  assert.doesNotMatch(await opened(12), /href="\/tester\//)
})

test('the test page: numbered steps, expected result apart, path on the preview, Fusionner', async () => {
  const res = await fetch(base + '/tester/capi/14')
  const html = await res.text()
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/)
  assert.match(html, /<p class="step-do">Comptes › touche un compte<\/p>/)
  assert.match(
    html,
    /<p class="step-see"><svg[^>]*>.*?<\/svg><span>la liste tient<\/span><\/p>/,
  )
  assert.match(
    html,
    /href="https:\/\/apercus\.gbodin\.cloud\/ouvrir\/capi\/14\?etape=1"/,
  )
  assert.match(html, /Budget &lt;b&gt;gras&lt;\/b&gt;/)
  assert.doesNotMatch(html, /javascript:/)
  // The panel's own script only: it keeps the steps ticked.
  assert.deepEqual(html.match(/<script[^>]*>/g), [
    '<script src="/panel.js" defer>',
  ])
  assert.match(html, /data-step="1"/)
  assert.match(html, /href="\/app\/capi\?merge=capi-pr-14#capi-pr-14"/)
  assert.equal((html.match(/class="step"/g) ?? []).length, 2)
})

test('the test page of a preview without steps or unknown', async () => {
  const html = await (await fetch(base + '/tester/capi/12')).text()
  assert.match(html, /Pas d&#39;étapes/)
  assert.doesNotMatch(html, /Fusionner/)
  assert.equal((await fetch(base + '/tester/capi/99')).status, 404)
  assert.equal((await fetch(base + '/tester/capi/..%2Fx')).status, 404)
})

test('testSteps keeps at most 8 steps of 200 characters', () => {
  const steps = testSteps({
    steps: Array.from({ length: 12 }, () => ({ text: 'x'.repeat(300) })),
  })
  assert.equal(steps.length, 8)
  assert.equal(steps[0].action.length, 200)
  assert.deepEqual(testSteps({ steps: 'nope' }), [])
})

test('nextCheck: seconds left, a sync on, late, or nothing to say', () => {
  const at = Date.parse('2026-11-29T10:00:00Z')
  const index = { checkedAt: '2026-11-29T10:00:00Z', checkEvery: 30 }
  assert.deepEqual(nextCheck(index, at + 12_000), {
    state: 'soon',
    seconds: 23,
    of: 35,
  })
  // A clock a little ahead never shows more than one interval.
  assert.equal(nextCheck(index, at - 60_000).seconds, 35)
  assert.deepEqual(nextCheck(index, at + 40_000), { state: 'running' })
  assert.deepEqual(nextCheck(index, at + 9 * 60_000), { state: 'running' })
  assert.deepEqual(nextCheck(index, at + 12 * 60_000), {
    state: 'late',
    minutes: 12,
  })
  assert.equal(nextCheck({}, at), null)
  assert.equal(nextCheck({ checkedAt: 'soon' }, at), null)
  // An odd interval falls back to the timer's 30 s.
  assert.equal(nextCheck({ ...index, checkEvery: '<b>' }, at).of, 35)
  assert.equal(refreshAfter({ state: 'soon', seconds: 23, of: 35 }), 25)
  assert.equal(refreshAfter({ state: 'running' }), 10)
  assert.equal(refreshAfter({ state: 'late', minutes: 12 }), 60)
  assert.equal(refreshAfter(null), null)
})

test('the page says nothing of the next check, only that the list is late', async () => {
  // A preview with nothing on its way: only the next check refreshes the page.
  const quiet = [preview(90, { visual: true, labels: ['visuel'] })]
  const at = new Date(Date.now() - 10_000).toISOString().slice(0, 19) + 'Z'
  await writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
    JSON.stringify({
      projects: PROJECTS,
      previews: quiet,
      visual: quiet,
      checkedAt: at,
      checkEvery: 30,
    }),
  )
  try {
    let html = await (await fetch(base + '/app/capi')).text()
    // Without its script the page reloads just after the next check.
    const after = Number(
      /<noscript><meta http-equiv="refresh" content="(\d+)"><\/noscript>/.exec(
        html,
      )?.[1],
    )
    assert.ok(after >= 22 && after <= 28, String(after))
    // No countdown: the stream keeps the page up to date.
    assert.doesNotMatch(html, /class="sync|next\.css|Prochaine vérification/)
    assert.match(html, /<span class="lost" role="status" hidden>/)
    assert.doesNotMatch(html, /style=|<script>/)

    await writeFile(
      join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
      JSON.stringify({
        projects: PROJECTS,
        previews: quiet,
        visual: quiet,
        checkedAt: '2026-01-01T00:00:00Z',
        checkEvery: 30,
      }),
    )
    html = await (await fetch(base + '/app/capi')).text()
    assert.match(
      html,
      /class="notice late-note">.*La liste n&#39;a pas été vérifiée depuis \d+ min\./,
    )
    assert.doesNotMatch(html, /next\.css/)
    assert.match(html, /<meta http-equiv="refresh" content="60">/)
  } finally {
    await writeIndex()
  }
  // An index without checkedAt (an older preview.sh): no notice.
  assert.doesNotMatch(
    await (await fetch(base + '/app/capi')).text(),
    /late-note/,
  )
})

test('the apps: one tab per project, its logo or its letter, what waits there', async () => {
  await mkdir(join(process.env.PANEL_PUBLIC_DIR, 'logos'), { recursive: true })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
  await writeFile(join(process.env.PANEL_PUBLIC_DIR, 'logos/capi.svg'), svg)
  await writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'index.json'),
    JSON.stringify({
      projects: [
        { name: 'capi', label: 'Capi', logo: 'capi.svg' },
        { name: 'temply', label: 'Temply <b>', logo: '../../etc/x.svg' },
        { name: '../x', label: 'Bad' },
      ],
      previews: [
        ...previews,
        preview(16, { state: 'building' }),
        preview(17, { state: 'failed' }),
      ],
      visual: [],
    }),
  )
  try {
    const html = await page('/')
    assert.match(
      html,
      /href="\/app\/capi">\s*<img class="logo" src="\/logos\/capi\.svg"/,
    )
    // Its count: those waiting for the owner, in yellow; else those
    // that run, and nothing when there are none.
    assert.match(html, /<span class="count attn" aria-label="2 à valider">2</)
    assert.equal(html.match(/class="count/g).length, 2)
    // « Tout » is the page itself: every card, each with its app's logo.
    assert.match(html, /<a class="app-tab" href="\/" aria-current="page">/)
    assert.match(
      cardOf(html, 12),
      /<a class="meta" [^>]*><img class="logo" src="\/logos\/capi\.svg"[^>]*><span>#12</,
    )
    // No valid logo: its letter. Nothing to show: still in the menu.
    assert.match(html, /<span class="logo letter" aria-hidden="true">T</)
    assert.match(html, /Temply &lt;b&gt;/)
    assert.doesNotMatch(html, /Bad|etc\/x|class="back"|<script>/)

    const image = await fetch(base + '/logos/capi.svg')
    assert.equal(image.headers.get('content-type'), 'image/svg+xml')
    assert.match(
      image.headers.get('content-security-policy'),
      /default-src 'none'/,
    )
    assert.equal(await image.text(), svg)
    for (const path of [
      '/logos/other.png',
      '/logos/..%2Findex.json',
      '/app/other',
      '/app/..%2Fx',
    ])
      assert.equal((await fetch(base + path)).status, 404)
    assert.match(await page('/app/temply'), /Aucun aperçu pour Temply/)
  } finally {
    await writeIndex()
  }
})

test('two projects: a page each and both on « Tout », the same number never mixed up', async () => {
  const other = preview(12, {
    project: 'temply',
    label: 'Temply #12',
    title: 'Connexion',
    url: 'https://temply-pr-12.gbodin.cloud',
  })
  await writeIndex([...previews, other])
  try {
    const capi = await page('/app/capi')
    const temply = await page('/app/temply')
    assert.doesNotMatch(capi, /temply-pr-12/)
    assert.doesNotMatch(temply, /capi-pr-/)
    assert.match(
      temply,
      /<a class="app-tab" href="\/app\/temply" aria-current="page">/,
    )
    const all = await page('/')
    assert.match(all, /id="capi-pr-12"/)
    assert.match(all, /id="temply-pr-12"/)
    assert.match(
      temply,
      /href="https:\/\/apercus\.gbodin\.cloud\/ouvrir\/temply\/12" target="_blank" rel="noopener" aria-label="Ouvrir le site">Ouvrir/,
    )

    const before = await request(12)
    const res = await post('/pr/temply/12', 'autoSignIn=off')
    assert.equal(
      res.headers.get('location'),
      '/app/temply?reglages=temply-pr-12#temply-pr-12',
    )
    assert.deepEqual(await request(12, 'temply'), { autoSignIn: false })
    assert.deepEqual(await request(12), before)

    assert.equal((await post('/pr/temply/13', 'look=staging')).status, 404)
    assert.equal((await post('/pr/other/12', 'look=staging')).status, 404)
    assert.equal((await post('/pr/12', 'look=staging')).status, 404)
    // From the steps, back to the card of its project.
    assert.match(
      await page('/tester/temply/12'),
      /class="back" href="\/app\/temply#temply-pr-12"/,
    )
  } finally {
    await writeIndex()
  }
})

test('the fonts come from the panel itself, nothing else from its folder', async () => {
  const res = await fetch(base + '/fonts/Archivo-Variable.woff2')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'font/woff2')
  assert.match(res.headers.get('content-security-policy'), /font-src 'self'/)
  assert.equal(
    Buffer.from(await res.arrayBuffer())
      .subarray(0, 4)
      .toString(),
    'wOF2',
  )
  for (const path of [
    '/fonts/README.md',
    '/fonts/..%2Fserver.mjs',
    '/fonts/other.woff2',
  ])
    assert.equal((await fetch(base + path)).status, 404)
  // Every font the stylesheet names is one the panel serves.
  const css = await (await fetch(base + '/panel.css')).text()
  const fonts = [...css.matchAll(/url\('(\/fonts\/[^']+)'\)/g)].map((m) => m[1])
  assert.equal(fonts.length, 3)
  for (const font of fonts) assert.equal((await fetch(base + font)).status, 200)
})

test("the stream says when the index or a request changed; the script is the panel's own", async () => {
  const script = await fetch(base + '/panel.js')
  assert.equal(
    script.headers.get('content-type'),
    'text/javascript; charset=utf-8',
  )
  assert.match(await script.text(), /new EventSource\('\/events'\)/)

  const stop = new AbortController()
  const res = await fetch(base + '/events', { signal: stop.signal })
  assert.equal(res.status, 200)
  assert.equal(
    res.headers.get('content-type'),
    'text/event-stream; charset=utf-8',
  )
  const reader = res.body.getReader()
  const text = new TextDecoder()
  const until = async (pattern) => {
    let got = ''
    while (!pattern.test(got)) {
      const { value, done } = await reader.read()
      if (done) break
      got += text.decode(value)
    }
    return got
  }
  try {
    assert.match(await until(/retry/), /^retry: 3000\n\n/)
    // Let it look at the files once, then change the index.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await writeIndex([preview(30)])
    assert.match(await until(/change/), /event: change\ndata: 1\n\n/)
    // A request written by the panel itself is a change too.
    await post('/pr/capi/30', 'autoSignIn=off')
    const told = await until(/change/)
    assert.match(told, /event: change/)
    // Nothing of the files goes through the stream.
    assert.doesNotMatch(told, /capi|autoSignIn/)
  } finally {
    stop.abort()
    await writeIndex()
  }
})

test('the page says when GitHub is not read, or read slowly', async () => {
  const token = { enabled: true, expires: '2027-11-29', expiresSoon: false }
  try {
    assert.doesNotMatch(await page('/'), /GitHub ne répond pas|Sans jeton/)
    await writeIndex(previews, token, { unread: [], every: 0 })
    assert.doesNotMatch(await page('/'), /GitHub ne répond pas|Sans jeton/)
    await writeIndex(previews, token, { unread: ['Capi', '<b>'], every: 432 })
    assert.match(
      await page('/'),
      /class="notice".*GitHub ne répond pas pour Capi et &lt;b&gt; : rien ne démarre pour l&#39;instant\./,
    )
    await writeIndex(previews, token, { unread: [], every: 432 })
    const slow = await page('/app/capi')
    assert.match(
      slow,
      /class="notice".*Sans jeton GitHub, la liste se met à jour toutes les 7 min\./,
    )
    assert.doesNotMatch(slow, /GitHub ne répond pas/)
    await writeIndex(previews, token, { unread: 'Capi', every: '432' })
    assert.doesNotMatch(await page('/'), /GitHub ne répond pas|Sans jeton/)
  } finally {
    await writeIndex()
  }
})

test('the bell: known push services only, one file per device, words on demand', async () => {
  assert.doesNotMatch(await page('/'), /class="bell"/)
  await writePush()
  assert.match(await page('/'), new RegExp(`class="bell" data-key="${PUSH_KEY}"`))
  const ring = (endpoint, what = 'on', origin = ORIGIN) =>
    fetch(base + '/cloche', {
      method: 'POST',
      headers: { origin },
      body: new URLSearchParams({ do: what, endpoint }),
    }).then((res) => res.status)
  const devices = async () =>
    (await readdir(process.env.PANEL_REQUESTS_DIR)).filter((f) =>
      f.startsWith('push-'),
    )
  const phone = 'https://web.push.apple.com/QAbc_12-x'
  assert.equal(await ring(phone, 'on', 'https://evil.example'), 403)
  for (const wrong of [
    'http://web.push.apple.com/a',
    'https://evil.example/web.push.apple.com/a',
    'https://web.push.apple.com.evil.example/a',
    'https://web.push.apple.com@evil.example/a',
    'https://web.push.apple.com/a"\nurl = "x',
    'http://apercus-panel:8080/',
    '',
  ])
    assert.equal(await ring(wrong), 400)
  assert.deepEqual(await devices(), [])
  assert.equal(await ring(phone), 204)
  assert.equal(await ring(phone), 204)
  assert.equal((await devices()).length, 1)
  assert.equal(await ring(phone, 'off'), 204)
  assert.deepEqual(await devices(), [])

  const words = () => fetch(base + '/nouvelle.json').then((res) => res.json())
  assert.equal((await words()).url, '/')
  await writePush({ project: 'capi', number: 13, state: 'up', at: 1 })
  assert.deepEqual(await words(), {
    title: 'Ton site est prêt',
    body: 'Title 13',
    url: '/ouvrir/capi/13',
    tag: 'capi-pr-13',
  })
  await writePush({ project: 'capi', number: 13, state: 'failed', at: 1 })
  assert.equal((await words()).url, '/app/capi#capi-pr-13')
  const worker = await fetch(base + '/sw.js')
  assert.match(worker.headers.get('content-type'), /^text\/javascript/)
  await rm(join(process.env.PANEL_PUBLIC_DIR, 'push.json'))
})

test("the site's picture: on its card when there is one", async () => {
  await mkdir(join(process.env.PANEL_PUBLIC_DIR, 'images'))
  await writeFile(
    join(process.env.PANEL_PUBLIC_DIR, 'images', 'capi-pr-13.jpg'),
    'jpeg',
  )
  await writeIndex([
    preview(12, { image: '"><script>' }),
    preview(13, { image: '0123abcd' }),
  ])
  const html = await page('/')
  assert.equal((html.match(/class="shot"/g) ?? []).length, 1)
  assert.match(html, /src="\/images\/capi-pr-13\.jpg\?v=0123abcd"/)
  const image = await fetch(base + '/images/capi-pr-13.jpg')
  assert.equal(image.headers.get('content-type'), 'image/jpeg')
  assert.equal((await fetch(base + '/images/capi-pr-12.jpg')).status, 404)
  assert.equal(
    (await fetch(base + '/images/..%2findex.json-pr-1.jpg')).status,
    404,
  )
  await writeIndex()
})

test('each page names the panel version, for a tab left open through an update', async () => {
  const versions = await Promise.all(
    ['/', '/tester/capi/14', '/attendre/capi/13'].map(
      async (path) => /<html lang="fr" data-build="([0-9a-f]{12})">/.exec(await page(path))?.[1],
    ),
  )
  assert.ok(versions[0])
  assert.equal(new Set(versions).size, 1)
})
