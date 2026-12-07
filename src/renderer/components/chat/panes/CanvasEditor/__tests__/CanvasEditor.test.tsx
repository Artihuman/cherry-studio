import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as MermaidUi from '@cherrystudio/ui/mermaid'

const mermaidUiMocks = vi.hoisted(() => ({ resolveMermaidTheme: vi.fn() }))

vi.mock('@cherrystudio/ui/mermaid', async (importOriginal) => ({
  ...(await importOriginal<typeof MermaidUi>()),
  resolveMermaidTheme: mermaidUiMocks.resolveMermaidTheme
}))

vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: vi.fn() }
}))

vi.mock('@renderer/services/MermaidRenderService', () => ({
  mermaidRenderService: { layout: vi.fn(), render: vi.fn() }
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        'agent.preview_pane.canvas.add_rectangle': 'Add rectangle',
        'agent.preview_pane.canvas.add_text': 'Add text',
        'agent.preview_pane.canvas.add_flowchart_node': 'Add flowchart node',
        'agent.preview_pane.canvas.add_image': 'Add image',
        'agent.preview_pane.canvas.add_image_failed': 'Unable to add the image.',
        'agent.preview_pane.canvas.add_audio': 'Add audio',
        'agent.preview_pane.canvas.add_frame': 'Add frame',
        'agent.preview_pane.canvas.add_media_failed': 'Unable to add the media.',
        'agent.preview_pane.canvas.add_video': 'Add video',
        'agent.preview_pane.canvas.add_svg': 'Add SVG',
        'agent.preview_pane.canvas.add_svg_failed': 'Unable to add the SVG.',
        'agent.preview_pane.canvas.all_frames': 'All frames',
        'agent.preview_pane.canvas.add_mindmap_node': 'Add mind map node',
        'agent.preview_pane.canvas.audio': 'Audio',
        'agent.preview_pane.canvas.audio_files': 'Audio files',
        'agent.preview_pane.canvas.board': 'Canvas',
        'agent.preview_pane.canvas.bring_to_front': 'Bring to front',
        'agent.preview_pane.canvas.duplicate': 'Duplicate',
        'agent.preview_pane.canvas.duplicate_failed': 'Unable to duplicate the item.',
        'agent.preview_pane.canvas.empty_hint': 'Add a shape, some text, or import a diagram to get started.',
        'agent.preview_pane.canvas.empty_title': 'This canvas is empty',
        'agent.preview_pane.canvas.fit_view': 'Fit to canvas',
        'agent.preview_pane.canvas.item_menu': 'Item actions',
        'agent.preview_pane.canvas.pan': 'Pan canvas',
        'agent.preview_pane.canvas.position_x': 'X',
        'agent.preview_pane.canvas.position_y': 'Y',
        'agent.preview_pane.canvas.redo': 'Redo',
        'agent.preview_pane.canvas.send_to_back': 'Send to back',
        'agent.preview_pane.canvas.tidy': 'Tidy layout',
        'agent.preview_pane.canvas.undo': 'Undo',
        'agent.preview_pane.canvas.zoom_in': 'Zoom in',
        'agent.preview_pane.canvas.zoom_out': 'Zoom out',
        'agent.preview_pane.canvas.zoom_reset': 'Reset zoom',
        'common.cancel': 'Cancel',
        'common.close': 'Close',
        'common.next': 'Next',
        'common.no_results': 'No results',
        'common.previous': 'Previous',
        'common.search': 'Search',
        'agent.preview_pane.canvas.connect_nodes': 'Connect nodes',
        'agent.preview_pane.canvas.connector': 'Connector',
        'agent.preview_pane.canvas.delete': 'Delete selected',
        'agent.preview_pane.canvas.flowchart_node': 'Flowchart node',
        'agent.preview_pane.canvas.frame': 'Frame',
        'agent.preview_pane.canvas.frame_title': 'Frame {{index}}',
        'agent.preview_pane.canvas.height': 'Height',
        'agent.preview_pane.canvas.image': 'Image',
        'agent.preview_pane.canvas.image_unavailable': 'Image unavailable',
        'agent.preview_pane.canvas.images': 'Images',
        'agent.preview_pane.canvas.import_mermaid': 'Import Mermaid',
        'agent.preview_pane.canvas.import_mermaid_description': 'Paste Mermaid source for a flowchart or mindmap.',
        'agent.preview_pane.canvas.import_mermaid_empty': 'That diagram has no nodes to insert.',
        'agent.preview_pane.canvas.import_mermaid_failed': 'Unable to build the canvas items for that diagram.',
        'agent.preview_pane.canvas.import_mermaid_insert': 'Insert',
        'agent.preview_pane.canvas.import_mermaid_kind_markdown': 'Markdown',
        'agent.preview_pane.canvas.import_mermaid_kind_mermaid': 'Mermaid',
        'agent.preview_pane.canvas.import_mermaid_no_headings': 'Add at least one Markdown heading to build a mindmap.',
        'agent.preview_pane.canvas.import_mermaid_placeholder': 'flowchart TD',
        'agent.preview_pane.canvas.import_mermaid_placeholder_markdown': '# Root',
        'agent.preview_pane.canvas.import_mermaid_preview': 'Preview',
        'agent.preview_pane.canvas.import_mermaid_preview_empty': 'The diagram previews here as you type.',
        'agent.preview_pane.canvas.import_mermaid_too_many': 'The canvas cannot hold that many items.',
        'agent.preview_pane.canvas.import_mermaid_unsupported': 'Only flowchart and mindmap diagrams can be imported.',
        'agent.preview_pane.canvas.mindmap_node': 'Mind map node',
        'agent.preview_pane.canvas.next_frame': 'Next frame',
        'agent.preview_pane.canvas.previous_frame': 'Previous frame',
        'agent.preview_pane.canvas.media_title': 'Media title',
        'agent.preview_pane.canvas.rectangle': 'Rectangle',
        'agent.preview_pane.canvas.text': 'Text',
        'agent.preview_pane.canvas.text_item': 'Text item',
        'agent.preview_pane.canvas.title': 'Title',
        'agent.preview_pane.canvas.svg': 'SVG',
        'agent.preview_pane.canvas.svg_files': 'SVG files',
        'agent.preview_pane.canvas.svg_unavailable': 'SVG unavailable',
        'agent.preview_pane.canvas.video': 'Video',
        'agent.preview_pane.canvas.video_files': 'Video files',
        'agent.preview_pane.canvas.width': 'Width'
      }
      const result = translations[key] ?? key
      return Object.entries(values ?? {}).reduce(
        (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
        result
      )
    }
  })
}))

import { ipcApi } from '@renderer/ipc'
import { mermaidRenderService } from '@renderer/services/MermaidRenderService'
import { AbsoluteFilePathSchema } from '@shared/types/file'

import {
  type CanvasDocument,
  createEmptyCanvasDocument,
  parseCanvasDocument,
  serializeCanvasDocument
} from '../canvasDocument'
import CanvasEditor, { sanitizeCanvasSvg } from '../CanvasEditor'

function CanvasHarness({ initialDocument, readOnly }: { initialDocument: CanvasDocument; readOnly?: boolean }) {
  const [document, setDocument] = useState(initialDocument)
  return (
    <>
      <CanvasEditor
        document={document}
        onChange={setDocument}
        workspacePath={AbsoluteFilePathSchema.parse('/workspace')}
        readOnly={readOnly}
      />
      <output data-testid="canvas-output">{serializeCanvasDocument(document)}</output>
    </>
  )
}

function currentDocument(): CanvasDocument {
  const parsed = parseCanvasDocument(screen.getByTestId('canvas-output').textContent ?? '')
  if (!parsed.ok) throw parsed.error
  return parsed.document
}

describe('CanvasEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom has no canvas, so the real theme resolver cannot sample the page background here.
    mermaidUiMocks.resolveMermaidTheme.mockReturnValue({ appearance: 'light' })
    vi.mocked(mermaidRenderService.render).mockResolvedValue(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
    )
  })

  it('adds, edits, and deletes text and rectangle items', async () => {
    const user = userEvent.setup()
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Add rectangle' }))
    expect(currentDocument().items).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Add text' }))
    expect(currentDocument().items).toHaveLength(2)
    await user.clear(screen.getByRole('textbox', { name: 'Text' }))
    await user.type(screen.getByRole('textbox', { name: 'Text' }), 'Draft a launch plan')
    expect(currentDocument().items.at(-1)).toMatchObject({ type: 'text', text: 'Draft a launch plan' })

    await user.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(currentDocument().items).toHaveLength(1)
    expect(currentDocument().items[0]).toMatchObject({ type: 'rectangle' })
  })

  it('moves a selected rectangle by pointer drag', () => {
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} />)
    const board = screen.getByTestId('canvas-editor-board')
    Object.defineProperty(board, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        bottom: 800,
        height: 800,
        left: 0,
        right: 1200,
        top: 0,
        width: 1200,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    })

    const item = screen.getByRole('button', { name: 'Rectangle 1' })
    fireEvent(item, new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }))
    fireEvent(board, new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 145 }))
    fireEvent(board, new MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 145 }))

    expect(currentDocument().items[0]).toMatchObject({ x: 80, y: 75 })
  })

  it('creates and edits connected flowchart and mind map nodes', async () => {
    const user = userEvent.setup()
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Add flowchart node' }))
    await user.clear(screen.getByRole('textbox', { name: 'Text' }))
    await user.type(screen.getByRole('textbox', { name: 'Text' }), 'Start')
    await user.click(screen.getByRole('button', { name: 'Add mind map node' }))

    const nodes = screen.getAllByRole('button', { name: /(Flowchart node|Mind map node)/u })
    expect(currentDocument().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'node', x: 80 }),
        expect.objectContaining({ type: 'node', x: 420 })
      ])
    )
    await user.click(screen.getByRole('button', { name: 'Connect nodes' }))
    await user.click(nodes[0])
    await user.click(nodes[1])

    expect(currentDocument().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'node', variant: 'flowchart', text: 'Start' }),
        expect.objectContaining({ type: 'node', variant: 'mindmap' }),
        expect.objectContaining({
          type: 'connector',
          fromId: nodes[0].dataset.canvasItemId,
          toId: nodes[1].dataset.canvasItemId
        })
      ])
    )

    await user.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(currentDocument().items.filter((item) => item.type === 'connector')).toHaveLength(0)
  })

  it('imports an image into the workspace and adds a movable image item', async () => {
    const user = userEvent.setup()
    vi.mocked(ipcApi.request).mockImplementation(async (route) => {
      if (route === 'file.select')
        return [
          {
            id: 'cover',
            name: 'cover.png',
            origin_name: 'cover.png',
            path: '/pictures/cover.png',
            size: 3,
            ext: '.png',
            type: 'image',
            created_at: '',
            count: 1
          }
        ]
      if (route === 'canvas.import_image') return { relativePath: '.canvas-assets/cover.png', width: 800, height: 400 }
      if (route === 'file.read')
        return { content: new Uint8Array([1, 2, 3]), mime: 'image/png', version: { size: 3, mtime: 1 } }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Add image' }))

    expect(currentDocument().items).toEqual([
      expect.objectContaining({
        type: 'image',
        relativePath: '.canvas-assets/cover.png',
        width: 420,
        height: 210
      })
    ])
  })

  it('imports playable audio and video with editable titles', async () => {
    const user = userEvent.setup()
    const selected = {
      id: 'media',
      name: 'media.bin',
      origin_name: 'media.bin',
      path: '/media/clip.bin',
      size: 3,
      ext: '.bin',
      type: 'other',
      created_at: '',
      count: 1
    }
    vi.mocked(ipcApi.request).mockImplementation(async (route, input) => {
      if (route === 'file.select') return [{ ...selected }]
      const kind = (input as { kind?: string } | undefined)?.kind
      if (route === 'canvas.import_media' && kind === 'audio')
        return { relativePath: '.canvas-assets/voice.mp3', kind: 'audio' }
      if (route === 'canvas.import_media' && kind === 'video')
        return { relativePath: '.canvas-assets/clip.mp4', kind: 'video' }
      if (route === 'file.read')
        return { content: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg', version: { size: 3, mtime: 1 } }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Add audio' }))
    await user.type(screen.getByRole('textbox', { name: 'Media title' }), 'Narration')
    await user.click(screen.getByRole('button', { name: 'Add video' }))

    expect(currentDocument().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'audio', relativePath: '.canvas-assets/voice.mp3', title: 'Narration' }),
        expect.objectContaining({ type: 'video', relativePath: '.canvas-assets/clip.mp4' })
      ])
    )
    expect(screen.getByLabelText('Narration')).toHaveAttribute('src', expect.stringMatching(/^blob:/u))
  })

  it('creates navigable frames and imports sanitized SVG objects inside them', async () => {
    const user = userEvent.setup()
    vi.mocked(ipcApi.request).mockImplementation(async (route) => {
      if (route === 'file.select')
        return [
          {
            id: 'vector',
            name: 'vector.svg',
            origin_name: 'vector.svg',
            path: '/pictures/vector.svg',
            size: 100,
            ext: '.svg',
            type: 'image',
            created_at: '',
            count: 1
          }
        ]
      if (route === 'canvas.import_svg') return { relativePath: '.canvas-assets/vector.svg' }
      if (route === 'file.read')
        return {
          content: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script><rect/></svg>'),
          mime: 'image/svg+xml',
          version: { size: 100, mtime: 1 }
        }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Add frame' }))
    await user.click(screen.getByRole('button', { name: 'Add SVG' }))

    expect(currentDocument().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'frame', title: 'Frame 1' }),
        expect.objectContaining({ type: 'svg', relativePath: '.canvas-assets/vector.svg', frameId: expect.any(String) })
      ])
    )
    expect(screen.getByTestId('canvas-editor-board')).toHaveAttribute('viewBox', '80 80 960 540')
    const [frameNavigation] = screen.getAllByRole('button', { name: 'Frame 1' })
    await user.click(frameNavigation)
    expect(frameNavigation).toBeEnabled()
  })

  it('imports Mermaid flowcharts as editable nodes and connectors', async () => {
    const user = userEvent.setup()
    vi.mocked(mermaidRenderService.layout).mockResolvedValue({
      variant: 'flowchart',
      nodes: [
        { id: 'A', x: 100, y: 50, width: 100, height: 40, label: 'Start', shape: 'squareRect' },
        { id: 'B', x: 100, y: 150, width: 100, height: 40, label: 'Done', shape: 'roundedRect' }
      ],
      edges: [{ id: 'L_A_B_0', from: 'A', to: 'B', label: 'Yes', arrow: true }]
    })
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: 'flowchart TD\n  A[Start] --> B[Done]' }
    })
    await user.click(screen.getByRole('button', { name: 'Insert' }))

    await waitFor(() => expect(currentDocument().items).toHaveLength(3))
    const [start, done] = currentDocument().items.filter((item) => item.type === 'node')
    expect(start).toMatchObject({ variant: 'flowchart', shape: 'rectangle', text: 'Start' })
    expect(done).toMatchObject({ variant: 'flowchart', shape: 'rounded', text: 'Done' })
    expect(currentDocument().items.filter((item) => item.type === 'connector')).toEqual([
      expect.objectContaining({ fromId: start.id, toId: done.id, style: 'arrow', text: 'Yes' })
    ])
    expect(mermaidRenderService.layout).toHaveBeenCalledWith('flowchart TD\n  A[Start] --> B[Done]')
  })

  it('reports the engine message when Mermaid source cannot be laid out', async () => {
    const user = userEvent.setup()
    vi.mocked(mermaidRenderService.layout).mockRejectedValue(new Error('unexpected end of input'))
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: 'flowchart TD\n  A -->' }
    })
    await user.click(screen.getByRole('button', { name: 'Insert' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('unexpected end of input')
    expect(currentDocument().items).toHaveLength(0)
  })

  it('imports Markdown headings as a mindmap through the same pipeline', async () => {
    const user = userEvent.setup()
    vi.mocked(mermaidRenderService.layout).mockResolvedValue({
      variant: 'mindmap',
      nodes: [
        { id: '0', x: 200, y: 100, width: 60, height: 60, label: 'A', shape: 'circle' },
        { id: '1', x: 330, y: 100, width: 80, height: 34, label: 'B', shape: 'roundedRect' }
      ],
      edges: [{ id: 'edge_0_1', from: '0', to: '1', label: null, arrow: false }]
    })
    vi.mocked(mermaidRenderService.render).mockResolvedValue(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>preview</text></svg>'
    )
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    await user.click(screen.getByRole('button', { name: 'Markdown' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: '# A\n## B' }
    })
    await user.click(screen.getByRole('button', { name: 'Insert' }))

    await waitFor(() => expect(currentDocument().items).toHaveLength(3))
    const [root, child] = currentDocument().items.filter((item) => item.type === 'node')
    expect(root).toMatchObject({ variant: 'mindmap', shape: 'rounded', text: 'A' })
    expect(child).toMatchObject({ variant: 'mindmap', text: 'B' })
    expect(currentDocument().items.filter((item) => item.type === 'connector')).toEqual([
      expect.objectContaining({ fromId: root.id, toId: child.id, style: 'line' })
    ])
    // The Markdown headings were synthesized into mindmap source before the worker saw them.
    expect(mermaidRenderService.layout).toHaveBeenCalledWith('mindmap\n  root((A))\n    B')
  })

  it('reports missing headings instead of laying out a Markdown draft without any', async () => {
    const user = userEvent.setup()
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    await user.click(screen.getByRole('button', { name: 'Markdown' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: 'Just prose, no headings.' }
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('Add at least one Markdown heading to build a mindmap.')
    expect(screen.getByRole('button', { name: 'Insert' })).toBeDisabled()
    expect(mermaidRenderService.layout).not.toHaveBeenCalled()
    expect(currentDocument().items).toHaveLength(0)
  })

  it('removes active SVG content and external references before rendering', () => {
    const sanitized = sanitizeCanvasSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><image href="https://example.com/x"/><rect onclick="alert(2)"/></svg>'
    )

    expect(sanitized).not.toContain('<script')
    expect(sanitized).not.toContain('onclick')
    expect(sanitized).not.toContain('https://example.com')
  })

  it('previews the draft diagram with the sanitized SVG', async () => {
    const user = userEvent.setup()
    vi.mocked(mermaidRenderService.render).mockResolvedValue(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onclick="alert(2)"/><text>Draft</text></svg>'
    )
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    const preview = screen.getByRole('group', { name: 'Preview' })
    expect(preview).toHaveTextContent('The diagram previews here as you type.')

    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: 'flowchart TD\n  A-->B' }
    })

    await waitFor(() => expect(preview.querySelector('svg')).not.toBeNull())
    expect(mermaidRenderService.render).toHaveBeenCalledWith(
      'flowchart TD\n  A-->B',
      expect.objectContaining({ diagramId: 'canvas-mermaid-import' })
    )
    // The injected markup is the sanitized SVG, not the renderer output verbatim.
    expect(preview.innerHTML).not.toContain('alert(1)')
    expect(preview.innerHTML).not.toContain('onclick')
    expect(preview.innerHTML).toBe(
      `<div>${sanitizeCanvasSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onclick="alert(2)"/><text>Draft</text></svg>')}</div>`
    )
    expect(currentDocument().items).toHaveLength(0)
  })

  it('shows the renderer error in the preview and leaves the document untouched', async () => {
    const user = userEvent.setup()
    vi.mocked(mermaidRenderService.render).mockRejectedValue(new Error('Parse error on line 2'))
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Import Mermaid' }), {
      target: { value: 'flowchart TD\n  A-->' }
    })

    const preview = screen.getByRole('group', { name: 'Preview' })
    await waitFor(() => expect(preview).toHaveTextContent('Parse error on line 2'))
    expect(preview.querySelector('svg')).toBeNull()
    expect(currentDocument().items).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Insert' })).toBeEnabled()
  })

  it('keeps the newest preview when an older render finishes last', async () => {
    const user = userEvent.setup()
    const pending: ((svg: string) => void)[] = []
    vi.mocked(mermaidRenderService.render).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          pending.push(resolve)
        })
    )
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)

    await user.click(screen.getByRole('button', { name: 'Import Mermaid' }))
    const textarea = screen.getByRole('textbox', { name: 'Import Mermaid' })
    fireEvent.change(textarea, { target: { value: 'flowchart TD\n  A-->B' } })
    await waitFor(() => expect(pending).toHaveLength(1))

    fireEvent.change(textarea, { target: { value: 'flowchart TD\n  A-->C' } })
    await waitFor(() => expect(pending).toHaveLength(2))

    const preview = screen.getByRole('group', { name: 'Preview' })
    await act(async () => pending[1]('<svg xmlns="http://www.w3.org/2000/svg"><text>newest</text></svg>'))
    expect(preview).toHaveTextContent('newest')

    await act(async () => pending[0]('<svg xmlns="http://www.w3.org/2000/svg"><text>stale</text></svg>'))
    expect(preview.querySelector('svg')).toHaveTextContent('newest')
    expect(preview).not.toHaveTextContent('stale')
  })

  it('zooms the board and returns to 100% on reset', async () => {
    const user = userEvent.setup()
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)
    const board = screen.getByTestId('canvas-editor-board')
    expect(board).toHaveAttribute('viewBox', '0 0 1200 800')

    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    const zoomed = board.getAttribute('viewBox')!.split(' ').map(Number)
    expect(zoomed[2]).toBeLessThan(1200)
    // The zoom stays centred on the board, so the origin moves inwards by half the change.
    expect(zoomed[0]).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(board).toHaveAttribute('viewBox', '0 0 1200 800')
  })

  it('follows content added by an external edit without changing the zoom', () => {
    const { rerender } = render(<CanvasEditor document={createEmptyCanvasDocument()} onChange={() => {}} />)
    const board = screen.getByTestId('canvas-editor-board')
    expect(board).toHaveAttribute('viewBox', '0 0 1200 800')

    const updated = {
      ...createEmptyCanvasDocument(),
      revision: 2,
      width: 2400,
      height: 1400,
      items: [
        {
          id: 'agent-node',
          type: 'node' as const,
          variant: 'flowchart' as const,
          shape: 'rectangle' as const,
          x: 2000,
          y: 1000,
          width: 200,
          height: 100,
          text: 'From agent'
        }
      ]
    }
    rerender(<CanvasEditor document={updated} onChange={() => {}} />)

    expect(board).toHaveAttribute('viewBox', '1500 650 1200 800')
  })

  it('keeps read-only boards inspectable and navigable without allowing edits', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} readOnly />)
    const board = screen.getByTestId('canvas-editor-board')
    const surface = screen.getByTestId('canvas-board-surface')
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
        right: 1200,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    })

    // A viewer can still select an item and see its disabled properties.
    await user.click(screen.getByRole('button', { name: 'Rectangle 1' }))
    expect(screen.getByLabelText('X')).toBeDisabled()

    // Navigation is not an edit: wheel zoom must stay available.
    fireEvent.wheel(surface, { deltaY: -100, ctrlKey: true, clientX: 600, clientY: 400 })
    const zoomed = board.getAttribute('viewBox')!.split(' ').map(Number)
    expect(zoomed[2]).toBeLessThan(1200)

    expect(currentDocument()).toEqual(initial)
  })

  it('finds board text and steps through matches', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [
        { id: 'a', type: 'text' as const, x: 20, y: 30, width: 200, height: 60, text: 'hello world' },
        {
          id: 'b',
          type: 'node' as const,
          variant: 'flowchart' as const,
          shape: 'rectangle' as const,
          x: 400,
          y: 30,
          width: 200,
          height: 60,
          text: 'Hello again'
        }
      ]
    }
    render(<CanvasHarness initialDocument={initial} />)

    await user.click(screen.getByRole('button', { name: 'Search' }))
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'hello')

    expect(screen.getByText('1/2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Text item 1' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('2/2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Flowchart node 2' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('undoes and redoes an edit, and does not record a click that only selects', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} />)

    // Selecting is not an edit, so there is nothing to undo yet.
    await user.click(screen.getByRole('button', { name: 'Rectangle 1' }))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Add text' }))
    expect(currentDocument().items).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(currentDocument().items).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Redo' }))
    expect(currentDocument().items).toHaveLength(2)
  })

  it('nudges the selection with the arrow keys and duplicates it with the command shortcut', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} />)
    const surface = screen.getByTestId('canvas-board-surface')

    await user.click(screen.getByRole('button', { name: 'Rectangle 1' }))
    fireEvent.keyDown(surface, { key: 'ArrowRight' })
    expect(currentDocument().items[0]).toMatchObject({ x: 21, y: 30 })
    fireEvent.keyDown(surface, { key: 'ArrowDown', shiftKey: true })
    expect(currentDocument().items[0]).toMatchObject({ x: 21, y: 40 })

    fireEvent.keyDown(surface, { key: 'd', ctrlKey: true })
    expect(currentDocument().items).toHaveLength(2)
    expect(currentDocument().items[1]).toMatchObject({ type: 'rectangle', x: 45, y: 64 })
  })

  it('keeps board shortcuts working after a click hands focus back to the editor', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} />)

    // Clicking a shape must leave the keyboard shortcuts reachable, not strand focus on the body.
    await user.click(screen.getByRole('button', { name: 'Rectangle 1' }))
    await user.keyboard('{Delete}')

    expect(currentDocument().items).toHaveLength(0)
  })

  it('resizes the selection from its corner handle', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 30, width: 200, height: 100 }]
    }
    render(<CanvasHarness initialDocument={initial} />)
    const board = screen.getByTestId('canvas-editor-board')
    Object.defineProperty(board, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        bottom: 800,
        height: 800,
        left: 0,
        right: 1200,
        top: 0,
        width: 1200,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    })

    await user.click(screen.getByRole('button', { name: 'Rectangle 1' }))
    const handle = screen.getByTestId('canvas-resize-handle')
    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 220, clientY: 130 }))
    fireEvent(board, new MouseEvent('pointermove', { bubbles: true, clientX: 280, clientY: 160 }))
    fireEvent(board, new MouseEvent('pointerup', { bubbles: true, clientX: 280, clientY: 160 }))

    expect(currentDocument().items[0]).toMatchObject({ width: 260, height: 130 })
  })

  it('shows alignment guides while a dragged item lines up with another', async () => {
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [
        { id: 'anchor', type: 'rectangle' as const, x: 100, y: 100, width: 200, height: 100 },
        { id: 'moving', type: 'rectangle' as const, x: 100, y: 400, width: 200, height: 100 }
      ]
    }
    render(<CanvasHarness initialDocument={initial} />)
    const board = screen.getByTestId('canvas-editor-board')
    Object.defineProperty(board, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        bottom: 800,
        height: 800,
        left: 0,
        right: 1200,
        top: 0,
        width: 1200,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    })

    const moving = screen.getByRole('button', { name: 'Rectangle 2' })
    fireEvent(moving, new MouseEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 450 }))
    // 3px off the anchor's left edge: close enough to snap, far enough to prove it did.
    fireEvent(board, new MouseEvent('pointermove', { bubbles: true, clientX: 153, clientY: 450 }))

    expect(document.querySelectorAll('[data-canvas-guide]')).toHaveLength(1)
    expect(currentDocument().items.find((item) => item.id === 'moving')).toMatchObject({ x: 100 })

    fireEvent(board, new MouseEvent('pointerup', { bubbles: true, clientX: 153, clientY: 450 }))
    expect(document.querySelectorAll('[data-canvas-guide]')).toHaveLength(0)
  })

  it('tidies hand-placed diagram nodes into a layered layout', async () => {
    const user = userEvent.setup()
    const initial = {
      ...createEmptyCanvasDocument(),
      items: [
        {
          id: 'a',
          type: 'node' as const,
          variant: 'flowchart' as const,
          shape: 'rectangle' as const,
          x: 400,
          y: 400,
          width: 160,
          height: 60,
          text: 'A'
        },
        {
          id: 'b',
          type: 'node' as const,
          variant: 'flowchart' as const,
          shape: 'rectangle' as const,
          x: 60,
          y: 40,
          width: 160,
          height: 60,
          text: 'B'
        },
        { id: 'edge', type: 'connector' as const, fromId: 'a', toId: 'b', style: 'arrow' as const }
      ]
    }
    render(<CanvasHarness initialDocument={initial} />)

    await user.click(screen.getByRole('button', { name: 'Tidy layout' }))

    const [a, b] = currentDocument().items.filter((item) => item.type === 'node')
    expect(a.id).toBe('a')
    expect(b.y).toBeGreaterThan(a.y)
    expect(currentDocument().items.filter((item) => item.type === 'connector')).toHaveLength(1)
  })

  it('tells the user how to start on an empty board', () => {
    render(<CanvasHarness initialDocument={createEmptyCanvasDocument()} />)
    expect(screen.getByText('This canvas is empty')).toBeInTheDocument()
  })
})
