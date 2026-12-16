// Lens: text shrinks towards the edges of the screen. Pure geometry, tested.
// d = distance from the centre in the normal layout (px, negative = above).
export const BAND = 4 // lines above and below the centre that keep the full size
const STEP = 0.33 // px of font size lost per line beyond the band
const MIN = 0.6

export function makeLens (fontSize, lineHeight) {
  const band = BAND * lineHeight
  const k = STEP / fontSize / lineHeight // scale lost per px
  const far = (1 - MIN) / k // beyond the band: from here on the scale stays at MIN
  const farOut = far - k * far * far / 2

  const scaleAt = (d) => Math.max(MIN, 1 - k * Math.max(0, Math.abs(d) - band))
  // Where a point of the layout is drawn = the integral of the scale, so lines never overlap.
  function project (d) {
    const x = Math.abs(d) - band
    if (x <= 0) return d
    return Math.sign(d) * (band + (x < far ? x - k * x * x / 2 : farOut + (x - far) * MIN))
  }
  function unproject (p) {
    const y = Math.abs(p) - band
    if (y <= 0) return p
    return Math.sign(p) * (band + (y < farOut ? (1 - Math.sqrt(1 - 2 * k * y)) / k : far + (y - farOut) / MIN))
  }
  return { band, scaleAt, project, unproject }
}
