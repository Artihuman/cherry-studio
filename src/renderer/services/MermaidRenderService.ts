import type { MermaidLayout, MermaidTheme } from '@cherrystudio/ui/mermaid'
import { loggerService } from '@logger'
import type { MermaidWorkerRequest, MermaidWorkerResponse } from '@renderer/types/mermaid'
import { isMermaidLayoutResponse } from '@renderer/types/mermaid'

const logger = loggerService.withContext('MermaidRenderService')

/** A render or layout that runs longer is stopped by terminating its worker; Merman cannot be interrupted otherwise. */
export const MERMAID_RENDER_DEADLINE_MS = 10_000

interface Waiter<T> {
  resolve: (value: T) => void
  reject: (error: Error) => void
}

interface RenderJob {
  kind: 'render'
  source: string
  theme: MermaidTheme
  diagramId: string
  waiters: Waiter<string>[]
}

interface LayoutJob {
  kind: 'layout'
  source: string
  waiters: Waiter<MermaidLayout>[]
}

type Job = RenderJob | LayoutJob

/**
 * Runs Mermaid renders and layouts in a dedicated Web Worker so neither blocks the window.
 * One job runs at a time; for a render, a newer request for a diagram still waiting in the queue replaces it
 * and every caller of that diagram receives the newer SVG. Layouts are one-shot and never coalesce.
 */
class MermaidRenderService {
  private worker: Worker | null = null
  private queue: Job[] = []
  private running: { id: number; job: Job; timer: ReturnType<typeof setTimeout> } | null = null
  private nextId = 0

  render(source: string, { theme, diagramId }: { theme: MermaidTheme; diagramId: string }): Promise<string> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter<string> = { resolve, reject }
      const queued = this.queue.find((job) => job.kind === 'render' && job.diagramId === diagramId)
      if (queued?.kind === 'render') {
        queued.source = source
        queued.theme = theme
        queued.waiters.push(waiter)
        return
      }
      this.queue.push({ kind: 'render', source, theme, diagramId, waiters: [waiter] })
      this.next()
    })
  }

  /** Parses and lays out Mermaid source off the main thread; rejects with Merman's message on invalid source. */
  layout(source: string): Promise<MermaidLayout> {
    return new Promise((resolve, reject) => {
      this.queue.push({ kind: 'layout', source, waiters: [{ resolve, reject }] })
      this.next()
    })
  }

  private next() {
    if (this.running) return
    const job = this.queue.shift()
    if (!job) return
    const worker = (this.worker ??= this.spawn())
    const id = ++this.nextId
    const timer = setTimeout(() => {
      logger.warn(`Stopping a Mermaid ${job.kind} that exceeded ${MERMAID_RENDER_DEADLINE_MS} ms`)
      this.restart(new Error(`Diagram took longer than ${MERMAID_RENDER_DEADLINE_MS / 1000} s to ${job.kind}`))
    }, MERMAID_RENDER_DEADLINE_MS)
    this.running = { id, job, timer }
    const request: MermaidWorkerRequest =
      job.kind === 'render'
        ? { id, source: job.source, theme: job.theme, diagramId: job.diagramId }
        : { id, kind: 'layout', source: job.source }
    worker.postMessage(request)
  }

  private spawn(): Worker {
    const worker = new Worker(new URL('../workers/mermaid.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<MermaidWorkerResponse>) => {
      if (this.worker !== worker || this.running?.id !== data.id) return
      const { job, timer } = this.running
      clearTimeout(timer)
      this.running = null
      this.settle(job, data)
      this.next()
    }
    worker.onerror = (event) => {
      if (this.worker !== worker) return
      logger.error('Mermaid worker failed', new Error(event.message))
      this.restart(new Error('Diagram renderer stopped unexpectedly'))
    }
    return worker
  }

  /** Hands a worker response to the waiters of the job that produced it. */
  private settle(job: Job, data: MermaidWorkerResponse) {
    if (job.kind === 'layout') {
      if (isMermaidLayoutResponse(data) && data.kind === 'layout') {
        for (const waiter of job.waiters) waiter.resolve(data.layout)
        return
      }
      const message = isMermaidLayoutResponse(data) ? data.error : 'Diagram layout returned an unexpected result'
      for (const waiter of job.waiters) waiter.reject(new Error(message))
      return
    }
    if ('svg' in data) {
      for (const waiter of job.waiters) waiter.resolve(data.svg)
      return
    }
    const message = 'error' in data ? data.error : 'Diagram render returned an unexpected result'
    for (const waiter of job.waiters) waiter.reject(new Error(message))
  }

  /** Fails the job in progress, replaces its worker, and carries on with the queue. */
  private restart(error: Error) {
    this.worker?.terminate()
    this.worker = null
    if (this.running) {
      clearTimeout(this.running.timer)
      const { waiters } = this.running.job
      for (const waiter of waiters) waiter.reject(error)
      this.running = null
    }
    this.next()
  }
}

export const mermaidRenderService = new MermaidRenderService()
