// A picture of a site's first screen, as on a phone, on its standard output
// (JPEG). Run by bin/apercus in a container that shares the browser's network
// namespace, which speaks to it over its debugging port:
//
//   node - https://capi-pr-12.gbodin.cloud/ < lib/picture.mjs
const [address] = process.argv.slice(2)
const BROWSER = process.env.BROWSER ?? 'http://127.0.0.1:9222'
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

setTimeout(() => process.exit(1), 25_000).unref()

let tab = null
for (let tries = 0; tries < 40 && !tab; tries++) {
  const list = await fetch(`${BROWSER}/json`).then(
    (res) => res.json(),
    () => [],
  )
  tab = list.find((one) => one.type === 'page')
  if (!tab) await wait(250)
}
if (!tab) process.exit(1)

const socket = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((open, fail) => {
  socket.onopen = open
  socket.onerror = fail
})
const answers = new Map()
let quiet = Date.now()
let status = 0
socket.onmessage = ({ data }) => {
  const { id, method, params, result } = JSON.parse(data)
  if (id) answers.get(id)?.(result)
  if (method?.startsWith('Network.')) quiet = Date.now()
  if (method === 'Network.responseReceived' && params.type === 'Document')
    status = params.response.status
}
let last = 0
const ask = (method, params = {}) =>
  new Promise((done) => {
    answers.set(++last, done)
    socket.send(JSON.stringify({ id: last, method, params }))
  })

await ask('Network.enable')
await ask('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 488,
  deviceScaleFactor: 1,
  mobile: true,
})
await ask('Page.navigate', { url: address })
// Drawn once nothing was asked of the network for a second; a page that never
// stops asking (a stream) is taken as it is after 12 seconds.
const start = Date.now()
await wait(1500)
while (Date.now() - start < 12_000 && Date.now() - quiet < 1000) await wait(200)
// An error page is no picture of the site.
if (status !== 200) process.exit(1)
await wait(500)
const { data } = await ask('Page.captureScreenshot', {
  format: 'jpeg',
  quality: 80,
})
process.stdout.write(Buffer.from(data, 'base64'), () => process.exit(0))
