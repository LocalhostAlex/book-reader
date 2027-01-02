// The library lives in IndexedDB, in the app's private storage.
// Book files are kept apart from their details so listing the shelf stays fast.
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('library', 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('books', { keyPath: 'id' })
    request.result.createObjectStore('files')
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const run = async (mode, work) => {
  const tx = (await database).transaction(['books', 'files'], mode)
  const request = work(tx.objectStore('books'), tx.objectStore('files'))
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request?.result)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

export const listBooks = () => run('readonly', books => books.getAll())
export const getBook = id => run('readonly', books => books.get(id))
export const getFile = id => run('readonly', (_, files) => files.get(id))
export const addBook = (book, file) => run('readwrite', (books, files) => {
  files.put(file, book.id)
  return books.put(book)
})
export const removeBook = id => run('readwrite', (books, files) => {
  files.delete(id)
  books.delete(id)
})
export const updateBook = (id, changes) => run('readwrite', books => {
  const request = books.get(id)
  request.onsuccess = () => { if (request.result) books.put({ ...request.result, ...changes }) }
})

// ---------- Restoring ----------
// Files are stored first, out of sight: a book only exists once it has an entry in `books`. The
// entries are then all added in one transaction, so a restore happens completely or not at all.
// The list under this key says which files to clear up if the app is closed part-way.
const UNFINISHED = 'restoring'

export const filesHeld = async () => new Set(await run('readonly', (_, files) => files.getAllKeys()))
export const beginRestore = ids => run('readwrite', (_, files) => files.put(ids, UNFINISHED))
export const holdFile = (id, file) => run('readwrite', (_, files) => files.put(file, id))
/** merge(mine, theirs) decides what becomes of a book that's already here. */
export const commitRestore = (incoming, merge) => run('readwrite', (books, files) => {
  for (const book of incoming) {
    const request = books.get(book.id)
    request.onsuccess = () => books.put(request.result ? merge(request.result, book) : book)
  }
  files.delete(UNFINISHED)
})
/** Removes files an unfinished restore left behind. Never touches one that belongs to a book. */
export const clearUnfinished = () => run('readwrite', (books, files) => {
  const request = files.get(UNFINISHED)
  request.onsuccess = () => {
    if (!request.result) return
    for (const id of request.result) {
      const owner = books.getKey(id)
      owner.onsuccess = () => { if (owner.result === undefined) files.delete(id) }
    }
    files.delete(UNFINISHED)
  }
})
