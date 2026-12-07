import { describe, expect, it } from 'vitest'

import { sanitizeCanvasSvg } from '../CanvasEditor'

/**
 * Hard-coded expectations (not derived by calling sanitizeCanvasSvg again) so a
 * regression in the DOMPurify profile/forbid lists actually fails the test.
 */
describe('sanitizeCanvasSvg', () => {
  it('strips scripts, inline handlers and external references to a fixed SVG', () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><image href="https://example.com/x"/><rect onclick="alert(2)"/><text>Draft</text></svg>'

    expect(sanitizeCanvasSvg(source)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><image></image><rect></rect><text>Draft</text></svg>'
    )
  })

  it('drops forbidden SVG elements and href/xlink:href while keeping safe shapes', () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image href="https://example.com/x" xlink:href="https://example.com/y"/><use href="#x"/><circle r="5"/><title>ok</title></svg>'

    expect(sanitizeCanvasSvg(source)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image></image><circle r="5"></circle><title>ok</title></svg>'
    )
  })

  it('removes javascript: hrefs from links but keeps their text', () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text onclick="x()">hi</text></a></svg>'

    expect(sanitizeCanvasSvg(source)).toBe('<svg xmlns="http://www.w3.org/2000/svg"><a><text>hi</text></a></svg>')
  })
})
