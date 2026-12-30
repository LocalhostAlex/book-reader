import * as store from './storage.js'
import { openPdf, isPasswordError, pdfCover, PdfView } from './pdf.js'
import { play, fly, settle } from './motion.js'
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
for (const id of ['settings', 'toc', 'update'])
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
let session = null // the open book: { id, kind, view, chapter, pending }
let opening = false
let saveTimer

const save = async () => {
  clearTimeout(saveTimer)
  if (!session?.pending) return
  const { id, pending } = session
  session.pending = null
  await store.updateBook(id, { ...pending, lastRead: Date.now() })
}
const moved = (current, { location, fraction, chapter, label }) => {
  if (session !== current) return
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
    $('stage').replaceChildren()
    $('reader').hidden = false
    $('reader').classList.add('clean', 'waiting') // laid out, but unseen until the flight lands
    $('book-title').textContent = book.title
    document.body.dataset.kind = book.kind
    document.title = 'Reading' // tells the Android side to go full screen
    const current = session = { id, kind: book.kind }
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
  $('toc').showModal()
  $('toc-list').querySelector('.current')?.scrollIntoView({ block: 'center' })
}

/** The Android back button. Returns true if there was something to go back from. */
window.handleBack = () => {
  const dialog = document.querySelector('dialog[open]')
  if (dialog) dialog.close('cancel')
  else if (opening || closing) return true // let the animation finish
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
showLibrary()
