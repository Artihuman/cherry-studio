/**
 * Error message used when a Markdown draft has no headings to become a mindmap.
 * Callers compare against this constant to show a translated message.
 */
export const MERMAID_MINDMAP_NO_HEADINGS = 'no-headings'

interface MindmapNode {
  text: string
  children: MindmapNode[]
}

interface Heading {
  level: number
  node: MindmapNode
}

const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/

/** These characters would turn the node into a different mindmap shape, so they are flattened to spaces. */
const SHAPE_CHARACTERS = /[(){}[\]]/g

/** Collapses the characters and whitespace that would change the mindmap syntax, not just its looks. */
function toNodeText(raw: string): string {
  return raw.replace(SHAPE_CHARACTERS, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Turns Markdown headings into Mermaid mindmap source, so the import can reuse the same layout pipeline
 * as pasted mindmaps instead of growing a second layout implementation.
 *
 * Rules:
 * - Only `#`-prefixed heading lines count; prose and code blocks before the first heading are ignored.
 * - The first heading is the root; every later heading joins the most recent shallower heading, so level
 *   jumps simply deepen the chain and repeated levels become siblings. Extra top-level headings are
 *   children of the root.
 * - Labels lose the characters that would switch the node's shape; a heading that empties out is dropped,
 *   because a blank label cannot keep the mindmap's indentation syntax intact.
 */
export function markdownToMindmapSource(markdown: string): string {
  const headings: Heading[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const match = HEADING_PATTERN.exec(line)
    if (!match) continue
    const text = toNodeText(match[2])
    if (!text) continue
    headings.push({ level: match[1].length, node: { text, children: [] } })
  }
  if (headings.length === 0) throw new Error(MERMAID_MINDMAP_NO_HEADINGS)

  // The root stays at the bottom of the chain, so a heading at or above its level still becomes its child.
  const chain: Heading[] = [headings[0]]
  for (const heading of headings.slice(1)) {
    while (chain.length > 1 && chain[chain.length - 1].level >= heading.level) chain.pop()
    chain[chain.length - 1].node.children.push(heading.node)
    chain.push(heading)
  }

  const lines = ['mindmap', `  root((${headings[0].node.text}))`]
  const walk = (node: MindmapNode, depth: number) => {
    for (const child of node.children) {
      lines.push(`${'  '.repeat(depth + 1)}${child.text}`)
      walk(child, depth + 1)
    }
  }
  walk(headings[0].node, 1)
  return lines.join('\n')
}
