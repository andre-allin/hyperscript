// Lens: text shrinks close to the top and bottom edge of the screen. Pure geometry, tested.
// The middle keeps its size; in the edge zones the scale eases in: barely visible first, then fast.
const ZONE = 0.25 // height of one edge zone, as a part of the screen
const CALM = 8 // at least this many lines in the middle stay full size (keyboard up)
const MIN = 0.4 // scale at the very edge

// height = visible px, scrolled = px above the screen. Positions are px from the top of the screen.
export function makeLens (height, lineHeight, scrolled) {
  const zone = Math.max(1, Math.min(height * ZONE, (height - CALM * lineHeight) / 2))
  const top = Math.min(zone, Math.max(0, scrolled)) // grows from 0, so there's no gap above the title
  const bottom = height - zone
  const reach = zone / (1 - (1 - MIN) / 3) // px of the script that fit into one zone

  // Distance x into a zone: scale, and where it is drawn (= the integral of the scale, so lines never overlap)
  const scale = (x) => 1 - (1 - MIN) * Math.min(1, Math.max(0, x) / reach) ** 2
  const squeeze = (x) => x < reach ? x - (1 - MIN) * x ** 3 / (3 * reach ** 2) : zone + (x - reach) * MIN
  function stretch (y) {
    if (y >= zone) return reach + (y - zone) / MIN
    let a = 0
    let b = reach
    for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (squeeze(m) < y) a = m; else b = m }
    return (a + b) / 2
  }
  const map = (fn) => (y) => y < top ? top - fn(top - y) : y > bottom ? bottom + fn(y - bottom) : y

  return { top, bottom, scaleAt: (y) => scale(Math.max(top - y, y - bottom)), project: map(squeeze), unproject: map(stretch) }
}
