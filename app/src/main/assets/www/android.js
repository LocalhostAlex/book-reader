// The private line to the Android side, used to save a backup where the user chooses.
// Android opens it once the page has loaded. Book pages are in frames and can't reach it.
let port = null
addEventListener('message', e => {
  if (e.data === 'book-reader' && e.ports[0] && (!e.source || e.source === window)) port = e.ports[0]
})

/** Every request gets exactly one answer: "ok", "cancelled" or "error:<reason>". */
const request = message => new Promise((resolve, reject) => {
  if (!port) return reject(new Error('the app can’t reach Android. Close it and open it again'))
  port.onmessage = ({ data }) => data.startsWith('error:') ? reject(new Error(data.slice(6))) : resolve(data)
  port.postMessage(message)
})

/** Keeps the screen on during long jobs, so Android doesn't pause the app. */
export const stayAwake = on => request(on ? 'awake:on' : 'awake:off').catch(() => {})

const PIECE = 1 << 20
const base64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1))
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

/** Opens Android's "save as" screen. Resolves to null if the user backs out. */
export const saveFile = async name => {
  if (await request(`save:${name}`) === 'cancelled') return null
  let waiting = [], size = 0
  const send = async () => {
    if (!size) return
    const data = await base64(new Blob(waiting))
    waiting = []
    size = 0
    await request(`write:${data}`) // waits for the disk, so pieces never pile up in memory
  }
  return {
    write: async bytes => {
      waiting.push(bytes)
      size += bytes.length
      if (size >= PIECE) await send()
    },
    finish: async () => {
      await send()
      await request('finish')
    },
    /** Gives up and removes the unfinished file. */
    abort: () => request('abort').catch(() => {}),
  }
}
