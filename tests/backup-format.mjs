// The backup file beyond 4 GB, where ZIP switches to 64-bit sizes. Runs in Node with a pretend file.
import { writeBackup, readBackup, compareWith, merge } from '../app/src/main/assets/www/backup.js'
import { createHash } from 'node:crypto'

let failed = 0
const ok = (name, condition, detail = '') => {
  failed += !condition
  console.log(condition ? 'PASS' : 'FAIL', name, detail)
}

/** Blob-like runs of zeros and real bytes, so gigabytes take no memory. */
class Sparse {
  constructor(parts = []) { this.parts = parts; this.size = parts.reduce((sum, { size }) => sum + size, 0) }
  slice(from = 0, to = this.size) {
    const out = []
    let at = 0
    for (const part of this.parts) {
      const a = Math.max(from - at, 0), b = Math.min(to - at, part.size)
      if (a < b) out.push({ size: b - a, bytes: part.bytes?.subarray(a, b) })
      at += part.size
    }
    return new Sparse(out)
  }
  async arrayBuffer() {
    const all = new Uint8Array(this.size)
    let at = 0
    for (const { size, bytes } of this.parts) { if (bytes) all.set(bytes, at); at += size }
    return all.buffer
  }
}
const head = new TextEncoder().encode('%PDF-1.7\n')
const gigabyte = new Sparse([{ size: head.length, bytes: head }, { size: 1e9 }])
const small = new Blob(['%PDF-1.4 small'])
const id = createHash('sha256').update('%PDF-1.4 small').digest('hex')
const books = [0, 1, 2, 3, 4].map(i => ({ id: String(i).repeat(64), kind: 'pdf', title: `Huge ${i}`, author: '', added: 1, fraction: 0 }))
books.push({ id, kind: 'pdf', title: 'A/B: "c"?', author: 'É', added: 5, fraction: 0.5, location: 3, lastRead: 9, bookmarks: [] })

const parts = []
const missing = await writeBackup({ books, settings: { theme: 'dark' }, onProgress() {}, signal: new AbortController().signal,
  getFile: async key => key === id ? small : gigabyte,
  write: async bytes => parts.push(bytes.length > 1e5 && bytes.every(b => b === 0) ? { size: bytes.length } : { size: bytes.length, bytes: bytes.slice() }) })
const file = new Sparse(parts)
ok('written past 4 GB', file.size > 5e9 && !missing.length, `${(file.size / 1e9).toFixed(2)} GB`)
const backup = await readBackup(file)
ok('read back', backup.entries.length === 6 && backup.settings.theme === 'dark')
const last = backup.entries[5]
ok('a book beyond 4 GB', await (await backup.readBook(last)).text() === '%PDF-1.4 small' && last.file === 'books/A B c.pdf', last.file)
ok('its details', last.book.location === 3 && last.book.fraction === 0.5 && last.book.author === 'É')

// 70,000 entries is past ZIP's original limit too.
const many = []
for (let i = 0; i < 35000; i++) many.push({ ...books[5], id: i.toString(16).padStart(64, '0'), title: 'Same title', cover: small })
const chunks = []
await writeBackup({ books: many, settings: {}, onProgress() {}, signal: new AbortController().signal, getFile: async () => small, write: async bytes => chunks.push(bytes) })
const count = (await readBackup(new Blob(chunks))).entries
ok('35,000 books with covers', count.length === 35000 && new Set(count.map(x => x.file)).size === 35000)

// Any cut or any changed directory byte must end in a clear refusal, never a crash or a hang.
const bytes = []
await writeBackup({ books: [books[5]], settings: {}, onProgress() {}, signal: new AbortController().signal, getFile: async () => small, write: async b => bytes.push(...b) })
const whole = Uint8Array.from(bytes), odd = []
const load = async data => { const b = await readBackup(new Blob([data])); for (const entry of b.entries) await b.readBook(entry); return b }
for (let n = 0; n < whole.length; n++) await load(whole.subarray(0, n)).then(() => odd.push(`cut ${n}`), e => e.constructor.name === 'BackupError' || odd.push(`cut ${n}: ${e}`))
ok('every cut is refused', !odd.length, odd.slice(0, 3).join())
let accepted = 0
for (let n = 0; n < whole.length; n++) for (const flip of [1, 128, 255]) {
  const copy = whole.slice(); copy[n] ^= flip
  await load(copy).then(b => { accepted++; if (b.entries[0].book.location !== 3) odd.push(`byte ${n}`) }, e => e.constructor.name === 'BackupError' || odd.push(`byte ${n}: ${e}`))
}
ok('changed bytes are refused or harmless', !odd.length, `${accepted} of ${whole.length * 3} were in unused fields (dates, versions). ${odd.slice(0, 3).join()}`)

const place = (location, lastRead) => ({ id, title: 'T', author: '', location, fraction: location / 10, lastRead, bookmarks: [{ location, fraction: location / 10 }] })
ok('newer place needs asking', merge(place(2, 10), place(5, 20)).location === 2 && merge(place(2, 10), place(5, 20), { moveOn: true }).location === 5)
ok('older place is never used', merge(place(2, 30), place(5, 20), { moveOn: true }).location === 2)
ok('unopened book takes the place', merge({ id, title: 'T', author: '' }, place(5, 20)).location === 5)
ok('newer places are counted', compareWith([{ book: place(5, 20) }], [place(2, 10)], new Set([id])).newer === 1)
process.exit(failed ? 1 : 0)
