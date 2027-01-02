// Backup and restore in the app itself, with a stand-in for the Android side that behaves like BackupSaver.java.
const { ok, launch, launchProfile, books, url, shots, finish } = require('./harness.cjs')
const fs = require('fs'), { isDeepStrictEqual } = require('util'), { execFileSync } = require('child_process')

;(async () => {
  const browser = await launch()

  /** A tablet with its own empty library. `saver` can be told to misbehave. */
  const tablet = async profile => {
    const options = { viewport: { width: 800, height: 1280 }, hasTouch: true, isMobile: true }
    // Private windows cap storage, so the large library needs a real profile.
    const context = await (profile ? launchProfile(books(profile), options) : browser.newContext(options))
    const page = await context.newPage()
    const saver = { to: null, name: null, log: [], fail: null, fd: null }
    page.on('pageerror', e => ok('no page errors', false, e.stack))
    await page.exposeFunction('androidSide', message => {
      const [kind] = message.split(':')
      saver.log.push(kind)
      if (kind === 'save') {
        saver.name = message.slice(5)
        if (!saver.to) return 'cancelled'
        saver.fd = fs.openSync(saver.to, 'w')
      } else if (kind === 'write') {
        if (saver.fail?.('write')) return saver.fail('write')
        fs.writeSync(saver.fd, Buffer.from(message.slice(6), 'base64'))
      } else if (kind === 'finish') {
        fs.closeSync(saver.fd)
        saver.fd = null
      } else if (kind === 'abort' && saver.fd) {
        fs.closeSync(saver.fd)
        fs.unlinkSync(saver.to)
        saver.fd = null
      }
      return 'ok'
    })
    await page.addInitScript(() => addEventListener('load', () => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = async e => port1.postMessage(await androidSide(e.data))
      postMessage('book-reader', '*', [port2])
    }))
    const t = { page, saver, wait: ms => page.waitForTimeout(ms) }
    t.start = async () => { await page.goto(url + '/index.html'); await t.wait(500) }
    t.status = () => page.textContent('#status')
    t.settled = async () => page.waitForFunction(() => /^(Backup (saved|cancelled)|Restore[d ]|Couldn’t|Everything|There are)/.test(document.getElementById('status').textContent), null, { timeout: 280000 }).then(() => t.status())
    t.add = async names => {
      await page.setInputFiles('#picker', names.map(books))
      await page.waitForFunction(() => !document.getElementById('add').disabled)
      await t.wait(1300)
    }
    t.open = async title => { await page.locator('.open', { hasText: title }).tap(); await t.wait(2200) }
    t.back = async () => { await page.evaluate(() => handleBack()); await t.wait(1500) }
    t.forward = async times => { for (let i = 0; i < times; i++) { await page.touchscreen.tap(760, 640); await t.wait(600) } }
    t.bookmark = async () => { await page.touchscreen.tap(400, 500); await t.wait(400); await page.tap('#bookmark-button'); await t.wait(400); await page.touchscreen.tap(400, 500); await t.wait(400) }
    t.backUp = async to => {
      saver.to = to
      await page.evaluate(() => { document.getElementById('status').textContent = '' })
      await page.tap('#backup-button'); await t.wait(400)
      await page.tap('#back-up-library')
    }
    t.choose = async file => {
      await page.evaluate(() => { document.getElementById('status').textContent = '' })
      await page.setInputFiles('#backup-picker', file)
    }
    /** Chooses a file, ticks the given options and restores. */
    t.restore = async (file, ticks = []) => {
      await t.choose(file)
      await page.waitForSelector('#restore[open]', { timeout: 60000 }); await t.wait(400)
      const summary = await page.textContent('#restore-summary')
      for (const id of ticks) await page.tap(`#${id}`)
      await page.tap('#restore button[value=ok]')
      return { summary, status: await t.settled() }
    }
    /** Everything stored, with files as sizes and hashes. */
    t.library = () => page.evaluate(async () => {
      const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
      const get = (store, method) => new Promise(r => { const q = db.transaction(store).objectStore(store)[method](); q.onsuccess = () => r(q.result) })
      const list = await get('books', 'getAll'), keys = await get('files', 'getAllKeys')
      db.close()
      return { books: Object.fromEntries(list.map(({ cover, ...book }) => [book.id, { ...book, cover: !!cover, bookmarks: book.bookmarks?.map(x => ({ ...x, heading: x.heading ?? '' })) ?? [] }])), files: keys, settings: localStorage.getItem('settings') }
    })
    await t.start()
    return t
  }
  const same = (a, b) => isDeepStrictEqual(a, b)
  const sorted = library => ({ ...library, books: Object.fromEntries(Object.entries(library.books).sort().map(([id, book]) => [id, Object.fromEntries(Object.entries(book).sort())])), files: library.files.sort() })

  // ----- Backup, then restore on an empty tablet
  const a = await tablet()
  await a.backUp(books('never.zip'))
  ok('nothing to back up', (await a.settled()).includes('no books') && !a.saver.log.includes('save'))
  await a.add(['novel.epub', 'manual.pdf', 'locked.pdf', 'evil.epub'])
  await a.open('Quiet Harbour'); await a.forward(5); await a.bookmark(); await a.forward(3)
  await a.page.touchscreen.tap(400, 500); await a.wait(400); await a.page.tap('#settings-button'); await a.wait(300)
  await a.page.locator('button[value=sepia]').tap(); await a.page.tap('#larger'); await a.page.evaluate(() => handleBack()); await a.wait(300)
  await a.back()
  await a.open('Tablet Manual'); await a.forward(3); await a.bookmark(); await a.back()
  await a.page.tap('#backup-button'); await a.wait(400)
  ok('no backup yet', (await a.page.textContent('#last-backup')).includes('haven’t')); await a.page.screenshot({ path: shots('b-dialog') })
  await a.page.evaluate(() => handleBack()); await a.wait(400)
  const file = books('backup.zip')
  await a.backUp(file)
  ok('backup saved', (await a.settled()) === 'Backup saved with 4 books.', await a.status())
  ok('suggested name', /^Book Reader backup \d{4}-\d\d-\d\d\.zip$/.test(a.saver.name), a.saver.name)
  ok('other tools can open it', execFileSync('unzip', ['-t', file]).includes('No errors'))
  const names = execFileSync('unzip', ['-Z1', file]).toString()
  ok('books keep their names', names.includes('books/The Quiet Harbour.epub') && names.includes('books/Tablet Manual.pdf'))
  ok('a book inside is the original', execFileSync('unzip', ['-p', file, 'books/The Quiet Harbour.epub']).equals(fs.readFileSync(books('novel.epub'))))
  const original = sorted(await a.library())
  ok('backing up changes nothing', Object.keys(original.books).length === 4 && original.files.length === 4)

  const b = await tablet()
  const fresh = await b.restore(file)
  ok('restored on an empty tablet', fresh.status === 'Restored 4 books, your settings.', fresh.status)
  const returned = sorted(await b.library())
  ok('everything came back exactly', same(returned, original), same(returned, original) ? '' : JSON.stringify([returned, original]))
  ok('theme applied', await b.page.evaluate(() => document.documentElement.dataset.theme) === 'sepia')
  await b.page.screenshot({ path: shots('b-restored') })
  await b.open('Quiet Harbour'); const place = await b.page.textContent('#position'); await b.back()
  await a.open('Quiet Harbour'); ok('opens at the same place', await a.page.textContent('#position') === place && parseInt(place) > 10, place); await a.back()
  await b.open('Tablet Manual'); ok('pdf at the same place, bookmarked', await b.page.textContent('#position') === '4 of 12' && await b.page.isVisible('#page-ribbon')); await b.back()
  await b.restore(file)
  ok('restoring twice adds nothing', Object.keys((await b.library()).books).length === 4 && (await b.library()).files.length === 4, await b.status())

  // ----- Restore into a library that already has books
  const c = await tablet()
  await c.add(['manual.pdf', 'search.epub'])
  await c.open('Tablet Manual'); await c.forward(7); await c.bookmark(); await c.back() // further on, and more recent
  const mine = await c.library()
  const manual = Object.values(mine.books).find(book => book.title === 'Tablet Manual').id
  const merged = await c.restore(file)
  const after = await c.library()
  ok('summary is right', merged.summary.includes('3 books will be added') && merged.summary.includes('1 book is already here') && merged.summary.includes('plus 1 bookmark'), merged.summary.replace('\n', ' '))
  ok('merged without duplicates', Object.keys(after.books).length === 5 && after.files.length === 5)
  ok('my place is kept', after.books[manual].location === 8 && after.books[manual].lastRead === mine.books[manual].lastRead)
  ok('bookmarks from both', same(after.books[manual].bookmarks.map(x => x.location), [4, 8]))
  ok('my settings are kept', after.settings === mine.settings)
  ok('my other book is untouched', Object.values(mine.books).filter(x => x.id !== manual).every(x => same(after.books[x.id], x)))

  // A more recent place in the backup is only used when asked for.
  await a.open('Tablet Manual'); await a.forward(1); await a.back(); await a.backUp(books('newer.zip')); await a.settled()
  await c.choose(books('newer.zip')); await c.page.waitForSelector('#restore[open]'); await c.wait(400)
  ok('offers the newer place, unticked', await c.page.isVisible('#restore-newer') && !await c.page.isChecked('#restore-newer')); await c.page.screenshot({ path: shots('b-choices') })
  await c.page.tap('#restore button[value=cancel]'); await c.wait(500)
  ok('cancelling changes nothing', same(sorted(await c.library()), sorted(after)))
  await c.restore(books('newer.zip'))
  ok('not ticked: place kept', (await c.library()).books[manual].location === 8)
  await c.restore(books('newer.zip'), ['restore-newer', 'restore-settings'])
  ok('ticked: place moved, settings used', (await c.library()).books[manual].location === 5 && await c.page.evaluate(() => document.documentElement.dataset.theme) === 'sepia')

  // The same title in a different file is pointed out, not silently duplicated.
  const d = await tablet()
  fs.writeFileSync(books('manual2.pdf'), Buffer.concat([fs.readFileSync(books('manual.pdf')), Buffer.from('\n')]))
  await d.add(['manual2.pdf'])
  await d.restore(file)
  ok('same title, other file: left out', Object.keys((await d.library()).books).length === 4)
  await d.restore(file, ['restore-twins'])
  ok('added when asked', Object.keys((await d.library()).books).length === 5)

  // ----- Damaged and wrong files
  const e = await tablet()
  await e.add(['search.epub'])
  const before = sorted(await e.library()), good = fs.readFileSync(file)
  const attempt = async (name, bytes, expected, atOnce = true) => {
    fs.writeFileSync(books('bad.zip'), bytes)
    if (atOnce) { await e.choose(books('bad.zip')); await e.settled() } else await e.restore(books('bad.zip'))
    const message = await e.status()
    ok(name, message.includes(expected) && message.includes('Your library hasn’t changed') && same(sorted(await e.library()), before), message)
  }
  const flipped = at => { const copy = Buffer.from(good); copy[at] ^= 1; return copy }
  await attempt('cut short', good.subarray(0, good.length * 0.7 | 0), 'damaged or incomplete')
  await attempt('missing its last byte', good.subarray(0, good.length - 1), 'damaged or incomplete')
  await attempt('one wrong bit in a book', flipped(good.indexOf('%PDF-') + 5000), 'damaged or incomplete', false)
  await attempt('one wrong bit in the list', flipped(good.indexOf('"bookmarks"') + 3), 'damaged or incomplete')
  await attempt('empty file', Buffer.alloc(0), 'isn’t a Book Reader backup')
  await attempt('not a zip', fs.readFileSync(books('manual.pdf')), 'isn’t a Book Reader backup')
  await attempt('an EPUB', fs.readFileSync(books('novel.epub')), 'isn’t a Book Reader backup')
  await attempt('random bytes', Buffer.from(Array.from({ length: 9999 }, () => Math.random() * 256)), 'isn’t a Book Reader backup')

  // Hostile lists: a valid file saying unreasonable things.
  const forge = change => {
    fs.rmSync(books('forge'), { recursive: true, force: true }); fs.mkdirSync(books('forge'))
    execFileSync('unzip', ['-q', file, '-d', books('forge')])
    const list = books('forge/library.json'), details = JSON.parse(fs.readFileSync(list))
    change(details); fs.writeFileSync(list, JSON.stringify(details))
    fs.rmSync(books('forged.zip'), { force: true })
    execFileSync('zip', ['-q', '-0', '-r', '-X', books('forged.zip'), '.'], { cwd: books('forge') })
    return fs.readFileSync(books('forged.zip'))
  }
  await attempt('from a newer version', forge(x => { x.version = 99 }), 'newer version')
  await attempt('a made-up id', forge(x => { x.books[0].id = '../../etc' }), 'damaged')
  await attempt('a swapped book', forge(x => { [x.books[0].file, x.books[1].file] = [x.books[1].file, x.books[0].file] }), 'damaged', false)
  await attempt('the same book twice', forge(x => { x.books.push(x.books[0]) }), 'damaged')
  await attempt('a file that isn’t there', forge(x => { x.books[0].file = 'books/none.pdf' }), 'damaged')
  const f = await tablet()
  fs.writeFileSync(books('bad.zip'), forge(x => {
    x.settings = { theme: 'light', font: 'x; } body { display: none', size: 1e9, spacing: '9', extra: 1 }
    for (const book of x.books) Object.assign(book, { title: '<img src=x onerror=top.PWNED=1>' + book.title, location: 'epubcfi(/6/)(', fraction: 99, lastRead: 9e15, bookmarks: [{ location: 'nope', fraction: 1 }, null, 7], __proto__: { a: 1 }, evil: true })
  }))
  await f.restore(books('bad.zip')); const cleaned = await f.library()
  ok('odd values are dropped', Object.values(cleaned.books).every(x => x.location === undefined && x.fraction === 0 && x.bookmarks.length === 0 && !('evil' in x)) && !/display|1000000000|extra/.test(cleaned.settings), cleaned.settings)
  await f.open('Quiet Harbour'); ok('and the book still opens', await f.page.isVisible('#reader') && await f.page.evaluate(() => window.PWNED === undefined)); await f.back()

  // ----- Interruptions
  const list = () => a.library().then(sorted), untouched = await list()
  fs.rmSync(books('x.zip'), { force: true })
  await a.backUp(null); await a.wait(800)
  ok('backing out of the picker', !a.saver.log.includes('x') && await a.page.isHidden('#status') && await a.page.evaluate(() => !document.querySelector('dialog[open]')))
  a.saver.fail = () => 'error:write failed: ENOSPC (No space left on device)'
  await a.backUp(books('x.zip')); const full = await a.settled()
  ok('disk full while saving', full.includes('enough free space') && !fs.existsSync(books('x.zip')) && same(await list(), untouched), full)
  a.saver.fail = null

  // ----- A book whose file has gone is reported, not hidden
  await f.page.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
    const tx = db.transaction(['books', 'files'], 'readwrite'); const q = tx.objectStore('books').getAll()
    q.onsuccess = () => tx.objectStore('files').delete(q.result.find(x => x.kind === 'pdf' && x.title.includes('Manual')).id)
    await new Promise(r => { tx.oncomplete = r }); db.close()
  })
  await f.backUp(books('partial.zip')); const partial = await f.settled()
  ok('missing book is named', partial.includes('1 book couldn’t be read') && partial.includes('Manual'), partial)
  await f.restore(file)
  ok('restore brings a lost file back', (await f.library()).files.length === 4 && Object.keys((await f.library()).books).length === 4)

  // ----- Large library: 1.3 GB in 260 books, and one book of 300 MB
  const big = await tablet('profile-1')
  await big.page.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('library', 1); q.onsuccess = () => r(q.result) })
    for (let i = 0; i < 261; i++) {
      const bytes = new Uint8Array(i === 260 ? 300e6 : 5e6)
      for (let at = 0; at < bytes.length; at += 65536) crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65536, bytes.length)))
      bytes.set(new TextEncoder().encode('%PDF-1.7\n'))
      const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
      const tx = db.transaction(['books', 'files'], 'readwrite')
      tx.objectStore('files').put(new Blob([bytes], { type: 'application/pdf' }), id)
      tx.objectStore('books').put({ id, kind: 'pdf', title: `Large ${i}`, author: '', added: 1e12 + i, fraction: 0, cover: null })
      await new Promise((r, x) => { tx.oncomplete = r; tx.onabort = () => x(tx.error) })
    }
    db.close()
  })
  const watch = async (t, job) => {
    const cdp = await t.page.context().newCDPSession(t.page)
    await cdp.send('HeapProfiler.collectGarbage')
    let peak = 0, on = true
    const loop = (async () => { while (on) { const { usedSize, backingStorageSize = 0 } = await cdp.send('Runtime.getHeapUsage'); peak = Math.max(peak, usedSize + backingStorageSize); await new Promise(r => setTimeout(r, 150)) } })()
    const began = Date.now(), result = await job()
    on = false; await loop
    return { result, peak: Math.round(peak / 1e6), seconds: Math.round((Date.now() - began) / 1000) }
  }
  await big.start()
  const saved = await watch(big, async () => { await big.backUp(books('big.zip')); await big.wait(1500); await big.page.screenshot({ path: shots('b-working') }); return big.settled() })
  ok('large backup', saved.result === 'Backup saved with 261 books.' && fs.statSync(books('big.zip')).size > 1.59e9, `${saved.result} ${saved.seconds} s, page memory peaked at ${saved.peak} MB`)
  ok('1.6 GB saved without loading it into memory', saved.peak < 300)
  const original2 = sorted(await big.library()); await big.page.context().close()
  const other = await tablet('profile-2')
  // Cancelling half-way leaves nothing behind.
  await other.choose(books('big.zip')); await other.page.waitForSelector('#restore[open]'); await other.wait(400)
  await other.page.tap('#restore button[value=ok]'); await other.wait(2500); await other.page.evaluate(() => handleBack()); const stopped = await other.settled()
  const left = await other.library()
  ok('cancelled half-way', stopped.startsWith('Restore cancelled') && left.files.length === 0 && Object.keys(left.books).length === 0, stopped)
  // So does closing the app half-way, once it's opened again.
  await other.choose(books('big.zip')); await other.page.waitForSelector('#restore[open]'); await other.wait(400)
  await other.page.tap('#restore button[value=ok]'); await other.wait(2500)
  ok('not shown until complete', Object.keys((await other.library()).books).length === 0 && (await other.library()).files.length > 1)
  await other.start(); await other.wait(1000); ok('app closed half-way, then reopened', (await other.library()).files.length === 0)
  const loaded = await watch(other, () => other.restore(books('big.zip')))
  ok('large restore', loaded.result.status === 'Restored 261 books.' && same(sorted(await other.library()).files, original2.files), `${loaded.result.status} ${loaded.seconds} s, page memory peaked at ${loaded.peak} MB`)
  ok('memory holds one book at a time', loaded.peak < 700)
  await other.page.context().close()
  for (const name of ['profile-1', 'profile-2']) fs.rmSync(books(name), { recursive: true, force: true })
  for (const name of ['big.zip', 'forged.zip', 'bad.zip']) fs.rmSync(books(name), { force: true })
  await finish(browser)
})()
