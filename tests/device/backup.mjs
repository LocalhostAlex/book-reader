// Backup and restore on a real Android system, through its own file picker. Run by device-test.yml.
// The page is read and driven over the WebView's debugging port; Android's screens through uiautomator.
import { execFileSync } from 'node:child_process'
import { writeFileSync, readFileSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const APP = 'io.github.bookreader', ADB = `${process.env.ANDROID_HOME}/platform-tools/adb`
const DOWNLOADS = '/sdcard/Download'
const adb = (...args) => execFileSync(ADB, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })
const shell = command => adb('shell', command)
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const ok = (name, condition, detail = '') => {
  failed += !condition
  console.log(condition ? 'PASS' : 'FAIL', name, detail)
}

/** What's on Android's screen: [{ text, x, y }]. */
const screen = () => {
  let ui = ''
  for (let i = 0; i < 5 && !ui.includes('<node'); i++) // it gives up while something on the screen is moving
    try { ui = shell('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml > /dev/null; cat /sdcard/ui.xml') } catch { /* try again */ }
  return [...ui.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const get = name => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? ''
    const [, l, t, r, b] = get('bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)?.map(Number) ?? []
    return { text: get('text') || get('content-desc'), owner: get('package'), x: (l + r) / 2, y: (t + b) / 2 }
  }).filter(({ text }) => text)
}
const inFront = () => shell('dumpsys activity activities | grep -m1 -i topResumedActivity || true').includes(APP)
const tap = async (pattern, seconds = 30) => {
  let seen = []
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(700)) {
    seen = screen()
    const found = seen.find(({ text, owner }) => pattern.test(text) && !owner.includes('bookreader'))
    if (!found) continue
    shell(`input tap ${found.x} ${found.y}`)
    return found.text
  }
  throw new Error(`${pattern} isn't on the screen: ${seen.map(({ text }) => text).join(' | ')}`)
}

let evaluate
const attach = async () => {
  shell(`am start -W -n ${APP}/.MainActivity`)
  for (let i = 0; i < 40; i++) {
    await sleep(1000)
    try {
      const pid = shell(`pidof ${APP}`).trim()
      adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`)
      const pages = await (await fetch('http://127.0.0.1:9333/json')).json()
      const socket = new WebSocket(pages.find(({ url }) => url.includes('/index.html')).webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
      const waiting = new Map()
      let last = 0
      socket.onmessage = ({ data }) => {
        const { id, result } = JSON.parse(data)
        waiting.get(id)?.(result)
        waiting.delete(id)
      }
      evaluate = async code => {
        const id = ++last
        const { result, exceptionDetails } = await new Promise(resolve => {
          waiting.set(id, resolve)
          socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true } }))
        })
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
        return result.value
      }
      await evaluate(`while (document.readyState !== 'complete') await new Promise(r => setTimeout(r, 100))`)
      await sleep(1500)
      return
    } catch (e) { if (i === 39) throw e }
  }
}
const click = id => evaluate(`document.getElementById('status').textContent = ''; document.querySelector(${JSON.stringify(id)}).click()`)
const settled = async (seconds = 240) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const text = await evaluate(`return document.getElementById('status').textContent`)
    if (/^(Backup (saved|cancelled)|Restore[d ]|Couldn’t|Everything)/.test(text)) return text
  }
  throw new Error('nothing happened: ' + await evaluate(`return [...document.querySelectorAll('dialog[open]')].map(x => x.innerText).join()`) + ' ON SCREEN: ' + screen().map(({ text, owner }) => `${owner}: ${text}`).join(' | '))
}
const library = () => evaluate(`
  const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
  const get = (store, method) => new Promise(r => { const q = db.transaction(store).objectStore(store)[method](); q.onsuccess = () => r(q.result) })
  const books = await get('books', 'getAll'), files = await get('files', 'getAllKeys')
  db.close()
  return { books: books.map(({ cover, ...book }) => ({ ...book, bookmarks: book.bookmarks ?? [] })), files }`)
/** Presses Save until the picker goes away: the keyboard sliding in or out moves the button. */
const save = async () => {
  for (const end = Date.now() + 60000; Date.now() < end; await sleep(700)) {
    const button = screen().find(({ text, owner }) => /^SAVE$/i.test(text) && !owner.includes('bookreader'))
    if (button) shell(`input tap ${button.x} ${button.y}`)
    else if (inFront()) return
  }
  throw new Error('the picker stays open: ' + screen().map(({ text }) => text).join(' | '))
}
const backups = () => shell(`ls ${DOWNLOADS}`).split('\n').filter(name => name.startsWith('Book Reader backup'))
const pick = async pattern => {
  await sleep(2500)
  try { await tap(pattern, 8) } catch { // not in the folder it opened on
    await tap(/^Show roots$/); await sleep(1000)
    await tap(/^Downloads?$/); await sleep(1500)
    await tap(pattern)
  }
}

adb('install', '-r', process.argv[2])
ok('no internet permission', !shell(`dumpsys package ${APP}`).includes('android.permission.INTERNET'))
await attach()
console.log('WebView', await evaluate('return navigator.userAgent'))

// 400 MB in 41 books, one of them 100 MB, with places and bookmarks.
await evaluate(`
  const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
  for (let i = 0; i < 41; i++) {
    const bytes = new Uint8Array(i === 40 ? 100e6 : 7.5e6)
    for (let at = 0; at < bytes.length; at += 65536) crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65536, bytes.length)))
    bytes.set(new TextEncoder().encode('%PDF-1.7\\n'))
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
    const tx = db.transaction(['books', 'files'], 'readwrite')
    tx.objectStore('files').put(new Blob([bytes], { type: 'application/pdf' }), id)
    tx.objectStore('books').put({ id, kind: 'pdf', title: 'Livro nº ' + i, author: 'José', added: 1e12 + i, fraction: 0.5, location: i + 1, lastRead: 1.1e12 + i, cover: null,
      bookmarks: [{ location: 2, fraction: 0.1, label: '2 of 20', heading: '', snippet: 'Olá', added: 1e12 }] })
    await new Promise((r, x) => { tx.oncomplete = r; tx.onabort = () => x(tx.error) })
  }
  db.close()
  localStorage.setItem('settings', JSON.stringify({ theme: 'sepia', size: 130, font: 'serif', spacing: '1.8', flow: 'scrolled', fit: 'width' }))`)
await sleep(10000) // settings take a few seconds to reach the disk
shell(`am force-stop ${APP}`); await attach()
const original = await library()
ok('library made', original.books.length === 41 && await evaluate(`return document.documentElement.dataset.theme`) === 'sepia')

// Backing out of the picker, then saving for real.
await click('#back-up-library'); await sleep(3000)
shell('input keyevent BACK'); await sleep(1500)
if (!inFront()) { shell('input keyevent BACK'); await sleep(1500) } // the first only closed the keyboard
ok('backed out of the picker', inFront() && backups().length === 0 && await evaluate(`return !document.querySelector('dialog[open]') && !document.getElementById('status').textContent`))

await click('#back-up-library'); await sleep(2500)
await save()
let peak = 0
const memory = setInterval(() => { try { peak = Math.max(peak, Number(shell(`dumpsys meminfo ${APP}`).match(/TOTAL PSS:\s+(\d+)/)?.[1] ?? 0) / 1024) } catch { /* between samples */ } }, 2000)
const began = Date.now(), saved = await settled()
ok('saved through Android’s own screen', saved === 'Backup saved with 41 books.', `${saved} ${Math.round((Date.now() - began) / 1000)} s`)
const [name] = backups()
ok('the file is where I put it', /^Book Reader backup \d{4}-\d\d-\d\d\.zip$/.test(name), name)
adb('pull', `${DOWNLOADS}/${name}`, 'backup.zip')
ok('and is a sound ZIP', execFileSync('unzip', ['-t', 'backup.zip'], { encoding: 'utf8' }).includes('No errors') && statSync('backup.zip').size > 4e8, `${Math.round(statSync('backup.zip').size / 1e6)} MB`)

// Cancelling removes the unfinished file.
await click('#back-up-library'); await sleep(2500); await save()
for (let i = 0; i < 20 && !await evaluate(`return document.getElementById('working').open`); i++) await sleep(100)
await evaluate('window.handleBack()')
const cancelled = await settled()
ok('cancelled backup', cancelled.startsWith('Backup cancelled') && backups().length === 1, `${cancelled} ${backups().join()}`)

// A fresh install.
shell(`pm clear ${APP}`); await attach()
ok('starts empty', (await library()).books.length === 0)
await click('#restore-library'); await pick(/^Book Reader backup/)
const open = async () => { for (let i = 0; i < 60; i++) { if (await evaluate(`return document.getElementById('restore').open`)) return true; await sleep(500) } }
ok('backup recognised', await open(), await evaluate(`return document.getElementById('restore-summary').textContent + document.getElementById('status').textContent`))
await evaluate(`document.querySelector('#restore button[value=ok]').click()`)
for (let i = 0; i < 100 && (await library()).files.length < 6; i++) await sleep(100)
ok('hidden until complete', (await library()).books.length === 0)
shell(`am force-stop ${APP}`); await attach() // closed half-way
ok('closed half-way: nothing left behind', (await library()).files.length === 0)
await click('#restore-library'); await pick(/^Book Reader backup/); await open()
await evaluate(`document.querySelector('#restore button[value=ok]').click()`)
const started = Date.now(), restored = await settled()
clearInterval(memory)
ok('restored on a fresh install', restored === 'Restored 41 books, your settings.', `${restored} ${Math.round((Date.now() - started) / 1000)} s`)
const returned = await library()
await sleep(10000)
ok('everything came back exactly', isDeepStrictEqual(returned, original))
shell(`am force-stop ${APP}`); await attach()
ok('still there after a restart', isDeepStrictEqual(await library(), original) && await evaluate(`return document.documentElement.dataset.theme`) === 'sepia')
ok('files read back intact', await evaluate(`
  const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
  const keys = await new Promise(r => { const q = db.transaction('files').objectStore('files').getAllKeys(); q.onsuccess = () => r(q.result) })
  for (const key of keys) {
    const blob = await new Promise(r => { const q = db.transaction('files').objectStore('files').get(key); q.onsuccess = () => r(q.result) })
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('')
    if (id !== key) return false
  }
  return true`))

// A damaged file, chosen the same way.
writeFileSync('damaged.zip', readFileSync('backup.zip').subarray(0, 2e8))
adb('push', 'damaged.zip', `${DOWNLOADS}/damaged.zip`)
shell(`content call --uri content://media --method scan_volume --arg external_primary`)
await click('#restore-library'); await pick(/^damaged/)
const refused = await settled()
ok('damaged file refused', refused.includes('damaged or incomplete') && isDeepStrictEqual(await library(), original), refused)
ok('memory', peak > 0 && peak < 900, `peaked at ${Math.round(peak)} MB for a 400 MB library`)
ok('no crashes', !adb('logcat', '-d').includes(`Process: ${APP}`))
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
