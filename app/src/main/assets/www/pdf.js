import { play } from './motion.js'
import { find, excerpt, snippet } from './text.js'
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs'

const base = new URL('./vendor/pdfjs/', import.meta.url).href
pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs'

const MAX_PIXELS = 16e6 // keeps canvas memory within what tablets allow
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

/** askPassword(wrongBefore) resolves to a password, or null to give up. */
export const openPdf = async (blob, askPassword) => {
  const task = pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    cMapUrl: base + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
    enableXfa: false,
  })
  let cancelled = false
  if (askPassword) task.onPassword = async (submit, reason) => {
    const password = await askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD)
    if (password != null) return submit(password)
    cancelled = true
    task.destroy()
  }
  try { return await task.promise } catch (e) {
    if (cancelled) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' })
    throw e
  }
}
export const isPasswordError = e => e?.name === 'PasswordException'

const draw = (page, scale) => {
  const canvas = document.createElement('canvas')
  const viewport = page.getViewport({ scale })
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  const task = page.render({ canvas, viewport })
  return { canvas, task }
}

export const pdfCover = async pdf => {
  const page = await pdf.getPage(1)
  const { canvas, task } = draw(page, 400 / page.getViewport({ scale: 1 }).width)
  await task.promise
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
}

const readText = async page => {
  const { items, styles } = await page.getTextContent()
  const parts = []
  let all = ''
  for (const item of items) {
    if (item.str) parts.push({ item, start: all.length, font: styles[item.fontName]?.fontFamily ?? 'sans-serif' })
    all += item.str ?? ''
    if (item.hasEOL) all += ' '
  }
  return { all, parts }
}

const ruler = document.createElement('canvas').getContext('2d')
/** Boxes around a match, in PDF units. A PDF only places runs of text, so positions inside one are measured. */
const boxesFor = (parts, { start, end }) => parts.flatMap(({ item, start: at, font }) => {
  const from = Math.max(start - at, 0), to = Math.min(end - at, item.str.length)
  if (from >= to) return []
  ruler.font = `100px ${font}`
  const total = ruler.measureText(item.str).width || 1
  const part = length => ruler.measureText(item.str.slice(0, length)).width / total * item.width
  const [a, b, c, d, x, y] = item.transform
  const along = Math.hypot(a, b) || 1, up = Math.hypot(c, d) || 1
  const point = (right, high) => [x + a / along * right + c / up * high, y + b / along * right + d / up * high]
  const height = item.height || up
  return [[point(part(from), -0.25 * height), point(part(to), 0.95 * height)]]
})

/** Shows one page at a time. Calls onMove(page) whenever the page changes. */
export class PdfView {
  #box = document.createElement('div')
  #current = null   // the canvas on screen
  #ready = new Map() // finished canvases, by page and scale
  #turn = 0         // rises with every render, so stale ones can bow out
  #task = null
  #zoom = 1
  #observer
  #resizeTimer
  #stage
  #drag = 0         // how far a finger has pulled the page sideways
  #leaving = null   // the page sliding away
  #hit = null       // the search result being shown: { page, boxes }
  #marks = document.createElement('div')
  #revealing = false

  constructor(stage, pdf, { page = 1, fit = 'page', onMove, onTap }) {
    this.pdf = pdf
    this.count = pdf.numPages
    this.page = clamp(page, 1, this.count)
    this.fit = fit
    this.onMove = onMove
    this.#box.className = 'pdf'
    this.#marks.className = 'marks'
    this.#stage = stage
    stage.append(this.#box)
    this.#gestures()
    this.#box.addEventListener('click', e => onTap(e.clientX))
    this.#observer = new ResizeObserver(() => {
      clearTimeout(this.#resizeTimer)
      this.#resizeTimer = setTimeout(() => this.#render(), 100)
    })
    this.#observer.observe(this.#box)
  }

  async #prepare(number) {
    const page = await this.pdf.getPage(number)
    const natural = page.getViewport({ scale: 1 })
    const { clientWidth: w, clientHeight: h } = this.#box
    const byWidth = w / natural.width
    const scale = (this.fit === 'width' ? byWidth : Math.min(byWidth, h / natural.height)) * this.#zoom
    const width = natural.width * scale, height = natural.height * scale
    const density = Math.min(devicePixelRatio, 3, Math.sqrt(MAX_PIXELS / (width * height)))
    return { page, width, height, scale: scale * density, key: `${number}@${(scale * density).toFixed(4)}` }
  }

  async #canvas(number, turn) {
    const { page, width, height, scale, key } = await this.#prepare(number)
    if (turn !== this.#turn) return null
    if (!this.#ready.has(key)) {
      const { canvas, task } = draw(page, scale)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      this.#task = task
      try { await task.promise } catch (e) {
        if (e?.name === 'RenderingCancelledException') return null
        throw e
      } finally { if (this.#task === task) this.#task = null }
      this.#ready.set(key, canvas)
      while (this.#ready.size > 3) {
        const oldest = [...this.#ready.keys()].find(k => this.#ready.get(k) !== this.#current)
        this.#ready.get(oldest).width = 0 // frees its memory now
        this.#ready.delete(oldest)
      }
    }
    return this.#ready.get(key)
  }

  async #render(after, turned = 0) {
    const turn = ++this.#turn
    this.#task?.cancel()
    if (!this.#box.clientWidth) return
    try {
      const canvas = await this.#canvas(this.page, turn)
      if (!canvas || turn !== this.#turn) return
      canvas.getAnimations().forEach(animation => animation.cancel())
      const slide = turned ? this.#lift(turned) : null
      canvas.style.transform = ''
      this.#current = canvas
      this.#box.replaceChildren(canvas)
      after?.()
      await this.#mark()
      slide?.()
      if (this.page < this.count) await this.#canvas(this.page + 1, turn)
    } catch (e) { console.error(e) }
  }

  /** Moves the current page to a layer above, ready to slide off. Returns the function that slides it. */
  #lift(direction) {
    this.#leaving?.remove()
    const old = this.#current
    if (!old?.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const drag = this.#drag
    this.#drag = 0
    old.style.transform = ''
    const from = old.getBoundingClientRect(), stage = this.#stage.getBoundingClientRect()
    Object.assign(old.style, { left: `${from.left - stage.left}px`, top: `${from.top - stage.top}px` })
    const layer = this.#leaving = document.createElement('div')
    layer.className = 'leaving'
    layer.append(old)
    this.#stage.append(layer)
    return () => {
      const distance = direction > 0 ? -(from.right - stage.left + 30) : stage.right - from.left + 30
      play(old, [{ transform: `translateX(${drag}px)` }, { transform: `translateX(${distance}px)` }],
        { duration: 300, easing: 'cubic-bezier(.3, .1, .3, 1)' }).then(() => layer.remove())
      play(this.#current, [{ opacity: 0.35, scale: 0.97 }, { opacity: 1, scale: 1 }], { duration: 300, easing: 'ease-out' })
    }
  }
  #springBack() {
    this.#marks.hidden = false
    if (!this.#drag) return
    const canvas = this.#current
    canvas.style.transform = ''
    play(canvas, [{ transform: `translateX(${this.#drag}px)` }, { transform: 'none' }], { duration: 220, easing: 'ease-out' })
    this.#drag = 0
  }

  goTo(page, atEnd = false) {
    page = clamp(Math.round(page), 1, this.count)
    if (page === this.page) return this.#springBack()
    const direction = Math.sign(page - this.page)
    this.page = page
    this.onMove(page)
    this.#render(() => { this.#box.scrollTop = atEnd ? this.#box.scrollHeight : 0 }, direction)
  }

  /** Moves down (1) or up (-1) the page if there is more to see, then to the next page. */
  advance(direction) {
    const { scrollTop, scrollHeight, clientHeight } = this.#box
    const left = direction > 0 ? scrollHeight - clientHeight - scrollTop : scrollTop
    if (left > 4) this.#box.scrollBy({ top: direction * clientHeight * 0.9, behavior: 'smooth' })
    else this.goTo(this.page + direction, direction < 0)
  }

  setFit(fit) {
    this.fit = fit
    this.#zoom = 1
    this.#render(() => this.#box.scrollTo(0, 0))
  }

  #gestures() {
    const box = this.#box
    let start = null, pinch = null
    const spread = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    box.addEventListener('touchstart', e => {
      if (e.touches.length === 2 && this.#current) {
        const x = (e.touches[0].clientX + e.touches[1].clientX) / 2
        const y = (e.touches[0].clientY + e.touches[1].clientY) / 2
        const rect = this.#current.getBoundingClientRect()
        pinch = { x, y, size: spread(e.touches), ratio: 1,
          fx: (x - rect.left) / rect.width, fy: (y - rect.top) / rect.height, w: rect.width, h: rect.height }
        this.#springBack()
        start = null
      } else if (e.touches.length === 1) {
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY, scroll: box.scrollLeft,
          fits: box.scrollWidth <= box.clientWidth + 2, sideways: null }
      }
    }, { passive: true })
    box.addEventListener('touchmove', e => {
      if (start?.fits && this.#current) { // the page follows the finger
        const dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y
        start.sideways ??= Math.hypot(dx, dy) < 8 ? null : Math.abs(dx) > 1.5 * Math.abs(dy)
        if (!start.sideways) return
        if (e.cancelable) e.preventDefault()
        this.#marks.hidden = true
        const edge = dx > 0 ? this.page === 1 : this.page === this.count
        this.#drag = edge ? dx / 5 : dx
        this.#current.style.transform = `translateX(${this.#drag}px)`
        return
      }
      if (!pinch || e.touches.length !== 2) return
      if (e.cancelable) e.preventDefault()
      const ratio = clamp(this.#zoom * spread(e.touches) / pinch.size, 1, 5) / this.#zoom
      pinch.ratio = ratio
      this.#marks.hidden = true
      this.#current.style.transform =
        `translate(${pinch.fx * pinch.w * (1 - ratio)}px, ${pinch.fy * pinch.h * (1 - ratio)}px) scale(${ratio})`
    }, { passive: false })
    const end = e => {
      if (pinch) {
        if (e.touches.length > 1) return
        const { ratio, fx, fy, x, y } = pinch
        pinch = null
        this.#zoom *= ratio
        this.#render(() => {
          box.scrollLeft = fx * this.#current.offsetWidth - x
          box.scrollTop = fy * this.#current.offsetHeight - y
        })
      } else if (start && e.type === 'touchend') {
        const dx = e.changedTouches[0].clientX - start.x
        const dy = e.changedTouches[0].clientY - start.y
        // A sideways drag that panned a zoomed page isn't a page turn.
        const panned = Math.abs(box.scrollLeft - start.scroll) > 2
        if (!panned && Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) this.goTo(this.page - Math.sign(dx))
        else this.#springBack()
      } else this.#springBack()
      start = null
    }
    box.addEventListener('touchend', end)
    box.addEventListener('touchcancel', end)
  }

  async *search(query) {
    for (let number = 1; number <= this.count; number++) {
      const { all, parts } = await readText(await this.pdf.getPage(number))
      yield { progress: number / this.count, blank: !all.trim(), hits: [...find(all, query)].map(match => ({
        target: { page: number, boxes: boxesFor(parts, match) }, ...excerpt(all, match), heading: `Page ${number}` })) }
    }
  }
  /** Goes to a search result and highlights it. Null clears the highlight. */
  showHit(target) {
    this.#hit = target
    this.#revealing = !!target
    if (!target || target.page === this.page) return this.#mark()
    this.goTo(target.page)
  }
  async #mark() {
    this.#marks.remove()
    const hit = this.#hit, canvas = this.#current
    if (hit?.page !== this.page || !canvas) return
    const view = (await this.pdf.getPage(hit.page)).getViewport({ scale: 1 })
    if (hit !== this.#hit || canvas !== this.#current || !canvas.isConnected) return
    const scale = canvas.offsetWidth / view.width
    this.#marks.replaceChildren(...hit.boxes.map(corners => {
      const [[x1, y1], [x2, y2]] = corners.map(([x, y]) => view.convertToViewportPoint(x, y))
      const mark = document.createElement('div')
      Object.assign(mark.style, {
        left: `${canvas.offsetLeft + Math.min(x1, x2) * scale}px`, top: `${canvas.offsetTop + Math.min(y1, y2) * scale}px`,
        width: `${Math.abs(x2 - x1) * scale}px`, height: `${Math.abs(y2 - y1) * scale}px` })
      return mark
    }))
    this.#marks.hidden = false
    this.#box.append(this.#marks)
    if (this.#revealing) this.#marks.firstChild?.scrollIntoView({ block: 'center', inline: 'nearest' })
    this.#revealing = false
  }

  async snippet() { return snippet((await readText(await this.pdf.getPage(this.page))).all) }
  shows(bookmark, location) { return bookmark === location }

  async outline() {
    const convert = items => Promise.all((items ?? []).map(async item => {
      let page = null
      try {
        const dest = typeof item.dest === 'string' ? await this.pdf.getDestination(item.dest) : item.dest
        if (dest) page = typeof dest[0] === 'number' ? dest[0] + 1 : await this.pdf.getPageIndex(dest[0]) + 1
      } catch { /* a broken bookmark just isn't tappable */ }
      return { label: item.title, target: page, subitems: await convert(item.items) }
    }))
    return convert(await this.pdf.getOutline())
  }

  close() {
    this.#turn++
    this.#task?.cancel()
    clearTimeout(this.#resizeTimer)
    this.#observer.disconnect()
    this.#box.remove()
    this.#leaving?.remove()
    this.pdf.loadingTask.destroy()
  }
}
