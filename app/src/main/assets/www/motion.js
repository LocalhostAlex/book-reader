// All movement uses transform and opacity only, which tablets can animate smoothly.
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Runs an animation. Always resolves, even if it's interrupted or the app is in the background. */
export const play = (el, frames, options) => {
  if (calm()) options = { ...options, duration: 0, delay: 0 }
  const animation = el.animate(frames, options)
  return Promise.race([
    animation.finished.catch(() => {}),
    new Promise(resolve => setTimeout(resolve, options.duration + (options.delay ?? 0) + 250)),
  ])
}

const NOTHING = { landed: Promise.resolve(), reveal: async () => {}, cancel: () => {} }

/**
 * Opening: the book leaves its shelf, comes to the middle and its cover swings open until the
 * page fills the screen. `back` plays the same thing in reverse.
 */
export const fly = (cover, { back = false } = {}) => {
  const from = cover?.getBoundingClientRect()
  if (!from?.width || calm()) return NOTHING

  // Laid out at its large size, so the cover stays sharp when it grows.
  const ratio = from.width / from.height
  const height = Math.min(innerHeight * 0.8, innerWidth * 0.8 / ratio), width = height * ratio
  const add = (parent, className) => {
    const el = document.createElement('div')
    el.className = className
    parent.append(el)
    return el
  }
  const flight = add(document.body, 'flight')
  const shade = add(flight, 'shade')
  const volume = add(flight, 'volume')
  Object.assign(volume.style, { width: `${width}px`, height: `${height}px` })
  add(volume, 'leaf')
  const board = add(volume, 'board')
  const copy = cover.cloneNode(true)
  copy.querySelector('.ribbon')?.remove()
  board.append(copy)
  cover.style.visibility = 'hidden'

  const at = (x, y, scale) => `translate(${x}px, ${y}px) scale(${scale})`
  const fill = 1.04 * Math.max(innerWidth / width, innerHeight / height)
  const shelf = at(from.left, from.top, from.width / width)
  const middle = at((innerWidth - width) / 2, (innerHeight - height) / 2, 1)
  const page = at((innerWidth - width * fill) / 2, (innerHeight - height * fill) / 2, fill)

  const timing = { duration: back ? 620 : 760, fill: 'both', direction: back ? 'reverse' : 'normal' }
  const landed = Promise.all([
    play(shade, [{ opacity: 0 }, { opacity: 0.75, offset: 0.45 }, { opacity: 0.75 }], timing),
    play(volume, [
      { transform: shelf, easing: 'cubic-bezier(.3, .7, .2, 1)' },
      { transform: middle, offset: 0.48, easing: 'cubic-bezier(.6, 0, .3, 1)' },
      { transform: page },
    ], timing),
    play(board, [
      { transform: 'rotateY(0deg)', opacity: 1 },
      { transform: 'rotateY(0deg)', opacity: 1, offset: 0.4, easing: 'cubic-bezier(.5, 0, .4, 1)' },
      { transform: 'rotateY(-100deg)', opacity: 1, offset: 0.85 },
      { transform: 'rotateY(-125deg)', opacity: 0 },
    ], timing),
  ])
  const cancel = () => {
    cover.style.visibility = ''
    flight.remove()
  }
  return {
    landed: back ? landed.then(cancel) : landed,
    reveal: async () => {
      await play(flight, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' })
      cancel()
    },
    cancel,
  }
}

/** After a redraw: `before` holds where each book was. Moved books glide, new ones are set down. */
export const settle = (slots, before) => {
  if (calm()) return
  let fresh = 0
  for (const [id, slot] of slots) {
    const old = before.get(id), now = slot.getBoundingClientRect()
    if (!old) {
      play(slot.cover, [
        { opacity: 0, transform: 'translateY(-34px) rotate(-3deg)' },
        { opacity: 1, transform: 'translateY(0) rotate(1.2deg)', offset: 0.7 },
        { opacity: 1, transform: 'none' },
      ], { duration: 420, delay: Math.min(fresh++, 14) * 45, easing: 'ease-out', fill: 'backwards' })
    } else if (Math.abs(old.left - now.left) + Math.abs(old.top - now.top) > 2) {
      play(slot, [{ transform: `translate(${old.left - now.left}px, ${old.top - now.top}px)` }, { transform: 'none' }],
        { duration: 360, easing: 'cubic-bezier(.2, .8, .2, 1)' })
    }
  }
}
