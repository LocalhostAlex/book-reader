import { makeBook } from './vendor/foliate/view.js'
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

export class EpubView {
  #view = document.createElement('foliate-view')

  /** onMove({ location, fraction, chapter }), onTap(x in window pixels), onLink(url) */
  constructor(stage, { onMove, onTap, onLink }) {
    const view = this.#view
    stage.append(view)
    view.addEventListener('relocate', ({ detail }) => onMove({
      location: detail.cfi, fraction: detail.fraction ?? 0, chapter: detail.tocItem?.href }))
    view.addEventListener('external-link', e => {
      e.preventDefault()
      onLink(e.detail.a.href)
    })
    view.addEventListener('click', e => onTap(e.clientX))
    view.addEventListener('load', ({ detail: { doc } }) => {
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
    renderer.setStyles?.(css(settings))
  }
  advance(direction) { return direction > 0 ? this.#view.goRight() : this.#view.goLeft() }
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
