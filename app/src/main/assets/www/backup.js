// The backup file: an ordinary ZIP, so the books in it can be got at even without this app.
//   books/…       the book files, unchanged
//   covers/…      the shelf pictures
//   library.json  everything else: titles, reading positions, bookmarks and settings
// Nothing is compressed (books already are), which lets any part be read straight from the file.
import { parse, collapse } from './vendor/foliate/epubcfi.js'

const FORMAT = 'book-reader-backup'
const VERSION = 1
const CHUNK = 1 << 20
const BIG = 0xffffffff // where ZIP's original 32-bit fields run out
const MOST_BOOKS = 50000, LARGEST_LIST = 1 << 26, LARGEST_COVER = 1 << 22

/** A problem to show as it is. Its message finishes the sentence "Couldn't restore…: ". */
export class BackupError extends Error {}
const damaged = detail => new BackupError('the backup file is damaged or incomplete', { cause: detail })
const notBackup = () => new BackupError('that file isn’t a Book Reader backup')

// ---------- ZIP ----------
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1
  return n
})
const crc32 = (bytes, crc = 0) => {
  crc = ~crc
  for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8
  return ~crc >>> 0
}
const chunks = async function* (blob) {
  for (let at = 0; at < blob.size; at += CHUNK)
    yield new Uint8Array(await blob.slice(at, Math.min(at + CHUNK, blob.size)).arrayBuffer())
}

/** Little-endian fields: [size in bytes, value] pairs. */
const pack = (...fields) => {
  const bytes = new Uint8Array(fields.reduce((sum, [size]) => sum + size, 0))
  const view = new DataView(bytes.buffer)
  let at = 0
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true)
    else if (size === 4) view.setUint32(at, value, true)
    else view.setBigUint64(at, BigInt(value), true)
    at += size
  }
  return bytes
}

class Unreadable extends Error {}

class ZipWriter {
  #entries = []
  #offset = 0
  constructor(write) { this.write = write }
  async #put(bytes) {
    await this.write(bytes)
    this.#offset += bytes.length
  }
  /** Reads the file once for its checksum before writing anything, so an unreadable one leaves no trace. */
  async add(name, blob, date, onBytes = () => {}) {
    let crc = 0
    try {
      if (!blob?.size || blob.size >= BIG) throw new Error('bad size')
      for await (const bytes of chunks(blob)) {
        crc = crc32(bytes, crc)
        onBytes(bytes.length / 2)
      }
    } catch (e) { throw new Unreadable(name, { cause: e }) }
    const path = new TextEncoder().encode(name)
    const time = date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1
    const day = Math.max(0, date.getFullYear() - 1980) << 9 | date.getMonth() + 1 << 5 | date.getDate()
    const common = [[2, 0x0800], [2, 0], [2, time], [2, day], [4, crc], [4, blob.size], [4, blob.size], [2, path.length]]
    this.#entries.push({ path, common, offset: this.#offset })
    await this.#put(pack([4, 0x04034b50], [2, 20], ...common, [2, 0]))
    await this.#put(path)
    for await (const bytes of chunks(blob)) {
      await this.#put(bytes)
      onBytes(bytes.length / 2)
    }
  }
  async finish() {
    const start = this.#offset
    for (const { path, common, offset } of this.#entries) {
      const extra = offset >= BIG ? pack([2, 1], [2, 8], [8, offset]) : new Uint8Array()
      await this.#put(pack([4, 0x02014b50], [2, 45], [2, 45], ...common, [2, extra.length],
        [2, 0], [2, 0], [2, 0], [4, 0], [4, Math.min(offset, BIG)]))
      await this.#put(path)
      if (extra.length) await this.#put(extra)
    }
    const size = this.#offset - start, count = this.#entries.length
    if (start >= BIG || count >= 0xffff) {
      const at = this.#offset
      await this.#put(pack([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, start]))
      await this.#put(pack([4, 0x07064b50], [4, 0], [8, at], [4, 1]))
    }
    await this.#put(pack([4, 0x06054b50], [2, 0], [2, 0], [2, Math.min(count, 0xffff)], [2, Math.min(count, 0xffff)],
      [4, Math.min(size, BIG)], [4, Math.min(start, BIG)], [2, 0]))
  }
}

/** Lists a ZIP's entries by name. Every number in the file is checked before it's used. */
const readZip = async file => {
  const view = async (start, length) => {
    if (!(start >= 0 && length >= 0 && start + length <= file.size)) throw damaged('points outside the file')
    const buffer = await file.slice(start, start + length).arrayBuffer()
    if (buffer.byteLength !== length) throw damaged('short read')
    return new DataView(buffer)
  }
  if (file.size < 4 || (await view(0, 4)).getUint32(0, true) !== 0x04034b50) throw notBackup()

  // The end record sits in the last 22 bytes, or earlier if a comment follows it.
  const tailStart = Math.max(0, file.size - 22 - 0xffff)
  const tail = await view(tailStart, file.size - tailStart)
  let end = tail.byteLength - 22
  while (end >= 0 && !(tail.getUint32(end, true) === 0x06054b50 && end + 22 + tail.getUint16(end + 20, true) === tail.byteLength)) end--
  if (end < 0) throw damaged('no end record')
  let count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true)
  const endAt = tailStart + end
  if (count === 0xffff || size === BIG || start === BIG) {
    const locator = await view(endAt - 20, 20)
    if (locator.getUint32(0, true) !== 0x07064b50) throw damaged('no 64-bit locator')
    const record = await view(Number(locator.getBigUint64(8, true)), 56)
    if (record.getUint32(0, true) !== 0x06064b50) throw damaged('no 64-bit end record')
    count = Number(record.getBigUint64(32, true))
    size = Number(record.getBigUint64(40, true))
    start = Number(record.getBigUint64(48, true))
  }
  if (count > 2 * MOST_BOOKS + 1 || size > LARGEST_LIST || start + size > endAt) throw damaged('bad directory')

  const directory = await view(start, size)
  const entries = new Map()
  try {
    for (let at = 0, i = 0; i < count; i++) {
      if (directory.getUint32(at, true) !== 0x02014b50) throw damaged('bad entry')
      const [nameLength, extraLength, commentLength] = [28, 30, 32].map(o => directory.getUint16(at + o, true))
      const name = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength))
      let offset = directory.getUint32(at + 42, true)
      if (offset === BIG) { // the only 64-bit field this app writes
        const extra = at + 46 + nameLength
        if (directory.getUint16(extra, true) !== 1 || directory.getUint16(extra + 2, true) !== 8) throw damaged('bad offset')
        offset = Number(directory.getBigUint64(extra + 4, true))
      }
      entries.set(name, { offset, flags: directory.getUint16(at + 8, true), method: directory.getUint16(at + 10, true),
        crc: directory.getUint32(at + 16, true), stored: directory.getUint32(at + 20, true), size: directory.getUint32(at + 24, true) })
      at += 46 + nameLength + extraLength + commentLength
    }
  } catch (e) {
    throw e instanceof RangeError ? damaged(e) : e
  }

  /** The entry as a slice of the file: nothing is read until it's needed. */
  const open = async name => {
    const entry = entries.get(name)
    if (!entry) throw damaged(`missing ${name}`)
    if (entry.method !== 0 || entry.flags & 1 || entry.stored !== entry.size)
      throw new BackupError('another app has repacked the backup. Use the original file')
    const header = await view(entry.offset, 30)
    if (header.getUint32(0, true) !== 0x04034b50) throw damaged('bad local header')
    const from = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
    if (from + entry.size > start) throw damaged('entry runs past the end')
    return file.slice(from, from + entry.size)
  }
  /** A small entry's bytes, checked. */
  const read = async (name, most) => {
    const blob = await open(name)
    if (blob.size > most) throw damaged(`${name} is too large`)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (bytes.length !== blob.size || crc32(bytes) !== entries.get(name).crc) throw damaged(`${name} fails its checksum`)
    return bytes
  }
  return { has: name => entries.has(name), sizeOf: name => entries.get(name)?.size ?? 0, open, read }
}

// ---------- Checking what a backup says ----------
// A backup could have been edited by anyone, so only known fields with sensible values get through.
const string = (value, most) => typeof value === 'string' ? value.slice(0, most) : ''
const between = (value, low, high) => typeof value === 'number' && value >= low && value <= high ? value : null
const when = value => between(value, 1, Date.now())
const place = (value, kind) => {
  if (kind === 'pdf') return Number.isInteger(value) && value >= 1 && value < 1e6 ? value : null
  if (typeof value !== 'string' || value.length > 4000 || !/^epubcfi\(\/.*\)$/.test(value)) return null
  try {
    collapse(parse(value)) // the reader has to be able to follow it
    collapse(parse(value), true)
    return value
  } catch { return null }
}
const CHOICES = {
  theme: ['light', 'sepia', 'dark'], font: ['book', 'serif', 'sans-serif'], spacing: ['1.3', '1.5', '1.8'],
  flow: ['paginated', 'scrolled'], fit: ['page', 'width'],
}
const checkSettings = value => {
  const settings = {}
  for (const [name, choices] of Object.entries(CHOICES)) if (choices.includes(value?.[name])) settings[name] = value[name]
  if (Number.isInteger(value?.size) && between(value.size, 70, 250)) settings.size = value.size
  return settings
}
const checkBookmarks = (list, kind) => (Array.isArray(list) ? list.slice(0, 5000) : []).flatMap(bookmark => {
  const location = place(bookmark?.location, kind), fraction = between(bookmark?.fraction, 0, 1)
  if (location === null || fraction === null) return []
  return [{ location, fraction, label: string(bookmark.label, 100), heading: string(bookmark.heading, 300),
    snippet: string(bookmark.snippet, 300), added: when(bookmark.added) ?? Date.now() }]
})
const checkBook = (book, zip) => {
  const { id, kind, file, cover } = book ?? {}
  if (!/^[0-9a-f]{64}$/.test(id) || !['epub', 'pdf'].includes(kind) || typeof file !== 'string' || !zip.has(file))
    throw damaged('bad book entry')
  const location = place(book.location, kind), lastRead = when(book.lastRead)
  const clean = { id, kind, title: string(book.title, 1000).trim() || 'Untitled', author: string(book.author, 1000),
    added: when(book.added) ?? Date.now(), fraction: 0, bookmarks: checkBookmarks(book.bookmarks, kind) }
  if (location !== null && lastRead !== null)
    Object.assign(clean, { location, lastRead, fraction: between(book.fraction, 0, 1) ?? 0 })
  return { book: clean, file, size: zip.sizeOf(file), cover: typeof cover === 'string' && zip.has(cover) ? cover : null }
}

// ---------- Writing ----------
const fileName = (book, taken) => {
  const title = book.title.normalize().replace(/[\\/:*?"<>|\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '')
  const short = Array.from(title).slice(0, 80).join('').trim() || 'Book'
  let name = `books/${short}.${book.kind}`
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `books/${short} (${i}).${book.kind}`
  taken.add(name.toLowerCase())
  return name
}

/**
 * Writes the library out a piece at a time, never holding more than one piece in memory.
 * Returns the titles of any books whose files couldn't be read.
 */
export const writeBackup = async ({ books, getFile, settings, write, onProgress, signal }) => {
  const zip = new ZipWriter(async bytes => {
    signal.throwIfAborted()
    await write(bytes)
  })
  const now = new Date(), taken = new Set(), list = [], missing = []
  for (const [i, { cover, ...book }] of books.entries()) {
    signal.throwIfAborted()
    const file = await getFile(book.id).catch(() => null)
    const entry = { ...book, file: fileName(book, taken) }
    let done = 0
    try {
      await zip.add(entry.file, file, now, bytes => onProgress(i + (done += bytes) / file.size, book.title))
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e
      missing.push(book.title)
      continue
    }
    if (cover) try {
      await zip.add(`covers/${book.id}.jpg`, cover, now)
      entry.cover = `covers/${book.id}.jpg`
    } catch (e) { if (!(e instanceof Unreadable)) throw e }
    list.push(entry)
  }
  const details = { format: FORMAT, version: VERSION, created: now.getTime(), settings, books: list }
  await zip.add('library.json', new Blob([JSON.stringify(details)]), now)
  await zip.finish()
  return missing
}

// ---------- Reading ----------
/** Opens a backup and checks its contents list. The books themselves are checked as they're read. */
export const readBackup = async file => {
  const zip = await readZip(file)
  if (!zip.has('library.json')) throw notBackup()
  let details
  try { details = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await zip.read('library.json', LARGEST_LIST))) } catch (e) {
    throw e instanceof BackupError ? e : e instanceof SyntaxError || e instanceof TypeError ? damaged(e) : e
  }
  if (details?.format !== FORMAT || !Number.isInteger(details.version)) throw notBackup()
  if (details.version > VERSION) throw new BackupError('it was made by a newer version of Book Reader. Update the app first')
  if (!Array.isArray(details.books) || details.books.length > MOST_BOOKS) throw damaged('bad book list')
  const entries = details.books.map(book => checkBook(book, zip))
  if (new Set(entries.map(({ book }) => book.id)).size !== entries.length) throw damaged('a book is listed twice')
  return {
    created: when(details.created), settings: checkSettings(details.settings), entries,
    /** The book's file, only if it's exactly the one that was backed up. */
    readBook: async ({ book, file: name }) => {
      const blob = await zip.open(name)
      const buffer = await blob.arrayBuffer()
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
      if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== book.id) throw damaged(`${name} has changed`)
      const head = new TextDecoder('latin1').decode(buffer.slice(0, 1024))
      if (!(book.kind === 'epub' ? head.startsWith('PK\x03\x04') : head.includes('%PDF-'))) throw damaged(`${name} is the wrong kind`)
      return new Blob([buffer], { type: book.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' })
    },
    readCover: async ({ cover }) => cover && new Blob([await zip.read(cover, LARGEST_COVER)], { type: 'image/jpeg' }),
  }
}

// ---------- Merging ----------
const sameTitle = book => JSON.stringify([book.title, book.author].map(s => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()))

/** Sorts a backup's books by what restoring them would mean for the library that's here. */
export const compareWith = (entries, library, hasFile) => {
  const here = new Map(library.map(book => [book.id, book]))
  const titles = new Set(library.map(sameTitle))
  const result = { add: [], twins: [], known: [], newer: 0, bookmarks: 0 }
  for (const entry of entries) {
    const mine = here.get(entry.book.id)
    if (!mine) {
      result[titles.has(sameTitle(entry.book)) ? 'twins' : 'add'].push(entry)
      continue
    }
    result.known.push({ ...entry, lost: !hasFile.has(mine.id) })
    if (mine.lastRead && entry.book.lastRead > mine.lastRead && entry.book.location !== mine.location) result.newer++
    result.bookmarks += merge(mine, entry.book).bookmarks.length - (mine.bookmarks?.length ?? 0)
  }
  return result
}

/** Adds to a book that's already here. Your place only moves if you never opened it, or `moveOn` says so. */
export const merge = (mine, theirs, { moveOn = false } = {}) => {
  const places = new Set(mine.bookmarks?.map(bookmark => bookmark.location))
  const result = { ...mine, bookmarks: [...mine.bookmarks ?? [], ...theirs.bookmarks.filter(({ location }) => !places.has(location) && places.add(location))]
    .sort((a, b) => a.fraction - b.fraction) }
  if (theirs.lastRead && (!mine.lastRead || moveOn && theirs.lastRead > mine.lastRead))
    Object.assign(result, { location: theirs.location, fraction: theirs.fraction, lastRead: theirs.lastRead })
  return result
}
