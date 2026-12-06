import { describe, expect, it } from 'vitest'

import { markdownToMindmapSource, MERMAID_MINDMAP_NO_HEADINGS } from '@cherrystudio/ui/mermaid'

describe('markdownToMindmapSource', () => {
  it('nests headings by their level and keeps later siblings on the same depth', () => {
    expect(markdownToMindmapSource('# Plan\n## Research\n### Notes\n## Draft')).toBe(
      ['mindmap', '  root((Plan))', '    Research', '      Notes', '    Draft'].join('\n')
    )
  })

  it('makes extra top-level headings children of the first one', () => {
    expect(markdownToMindmapSource('# First\n# Second\n# Third')).toBe(
      ['mindmap', '  root((First))', '    Second', '    Third'].join('\n')
    )
  })

  it('keeps level jumps on the chain instead of requiring every depth', () => {
    expect(markdownToMindmapSource('# Root\n### Deep\n## Wide')).toBe(
      ['mindmap', '  root((Root))', '    Deep', '    Wide'].join('\n')
    )
  })

  it('throws when the draft carries no heading', () => {
    expect(() => markdownToMindmapSource('Just prose.\n\n- a list\n- another item')).toThrow(
      MERMAID_MINDMAP_NO_HEADINGS
    )
    expect(() => markdownToMindmapSource('')).toThrow(MERMAID_MINDMAP_NO_HEADINGS)
  })

  it('flattens the characters that would change a node into another shape', () => {
    expect(markdownToMindmapSource('# Root\n## Step (1) [a]{b}')).toBe(
      ['mindmap', '  root((Root))', '    Step 1 a b'].join('\n')
    )
  })

  it('skips headings that empty out, promoting the next one to root', () => {
    expect(markdownToMindmapSource('#\n## \n# Real')).toBe(['mindmap', '  root((Real))'].join('\n'))
  })

  it('ignores prose and code blocks before the first heading', () => {
    const markdown = ['Intro paragraph.', '', '```js', 'const notAHeading = 1', '```', '', '# Actual', '## Child'].join(
      '\n'
    )
    expect(markdownToMindmapSource(markdown)).toBe(['mindmap', '  root((Actual))', '    Child'].join('\n'))
  })

  it('accepts Windows line endings', () => {
    expect(markdownToMindmapSource('# A\r\n## B')).toBe(['mindmap', '  root((A))', '    B'].join('\n'))
  })

  it('does not treat a hash without a following space as a heading', () => {
    expect(() => markdownToMindmapSource('#hashtag\n##section')).toThrow(MERMAID_MINDMAP_NO_HEADINGS)
  })
})
