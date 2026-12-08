import { Globe, PlugZap, RefreshCw, ShieldAlert, Unplug } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge, Button, Input, ScrollArea } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { AndroidTunnelProbe, AndroidTunnelStatus } from '@shared/ipc/schemas/android'

const TTL_OPTIONS = [5, 15, 30, 60]

/**
 * Tunnel panel (mode C v1): it detects a binary the user installed, drives one one-shot session,
 * and cuts it in one click. Nothing is bundled, and the five safety defaults are rendered from
 * the main process rather than duplicated here — the UI cannot soften them.
 */
export function AndroidTunnelPanel({ busy }: { busy: boolean }) {
  const { t } = useTranslation()
  const [probe, setProbe] = useState<AndroidTunnelProbe | null>(null)
  const [status, setStatus] = useState<AndroidTunnelStatus | null>(null)
  const [port, setPort] = useState('8080')
  const [ttlMinutes, setTtlMinutes] = useState(30)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [nextProbe, nextStatus] = await Promise.all([
        ipcApi.request('android.tunnel_probe'),
        ipcApi.request('android.tunnel_status')
      ])
      setProbe(nextProbe)
      setStatus(nextStatus)
      setNotice(null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void refresh()
    // Poll only while a session could be changing state; the TTL timer lives in the main process.
    const timer = setInterval(() => {
      void ipcApi
        .request('android.tunnel_status')
        .then((next) => setStatus(next))
        .catch(() => undefined)
    }, 5000)
    return () => clearInterval(timer)
  }, [refresh])

  const start = async () => {
    try {
      const next = await ipcApi.request('android.tunnel_start', {
        kind: 'cloudflared',
        upstreamPort: Number(port),
        ttlMs: ttlMinutes * 60_000
      })
      setStatus(next)
      setNotice(null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const cut = async () => {
    try {
      setStatus(await ipcApi.request('android.tunnel_stop'))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const running = status?.state === 'running' || status?.state === 'starting'
  const cloudflaredMissing = probe !== null && probe.cloudflared === null

  return (
    <div data-ui="android-emulator.tunnel-panel" className="flex min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-border-subtle border-b px-3 py-1.5">
        <Globe className="size-3.5 text-muted-foreground" />
        <span className="font-medium text-foreground text-xs">{t('androidEmulator.tunnel.title')}</span>
        <Badge variant={running ? 'secondary' : 'outline'} className="px-1.5 py-0 text-[10px]">
          {status?.state ?? 'idle'}
        </Badge>
        {probe?.cloudflared?.version && (
          <span className="text-[10px] text-muted-foreground">cloudflared {probe.cloudflared.version}</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('androidEmulator.tunnel.detect')}
          onClick={() => void refresh()}>
          <RefreshCw className="size-3.5 text-muted-foreground" />
        </Button>
        <div className="ml-auto flex items-center gap-1.5">
          <Input
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))}
            className="h-6 w-16 text-xs"
            aria-label={t('androidEmulator.tunnel.upstreamPort')}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-6 px-2 text-xs"
            disabled={busy || running || cloudflaredMissing}
            onClick={() => void start()}>
            <PlugZap className="size-3" />
            {t('androidEmulator.tunnel.start')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            disabled={!running}
            onClick={() => void cut()}>
            <Unplug className="size-3 text-destructive" />
            {t('androidEmulator.tunnel.cut')}
          </Button>
        </div>
      </div>
      {(notice || cloudflaredMissing) && (
        <div className="border-border-subtle border-b bg-background/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          {notice ?? (cloudflaredMissing ? t('androidEmulator.tunnel.guidance') : '')}
        </div>
      )}
      <ScrollArea className="max-h-40">
        <div className="space-y-1 px-3 py-2 text-[11px]">
          {status?.publicUrl && (
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t('androidEmulator.tunnel.publicUrl')}</span>
              <span className="truncate font-mono text-foreground">{status.publicUrl}</span>
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <ShieldAlert className="size-3 text-muted-foreground" />
            <span className="text-muted-foreground">
              {t('androidEmulator.tunnel.upstream', { host: probe?.safety.upstreamHost ?? '127.0.0.1' })}
              {' · '}
              {t('androidEmulator.tunnel.ttl', { minutes: ttlMinutes })}
              {' · '}
              {t('androidEmulator.tunnel.adbBlocked', {
                ports: (probe?.safety.blockedPorts ?? [5555, 5037]).join('/')
              })}
              {' · '}
              {t('androidEmulator.tunnel.notBundled')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {TTL_OPTIONS.map((minutes) => (
              <Button
                key={minutes}
                type="button"
                variant={ttlMinutes === minutes ? 'secondary' : 'ghost'}
                size="sm"
                className="h-5 px-2 text-[11px]"
                disabled={running}
                onClick={() => setTtlMinutes(minutes)}>
                {minutes}m
              </Button>
            ))}
          </div>
        </div>
      </ScrollArea>
    </div>
  )
}
