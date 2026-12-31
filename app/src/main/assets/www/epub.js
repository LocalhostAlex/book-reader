import { makeBook } from './vendor/foliate/view.js'
import { collapse, compare } from './vendor/foliate/epubcfi.js'
import { Overlayer } from './vendor/foliate/overlayer.js'
import { find, excerpt, snippet } from './text.js'
import { ZipReader, BlobReader, configure } from './vendor/foliate/vendor/zip.js'

configure({ useWebWorkers: false })

const text = value => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ')
  return text(value.name ?? Object.values(value)[0])
}

const DRM_FILES = ['META-INF/rights.xml', 'META-INF/license.lcpl', 'META-INF/sinf.xml']

export const epubDetails = async blob => {
  const entries = await new ZipReader(new BlobReader(blob)).getEntries()
  if (entries.some(entry => DRM_FILES.includes(entry.filename)))
    throw new Error('it is copy-protected (DRM), so only the shop’s own app can open it')
  const book = await makeBook(new File([blob], 'book.epub'))
  try {
    if (!book.sections?.length) throw new Error('it has no readable chapters')
    return {
      title: text(book.metadata?.title),
      author: text(book.metadata?.author),
      cover: await Promise.resolve(book.getCover?.()).catch(() => null),
    }
  } finally { book.destroy?.() }
}

const COLOURS = {
  sepia: { bg: '#f7efde', ink: '#3f3124', link: '#74461f' },
  dark: { bg: '#11161c', ink: '#c9d2da', link: '#8cc7d9' },
}

const css = ({ theme, size, font, spacing }) => {
  const c = COLOURS[theme]
  return `
    html { font-size: ${size}% !important; color-scheme: ${theme === 'dark' ? 'dark' : 'light'}; background: ${c?.bg ?? '#fff'} !important; }
    p, li, blockquote, dd { line-height: ${spacing} !important; }
    ${font === 'book' ? '' : `body, body :not(pre, code, kbd, samp) { font-family: ${font} !important; }`}
    pre { white-space: pre-wrap !important; }
    ${c ? `
      body { background: transparent !important; color: ${c.ink} !important; }
      body *:not(a, a *) { color: inherit !important; background-color: transparent !important; }
      a:any-link, a:any-link * { color: ${c.link} !important; }` : ''}`
}

const BLOCKS = 'p, div, li, blockquote, h1, h2, h3, h4, h5, h6, td, th, dt, dd, pre, figcaption, section, article, body'

/** A chapter's text, with what's needed to turn a position in it back into a place in the document. */
const readText = doc => {
  const nodes = []
  let all = '', block
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    const parent = node.parentElement
    if (parent.closest('script, style, rt, rp')) continue
    const within = parent.closest(BLOCKS)
    if (block && within !== block) all += '\0' // so a match can't run from one paragraph into the next
    block = within
    nodes.push({ node, start: all.length })
    all += node.data
  }
  const at = position => {
    let low = 0, high = nodes.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (nodes[middle].start <= position) low = middle
      else high = middle - 1
    }
    return [nodes[low].node, Math.min(position - nodes[low].start, nodes[low].node.length)]
  }
  return { all, rangeOf: ({ start, end }) => {
    const range = doc.createRange()
    range.setStart(...at(start))
    const [node, offset] = at(end - 1)
    range.setEnd(node, offset + 1)
    return range
  } }
}

export class EpubView {
  #hit = null // the search result being shown
  #view = document.createElement('foliate-view')
  #queue = 0
  #turning = false

  /** onMove({ location, fraction, chapter }), onTap(x in window pixels), onLink(url) */
  constructor(stage, { onMove, onTap, onLink }) {
    const view = this.#view
    stage.append(view)
    view.addEventListener('relocate', ({ detail }) => onMove({
      location: detail.cfi, fraction: detail.fraction ?? 0, chapter: detail.tocItem?.href,
      heading: text(detail.tocItem?.label).trim() }))
    view.addEventListener('create-overlay', () => this.#mark())
    view.addEventListener('draw-annotation', ({ detail }) => detail.draw(Overlayer.highlight, { color: '#ffab00' }))
    view.addEventListener('external-link', e => {
      e.preventDefault()
      onLink(e.detail.a.href)
    })
    this.#guard(view)
    view.addEventListener('click', e => onTap(e.clientX))
    view.addEventListener('load', ({ detail: { doc } }) => {
      this.#guard(doc.defaultView)
      doc.addEventListener('click', e => {
        if (e.target.closest?.('a[href]') || doc.getSelection()?.type === 'Range') return
        // Chapter frames can be scaled and scrolled, so convert to window pixels.
        const frame = doc.defaultView.frameElement
        const rect = frame.getBoundingClientRect()
        onTap(rect.left + e.clientX * rect.width / frame.offsetWidth)
      })
    })
  }

  async open(blob, location, settings) {
    await this.#view.open(new File([blob], 'book.epub'))
    this.apply(settings)
    await this.#view.init({ lastLocation: location, showTextStart: false })
  }
  apply(settings) {
    const { renderer } = this.#view
    if (!renderer) return
    renderer.setAttribute('flow', settings.flow)
    renderer.toggleAttribute('animated', !matchMedia('(prefers-reduced-motion: reduce)').matches)
    renderer.setStyles?.(css(settings))
  }
  /** Turns pages one at a time. Fast taps queue up instead of being lost. */
  async advance(direction) {
    this.#queue = Math.max(-4, Math.min(4, this.#queue + direction))
    if (this.#turning) return
    this.#turning = true
    try {
      while (this.#queue && this.#view.isConnected) {
        const step = Math.sign(this.#queue)
        this.#queue -= step
        await this.#still()
        await (step > 0 ? this.#view.goRight() : this.#view.goLeft())
      }
    } finally { this.#turning = false }
  }
  /** Hides touches from foliate-js while a page is turning. Taps still arrive as clicks. */
  #guard(target) {
    let ignoring = false
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'])
      target.addEventListener(type, e => {
        if (type === 'touchstart') ignoring = this.#turning
        if (ignoring || this.#turning) e.stopImmediatePropagation()
      }, { capture: true, passive: true })
  }
  /** foliate-js snaps to the nearest page after every touch. Turning during that would be undone. */
  async #still() {
    const frame = () => new Promise(resolve => {
      const timer = setTimeout(resolve, 100) // frames stop while the app is in the background
      requestAnimationFrame(() => { clearTimeout(timer); resolve() })
    })
    for (let last = NaN, i = 0; i < 15; i++) {
      await frame()
      await frame()
      const now = this.#view.renderer?.start ?? 0
      if (now === last) return
      last = now
    }
  }
  async *search(query) {
    const { sections } = this.#view.book
    for (const [index, section] of sections.entries()) {
      const hits = []
      const doc = await section.createDocument?.()
      if (doc?.body) {
        const { all, rangeOf } = readText(doc)
        for (const match of find(all, query)) {
          const range = rangeOf(match)
          hits.push({ target: this.#view.getCFI(index, range), ...excerpt(all, match),
            heading: text(this.#view.getProgressOf(index, range).tocItem?.label).trim() })
        }
      }
      yield { progress: (index + 1) / sections.length, hits }
    }
  }
  /** Goes to a search result and highlights it. Null clears the highlight. */
  async showHit(target) {
    if (this.#hit) await this.#view.deleteAnnotation({ value: this.#hit })
    this.#hit = target
    if (!target) return
    await this.#view.goTo(target)
    await this.#mark()
  }
  async #mark() {
    if (this.#hit) await this.#view.addAnnotation({ value: this.#hit })
  }

  async snippet() { return snippet(this.#view.lastLocation?.range?.toString()) }
  /** Whether a bookmarked place is on the page now showing. Pages change with the text size. */
  shows(bookmark, location) {
    const place = collapse(bookmark), start = collapse(location)
    const from = compare(place, start)
    return from === 0 || from > 0 && compare(place, collapse(location, true)) < 0
  }

  goToFraction(fraction) { return this.#view.goToFraction(fraction) }
  goTo(target) { return this.#view.goTo(target) }
  outline() {
    const convert = items => (items ?? []).map(({ label, href, subitems }) =>
      ({ label: text(label), target: href, subitems: convert(subitems) }))
    return convert(this.#view.book.toc)
  }
  close() {
    const { book } = this.#view
    try { if (this.#view.renderer) this.#view.close() } catch (e) { console.warn(e) }
    this.#view.remove()
    book?.destroy?.()
  }
}
