import * as store from './storage.js'
import { openPdf, isPasswordError, pdfCover, PdfView } from './pdf.js'
import { play, fly, settle } from './motion.js'
import { saveFile, stayAwake } from './android.js'
import { BackupError, writeBackup, readBackup, compareWith, merge } from './backup.js'
import { epubDetails, EpubView } from './epub.js'

const $ = id => document.getElementById(id)
const make = (tag, props, ...children) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children)
  return el
}

// ---------- Settings ----------
const settings = {
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  size: 110, font: 'book', spacing: '1.5', flow: 'paginated', fit: 'page',
}
try { Object.assign(settings, JSON.parse(localStorage.getItem('settings'))) } catch { /* keep defaults */ }

const showSettings = () => {
  document.documentElement.dataset.theme = settings.theme
  $('size').textContent = `${settings.size}%`
  for (const group of document.querySelectorAll('[data-setting]'))
    for (const button of group.querySelectorAll('button'))
      button.ariaPressed = String(settings[group.dataset.setting] === button.value)
}
const change = (name, value) => {
  settings[name] = value
  localStorage.setItem('settings', JSON.stringify(settings))
  showSettings()
  if (name === 'fit') session?.view.setFit?.(value)
  else session?.view.apply?.(settings)
}
$('settings').addEventListener('click', e => {
  const name = e.target.closest('[data-setting]')?.dataset.setting
  if (name && e.target.value) change(name, e.target.value)
})
$('smaller').onclick = () => change('size', Math.max(70, settings.size - 10))
$('larger').onclick = () => change('size', Math.min(250, settings.size + 10))

// ---------- Dialogs ----------
for (const id of ['settings', 'toc', 'update', 'search', 'backup'])
  $(id).addEventListener('click', e => { if (e.target === $(id)) $(id).close() }) // tap outside

let asking = Promise.resolve()
/** Resolves to true (or the typed password), or null if cancelled. One question at a time. */
const ask = ({ title, text, ok, password = false }) => asking = asking.then(() => new Promise(resolve => {
  $('ask-title').textContent = title
  $('ask-text').textContent = text
  $('ask-ok').textContent = ok
  const input = $('ask-input')
  input.hidden = !password
  input.value = ''
  const dialog = $('ask')
  dialog.returnValue = 'cancel'
  dialog.onclose = () => {
    resolve(dialog.returnValue === 'ok' ? (password ? input.value : true) : null)
    input.value = ''
  }
  dialog.showModal()
  if (password) input.focus()
}))
// Enter would otherwise press the first button, Cancel.
$('ask-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); $('ask').close('ok') }
})

// ---------- Library ----------
const CLOTHS = ['#6b2230', '#1f4a3d', '#22395e', '#5a3a1e', '#46305c', '#2d4d57']
const clothFor = id => CLOTHS[parseInt(id.slice(0, 6), 16) % CLOTHS.length]

const slots = new Map() // book id -> its place on the shelf
const slotOf = id => slots.get(id)
let coverUrls = []

const makeSlot = book => {
  let cover
  if (book.cover) {
    const url = URL.createObjectURL(book.cover)
    coverUrls.push(url)
    cover = make('span', { className: 'cover' }, make('img', { src: url, alt: '' }))
  } else {
    cover = make('span', { className: 'cover cloth' },
      make('b', { textContent: book.title }), make('i', { textContent: book.author }))
    cover.style.background = clothFor(book.id)
  }
  const percent = book.lastRead ? `${Math.round(book.fraction * 100)}%` : ''
  if (percent) cover.append(make('span', { className: 'ribbon', textContent: percent }))
  const slot = make('li', {},
    make('button', { className: 'open', onclick: () => openBook(book.id),
      ariaLabel: [book.title, book.author, percent ? `${percent} read` : 'New'].filter(Boolean).join(', ') },
      make('span', { className: 'stand' }, cover),
      make('span', { className: 'label' }, make('span', { textContent: book.title }))),
    make('button', { className: 'remove', textContent: '⋮', ariaLabel: `Remove ${book.title}`,
      onclick: () => confirmRemove(book) }))
  slot.cover = cover
  return slot
}

/** Redraws the shelves. Books already there glide to their new places; new ones are set down. */
const showLibrary = async ({ still = false } = {}) => {
  const books = await store.listBooks()
  books.sort((a, b) => (b.lastRead ?? b.added) - (a.lastRead ?? a.added))
  const before = new Map([...slots].map(([id, slot]) => [id, slot.getBoundingClientRect()]))
  coverUrls.forEach(URL.revokeObjectURL)
  coverUrls = []
  slots.clear()
  for (const book of books) slots.set(book.id, makeSlot(book))
  $('shelf').replaceChildren(...slots.values())
  $('empty').hidden = books.length > 0
  await Promise.all([...$('shelf').querySelectorAll('img')].map(img => img.decode().catch(() => {})))
  if (!still) settle(slots, before)
}
const confirmRemove = async book => {
  if (!await ask({ title: 'Remove this book?', ok: 'Remove',
    text: `“${book.title}” and your place in it will be removed from this app. The original file on your tablet isn’t touched.` })) return
  await store.removeBook(book.id)
  const slot = slotOf(book.id)
  if (slot) await play(slot, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-46px) scale(.94)' }],
    { duration: 240, easing: 'ease-in', fill: 'forwards' })
  await showLibrary()
}
let statusTimer
/** Shows a note. Problems clear themselves after a while, or with a tap. */
const status = (message, { problem = false } = {}) => {
  clearTimeout(statusTimer)
  $('status').textContent = message
  $('status').hidden = !message
  if (problem) statusTimer = setTimeout(() => status(''), 12000)
}
$('status').onclick = () => status('')

const shrink = async blob => {
  try {
    const image = await createImageBitmap(blob)
    const scale = Math.min(1, 400 / image.width)
    const canvas = make('canvas', { width: image.width * scale, height: image.height * scale })
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    image.close()
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  } catch { return null }
}

const pdfDetails = async blob => {
  let pdf
  try { pdf = await openPdf(blob) } catch (e) {
    if (isPasswordError(e)) return {} // the password is asked for when it's opened
    throw new Error('it is damaged or not a real PDF', { cause: e })
  }
  try {
    const { info } = await pdf.getMetadata().catch(() => ({}))
    return { title: info?.Title, author: info?.Author, cover: await pdfCover(pdf).catch(() => null) }
  } finally { pdf.loadingTask.destroy() }
}

const importFile = async (name, source) => {
  const buffer = await source.arrayBuffer()
  const head = new TextDecoder('latin1').decode(buffer.slice(0, 1024))
  const kind = head.startsWith('PK\x03\x04') ? 'epub' : head.includes('%PDF-') ? 'pdf' : null
  if (!kind) throw new Error('it isn’t an EPUB or PDF')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
  const id = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
  if (await store.getBook(id)) return id // already here: keep the saved place
  const file = new Blob([buffer], { type: kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' })
  const details = await (kind === 'pdf' ? pdfDetails : epubDetails)(file)
  await store.addBook({
    id, kind, added: Date.now(), fraction: 0,
    title: details.title?.trim() || name.replace(/\.(epub|pdf)$/i, ''),
    author: details.author?.trim() || '',
    cover: details.cover ? await shrink(details.cover) : null,
  }, file)
  return id
}

// ---------- Updates ----------
// The app has no internet access, so these links are handed to the tablet's browser.
const RELEASES = 'https://github.com/LocalhostAlex/book-reader/releases/latest'
$('version').textContent = new URLSearchParams(location.search).get('v') ?? 'unknown' // set by the Android side
$('update-button').onclick = () => $('update').showModal()
const leaveTo = url => {
  $('update').close()
  location.href = url
}
$('download').onclick = () => leaveTo(`${RELEASES}/download/BookReader.apk`)
$('whats-new').onclick = () => leaveTo(RELEASES)

const explain = e => e?.name === 'QuotaExceededError' ? 'the tablet is out of storage space' : e?.message || 'unknown error'

// ---------- Backup ----------
let busy = null // settles when the running backup or restore ends

/** Runs a long job behind a progress window. Closing the window cancels the job. */
const working = (title, job) => {
  if (busy) return
  const abort = new AbortController()
  const dialog = $('working')
  const show = (done, text) => {
    $('working-progress').value = done
    $('working-text').textContent = text
  }
  const start = () => {
    $('working-title').textContent = title
    show(0, '')
    dialog.onclose = () => abort.abort()
    dialog.showModal()
    stayAwake(true)
  }
  const stop = () => {
    dialog.onclose = null
    if (dialog.open) stayAwake(false)
    dialog.close()
  }
  busy = job({ start, stop, show, signal: abort.signal }).finally(() => {
    stop()
    busy = null
  })
  return busy
}
$('working-cancel').onclick = () => $('working').close()

const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`
const dateOf = time => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
const isFull = e => e?.name === 'QuotaExceededError' || /ENOSPC|no space/i.test(e?.message)

$('backup-button').onclick = () => {
  const last = Number(localStorage.getItem('lastBackup'))
  $('last-backup').textContent = last ? `Last backup: ${dateOf(last)}.` : 'You haven’t made a backup on this tablet yet.'
  $('backup').showModal()
}

$('back-up-library').onclick = () => {
  $('backup').close()
  status('')
  working('Backing up your library', async ({ start, show, signal }) => {
    let file
    try {
      const books = await store.listBooks()
      if (!books.length) return status('There are no books to back up yet.', { problem: true })
      const today = new Date()
      const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-')
      file = await saveFile(`Book Reader backup ${date}.zip`)
      if (!file) return
      start()
      const missing = await writeBackup({ books, getFile: store.getFile, settings, signal, write: file.write,
        onProgress: (done, title) => show(done / books.length, title) })
      signal.throwIfAborted()
      await file.finish()
      if (missing.length === 0) localStorage.setItem('lastBackup', Date.now())
      status(missing.length
        ? `Backup saved, but ${count(missing.length, 'book')} couldn’t be read and ${missing.length === 1 ? 'isn’t' : 'aren’t'} in it: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`
        : `Backup saved with ${count(books.length, 'book')}.`, { problem: true })
    } catch (e) {
      await file?.abort()
      if (signal.aborted) return status('Backup cancelled. The unfinished file was removed.', { problem: true })
      console.warn(e)
      status(`Couldn’t back up your library: ${isFull(e) ? 'there isn’t enough free space there' : explain(e)}. No backup was saved.`, { problem: true })
    }
  })
}

$('restore-library').onclick = () => {
  $('backup').close()
  $('backup-picker').click()
}
$('backup-picker').onchange = () => {
  const [file] = $('backup-picker').files
  $('backup-picker').value = ''
  if (file) restoreFrom(file)
}

/** Says what restoring would do. Resolves to the choices made, or null if cancelled. */
const confirmRestore = ({ created, settings: theirs }, { add, twins, known, newer, bookmarks }, empty) => new Promise(resolve => {
  const lines = [`${created ? `Made on ${dateOf(created)}. ` : ''}${add.length ? `${count(add.length, 'book')} will be added.` : 'It has no new books.'}`]
  if (known.length) lines.push(`${count(known.length, 'book')} ${known.length === 1 ? 'is' : 'are'} already here and will be kept as ${known.length === 1 ? 'it is' : 'they are'}${
    bookmarks ? `, plus ${count(bookmarks, 'bookmark')} from the backup` : ''}.`)
  $('restore-summary').textContent = lines.join('\n')
  const row = (id, shown, checked, text) => {
    $(`${id}-row`).hidden = !shown
    $(id).checked = shown && checked
    if (text) $(`${id}-row`).querySelector('span').textContent = text
  }
  row('restore-twins', twins.length, false, `Also add ${twins.length === 1
    ? `“${twins[0]?.book.title}”. You have a book with the same title, but it’s a different file`
    : `${twins.length} books with the same titles as ones you have, but different files`}`)
  row('restore-newer', newer, false, `Move ${count(newer, 'book')} to the more recent reading position in the backup`)
  row('restore-settings', Object.entries(theirs).some(([name, value]) => settings[name] !== value), empty)
  const dialog = $('restore')
  dialog.returnValue = 'cancel'
  dialog.onclose = () => resolve(dialog.returnValue === 'ok' ? {
    twins: $('restore-twins').checked, moveOn: $('restore-newer').checked, settings: $('restore-settings').checked } : null)
  dialog.showModal()
})

const restoreFrom = file => working('Restoring your library', async ({ start, stop, show, signal }) => {
  let begun = false
  try {
    status('Checking the backup…')
    await store.clearUnfinished()
    const backup = await readBackup(file)
    const library = await store.listBooks()
    const plan = compareWith(backup.entries, library, await store.filesHeld())
    status('')
    const choices = await confirmRestore(backup, plan, !library.length)
    if (!choices) return

    const fresh = choices.twins ? [...plan.add, ...plan.twins] : plan.add
    const needed = [...fresh, ...plan.known.filter(entry => entry.lost)] // a known book's file is only fetched if it's gone
    const total = needed.reduce((sum, { size }) => sum + size, 0)
    const { quota, usage } = await navigator.storage?.estimate?.() ?? {}
    if (quota && total > quota - usage) throw new DOMException('', 'QuotaExceededError')

    start()
    navigator.storage?.persist?.()
    begun = true
    await store.beginRestore(needed.map(({ book }) => book.id))
    const incoming = plan.known.map(({ book }) => book), isFresh = new Set(fresh)
    let done = 0
    for (const entry of needed) {
      signal.throwIfAborted()
      show(done / total, entry.book.title)
      await store.holdFile(entry.book.id, await backup.readBook(entry))
      if (isFresh.has(entry)) {
        const cover = await backup.readCover(entry)
        incoming.push({ ...entry.book, cover: cover ? await shrink(cover) : null })
      }
      done += entry.size
    }
    signal.throwIfAborted()
    await store.commitRestore(incoming, (mine, theirs) => merge(mine, theirs, choices))
    begun = false
    if (choices.settings) {
      Object.assign(settings, backup.settings)
      localStorage.setItem('settings', JSON.stringify(settings))
      showSettings()
    }
    stop()
    await showLibrary()
    const extras = [plan.bookmarks && count(plan.bookmarks, 'bookmark'), choices.moveOn && count(plan.newer, 'reading position'),
      choices.settings && 'your settings'].filter(Boolean)
    status(fresh.length || extras.length
      ? `Restored ${[fresh.length && count(fresh.length, 'book'), ...extras].filter(Boolean).join(', ')}.`
      : 'Everything in that backup is already here.', { problem: true })
  } catch (e) {
    if (begun) await store.clearUnfinished().catch(console.error) // otherwise done when the app next starts
    if (signal.aborted) return status('Restore cancelled. Your library hasn’t changed.', { problem: true })
    console.warn(e, e?.cause)
    const reason = e instanceof BackupError ? e.message
      : isFull(e) ? 'the tablet doesn’t have enough free space for these books'
      : e?.name === 'NotReadableError' || e?.name === 'NotFoundError' ? 'the file couldn’t be read. If it’s in cloud storage, download it to the tablet first'
      : explain(e)
    status(`Couldn’t restore: ${reason}. Your library hasn’t changed.`, { problem: true })
  }
})

$('add').onclick = () => $('picker').click()
$('picker').onchange = async () => {
  const files = [...$('picker').files]
  $('picker').value = ''
  if (!files.length) return
  navigator.storage?.persist?.()
  $('add').disabled = true
  const problems = []
  for (const [i, file] of files.entries()) {
    status(`Adding ${i + 1} of ${files.length}: ${file.name}`)
    try { await importFile(file.name, file) } catch (e) {
      console.warn(e)
      problems.push(`Couldn’t add ${file.name}: ${explain(e)}.`)
    }
  }
  $('add').disabled = false
  status(problems.join('\n'), { problem: true })
  await showLibrary()
}

/** Called by the Android side when a file is opened with, or shared to, this app. */
window.openIncoming = async (url, name) => {
  while (busy) await busy // a backup or restore is running
  await closeBook()
  status(`Opening ${name}`)
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error('the other app didn’t hand the file over')
    const id = await importFile(name, response)
    status('')
    await showLibrary({ still: true })
    slotOf(id)?.scrollIntoView({ block: 'nearest' })
    await openBook(id)
  } catch (e) {
    console.warn(e)
    status(`Couldn’t open ${name}: ${explain(e)}.`, { problem: true })
  }
}

// ---------- Reader ----------
let session = null // the open book: { id, kind, view, chapter, pending, place, bookmarks, search }
let opening = false
let saveTimer

const save = async () => {
  clearTimeout(saveTimer)
  if (!session?.pending) return
  const { id, pending } = session
  session.pending = null
  await store.updateBook(id, { ...pending, lastRead: Date.now() })
}
const moved = (current, { location, fraction, chapter, label, heading }) => {
  if (session !== current) return
  current.place = { location, fraction, label, heading }
  showBookmarked()
  current.pending = { location, fraction }
  current.chapter = chapter
  $('slider').value = current.kind === 'pdf' ? location : fraction
  $('position').textContent = label
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 500)
}
document.addEventListener('visibilitychange', () => { if (document.hidden) save() })

const tapped = x => {
  const zone = x / innerWidth
  if (zone < 0.25) session?.view.advance(-1)
  else if (zone > 0.75) session?.view.advance(1)
  else $('reader').classList.toggle('clean')
}
const followLink = async url => {
  if (!/^(https?|mailto):/i.test(url)) return
  if (await ask({ title: 'Open this link?', text: url, ok: 'Open' })) location.href = url
}

const openBook = async id => {
  if (opening || session) return
  opening = true
  let flight
  try {
    const [book, file] = await Promise.all([store.getBook(id), store.getFile(id)])
    if (!book || !file) throw new Error('its file is missing')
    flight = fly(slotOf(id)?.cover) // plays while the book loads
    let pdf
    if (book.kind === 'pdf') pdf = await openPdf(file, wrong => ask({
      title: 'Password needed', ok: 'Open', password: true,
      text: wrong ? 'That password didn’t work. Try again.' : `“${book.title}” is locked.` }))

    status('')
    resetSearch()
    $('stage').replaceChildren()
    $('reader').hidden = false
    $('reader').classList.add('clean', 'waiting') // laid out, but unseen until the flight lands
    $('book-title').textContent = book.title
    document.body.dataset.kind = book.kind
    document.title = 'Reading' // tells the Android side to go full screen
    const current = session = { id, kind: book.kind, bookmarks: book.bookmarks ?? [], search: null }
    const slider = $('slider')

    if (pdf) {
      const report = page => moved(current, { location: page, chapter: page,
        fraction: page / pdf.numPages, label: `${page} of ${pdf.numPages}` })
      Object.assign(slider, { min: 1, max: pdf.numPages, step: 1 })
      const view = current.view = new PdfView($('stage'), pdf,
        { page: book.location ?? 1, fit: settings.fit, onMove: report, onTap: tapped })
      report(view.page)
    } else {
      Object.assign(slider, { min: 0, max: 1, step: 0.001 })
      const view = current.view = new EpubView($('stage'), {
        onTap: tapped, onLink: followLink,
        onMove: place => moved(current, { ...place, label: `${Math.round(place.fraction * 100)}%` }) })
      await view.open(file, book.location, settings)
    }
    await flight.landed
    $('reader').classList.remove('waiting')
    await flight.reveal()
  } catch (e) {
    flight?.cancel()
    if (session) await closeBook()
    if (e?.name !== 'AbortError') {
      console.error(e)
      status(`Couldn’t open that book: ${explain(e)}.`, { problem: true })
    }
  } finally { opening = false }
}

let closing = null
const closeBook = () => closing ??= putBack().finally(() => { closing = null })
const putBack = async () => {
  if (!session) return
  await save()
  const { id, view } = session
  session = null
  $('toc').close()
  $('settings').close()
  $('search').close()
  resetSearch()
  await showLibrary({ still: true })
  const slot = slotOf(id)
  slot?.scrollIntoView({ block: 'nearest' })
  const flight = fly(slot?.cover, { back: true })
  document.title = 'Library'
  $('reader').hidden = true
  view?.close()
  await flight.landed
}

$('close').onclick = () => { if (!opening) closeBook() }
$('slider').oninput = () => {
  const value = Number($('slider').value)
  $('position').textContent = session?.kind === 'pdf' ? `${value} of ${$('slider').max}` : `${Math.round(value * 100)}%`
}
$('slider').onchange = () => {
  const value = Number($('slider').value)
  if (session?.kind === 'pdf') session.view.goTo(value)
  else session?.view.goToFraction(value)
}
$('settings-button').onclick = () => $('settings').showModal()
// ---------- Contents and bookmarks ----------
const showTab = name => {
  for (const button of document.querySelectorAll('[data-tab]')) button.ariaPressed = String(button.dataset.tab === name)
  $('toc-list').hidden = name !== 'contents'
  $('bookmark-list').hidden = name !== 'bookmarks'
}
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => showTab(button.dataset.tab)

$('toc-button').onclick = async () => {
  const current = session
  const items = await current.view.outline()
  if (session !== current) return
  const buttons = []
  const add = (list, depth) => {
    for (const { label, target, subitems } of list) {
      const button = make('button', { textContent: label?.trim() || 'Untitled', disabled: target == null,
        onclick: () => { $('toc').close(); session?.view.goTo(target) } })
      button.style.paddingLeft = `${12 + depth * 20}px`
      if (target != null && target === current.chapter) button.className = 'current'
      buttons.push(button)
      add(subitems, depth + 1)
    }
  }
  add(items, 0)
  $('toc-list').replaceChildren(...(buttons.length ? buttons : [make('p', { textContent: 'This book has no table of contents.' })]))
  listBookmarks()
  showTab(!buttons.length && current.bookmarks.length ? 'bookmarks' : 'contents')
  $('toc').showModal()
  $('toc-list').querySelector('.current')?.scrollIntoView({ block: 'center' })
}

const isHere = bookmark => session.place && session.view.shows(bookmark.location, session.place.location)
const showBookmarked = () => {
  const here = !!session?.view && session.bookmarks.some(isHere)
  $('bookmark-button').ariaPressed = String(here)
  $('bookmark-button').ariaLabel = here ? 'Remove bookmark' : 'Bookmark this page'
  $('page-ribbon').hidden = !here
}
const setBookmarks = async bookmarks => {
  const { id } = session
  session.bookmarks = bookmarks.sort((a, b) => a.fraction - b.fraction)
  showBookmarked()
  await store.updateBook(id, { bookmarks: session.bookmarks })
}
$('bookmark-button').onclick = async () => {
  const current = session
  if (!current?.place) return
  if (current.bookmarks.some(isHere)) return setBookmarks(current.bookmarks.filter(bookmark => !isHere(bookmark)))
  const place = current.place
  const snippet = await current.view.snippet().catch(() => '')
  if (session !== current || current.place !== place || current.bookmarks.some(isHere)) return
  await setBookmarks([...current.bookmarks, { ...place, snippet, added: Date.now() }])
}
const listBookmarks = () => {
  const rows = session.bookmarks.map(bookmark => make('div', { className: 'bookmark' },
    make('button', { className: isHere(bookmark) ? 'place current' : 'place',
      onclick: () => { $('toc').close(); session?.view.goTo(bookmark.location) } },
      bookmark.snippet || 'Page without text',
      make('small', { textContent: [bookmark.heading, bookmark.label].filter(Boolean).join(' · ') })),
    make('button', { className: 'delete', textContent: '✕', ariaLabel: `Remove bookmark at ${bookmark.label}`,
      onclick: async () => {
        await setBookmarks(session.bookmarks.filter(other => other !== bookmark))
        listBookmarks()
      } })))
  $('bookmark-list').replaceChildren(...(rows.length ? rows
    : [make('p', { textContent: 'No bookmarks yet. Open the menu on any page and tap the ribbon to add one.' })]))
}

// ---------- Search in the book ----------
const MOST_HITS = 500
let typingTimer, thaw

const resetSearch = () => {
  clearTimeout(typingTimer)
  if (session) session.search = null
  $('search-input').value = ''
  $('search-status').textContent = ''
  $('search-results').replaceChildren()
  $('find-bar').hidden = true
}

// The keyboard shrinks the window. Holding the page's size keeps it from being laid out again behind it.
$('search-button').onclick = $('find-list').onclick = () => {
  clearTimeout(thaw)
  $('stage').style.height = `${$('stage').offsetHeight}px`
  $('search').showModal()
  const { search } = session
  if (search?.at != null) search.rows[search.at].scrollIntoView({ block: 'center' })
  else $('search-input').focus()
}
$('search').addEventListener('close', () => {
  $('search-input').blur()
  thaw = setTimeout(() => { $('stage').style.height = '' }, 600)
})

const describe = ({ hits, done, full, progress, blank }) => {
  const count = `${hits.length} ${hits.length === 1 ? 'result' : 'results'}`
  if (full) return `Showing the first ${MOST_HITS} results`
  if (!done) return `${hits.length ? `${count}, still searching` : 'Searching'}… ${Math.round(progress * 100)}%`
  if (hits.length) return count
  return blank ? 'This PDF has no text to search. Its pages are probably scanned images.' : 'No results'
}
const runSearch = async query => {
  const current = session
  clearTimeout(typingTimer)
  if (!current || current.search?.query === query) return
  current.view.showHit(null)
  $('find-bar').hidden = true
  $('search-results').replaceChildren()
  $('search-status').textContent = ''
  const search = current.search = query ? { query, hits: [], rows: [], at: null, progress: 0, blank: true } : null
  if (!search) return
  const update = () => {
    $('search-status').textContent = describe(search)
    showFindBar()
  }
  update()
  let heading
  try {
    for await (const { hits, progress, blank } of current.view.search(query)) {
      if (session !== current || current.search !== search) return // closed, or a newer search began
      search.progress = progress
      search.blank &&= !!blank
      for (const hit of hits.slice(0, MOST_HITS - search.hits.length)) {
        const at = search.hits.push(hit) - 1
        if (hit.heading !== heading) $('search-results').append(make('h3', { textContent: heading = hit.heading }))
        const row = make('button', { className: 'hit', onclick: () => { $('search').close(); showHit(at) } },
          hit.before, make('mark', { textContent: hit.match }), hit.after)
        search.rows.push(row)
        $('search-results').append(row)
      }
      search.full = search.hits.length >= MOST_HITS
      update()
      if (search.full) break
      await new Promise(resolve => setTimeout(resolve)) // let the screen keep up
    }
    search.done = true
    update()
  } catch (e) {
    console.error(e)
    if (current.search === search) $('search-status').textContent = 'Something went wrong while searching this book.'
  }
}
const showFindBar = () => {
  const { search } = session
  const shown = search?.at != null
  $('find-bar').hidden = !shown
  if (!shown) return
  $('find-list').textContent = `${search.at + 1} of ${search.hits.length}`
  $('find-list').ariaLabel = `Result ${search.at + 1} of ${search.hits.length}. Show all results`
  $('find-previous').disabled = search.at === 0
  $('find-next').disabled = search.at === search.hits.length - 1
}
const showHit = at => {
  const { search, view } = session
  search.rows[search.at]?.classList.remove('current')
  search.at = at
  search.rows[at].classList.add('current')
  showFindBar()
  $('reader').classList.add('clean')
  return view.showHit(search.hits[at].target)
}
const endSearch = () => {
  session.view.showHit(null)
  resetSearch()
}
$('find-previous').onclick = () => showHit(session.search.at - 1)
$('find-next').onclick = () => showHit(session.search.at + 1)
$('find-close').onclick = endSearch
$('search-form').onsubmit = e => {
  e.preventDefault()
  $('search-input').blur() // puts the keyboard away so the results can be seen
  runSearch($('search-input').value.trim())
}
$('search-input').oninput = () => {
  clearTimeout(typingTimer)
  const query = $('search-input').value.trim()
  if (query.length >= 3 || !query) typingTimer = setTimeout(() => runSearch(query), 400)
}

/** The Android back button. Returns true if there was something to go back from. */
window.handleBack = () => {
  const dialog = document.querySelector('dialog[open]')
  if (dialog) dialog.close('cancel')
  else if (opening || closing) return true // let the animation finish
  else if (session && !$('find-bar').hidden) endSearch()
  else if (session) closeBook()
  else return false
  return true
}
document.addEventListener('keydown', e => {
  if (!session || document.querySelector('dialog[open]') || e.target === $('slider')) return
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) session.view.advance(1)
  if (['ArrowLeft', 'PageUp'].includes(e.key)) session.view.advance(-1)
})

showSettings()
store.clearUnfinished().catch(console.error)
showLibrary()
