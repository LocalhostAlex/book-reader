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
