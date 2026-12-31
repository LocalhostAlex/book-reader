// Text matching shared by EPUB and PDF search.
const QUOTES = { '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '‐': '-', '‑': '-' }
const SPACE = /\s/
const MARK = /\p{M}/u

/**
 * Simplifies text so that "cafe" finds "Café" and straight quotes find curly ones.
 * map[i] is where character i of the result came from.
 */
const fold = text => {
  const map = [], out = []
  let spaced = false
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 32 && code > 0 || code === 160 || code > 0x1fff && SPACE.test(text[i])) {
      if (!spaced) {
        out.push(' ')
        map.push(i)
      }
      spaced = true
    } else if (code < 128) { // nearly everything, so kept quick
      out.push(code > 64 && code < 91 ? String.fromCharCode(code + 32) : text[i])
      map.push(i)
      spaced = false
    } else if (code !== 0xad && code !== 0x200b) { // not soft hyphens or zero-width spaces
      const c = text[i]
      for (const unit of (QUOTES[c] ?? c.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()).split('')) {
        out.push(unit)
        map.push(i)
        spaced = false
      }
    }
  }
  return { out: out.join(''), map }
}

/** Every place the query appears, as { start, end } positions in the text. */
export const find = function* (text, query) {
  const needle = fold(query.trim()).out
  if (!needle) return
  const { out, map } = fold(text)
  for (let at = out.indexOf(needle); at > -1; at = out.indexOf(needle, at + needle.length)) {
    let end = map[at + needle.length - 1] + 1
    while (end < text.length && MARK.test(text[end])) end++ // keep accents with their letter
    yield { start: map[at], end }
  }
}

const tidy = text => text.replace(/[\s\0]+/g, ' ')

/** The words around a match. */
export const excerpt = (text, { start, end }, around = 60) => ({
  before: (start > around ? '…' : '') + tidy(text.slice(Math.max(0, start - around), start)).trimStart(),
  match: tidy(text.slice(start, end)),
  after: tidy(text.slice(end, end + around)).trimEnd() + (end + around < text.length ? '…' : ''),
})

export const snippet = text => {
  const clean = tidy(text ?? '').trim()
  return clean.length > 110 ? clean.slice(0, 110).trimEnd() + '…' : clean
}
