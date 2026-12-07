import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AndroidKeymapBinding, AndroidKeymapProfile } from '@shared/android/gaming'

export interface AndroidGamingOverlayProps {
  profile: AndroidKeymapProfile
  editing: boolean
  activeKeys: Set<string>
  onAddTapBinding: (xRatio: number, yRatio: number, key: string) => void
  onRemoveBinding: (id: string) => void
}

export function AndroidGamingOverlay({
  profile,
  editing,
  activeKeys,
  onAddTapBinding,
  onRemoveBinding
}: AndroidGamingOverlayProps) {
  const { t } = useTranslation()
  const [pendingPoint, setPendingPoint] = useState<{ xRatio: number; yRatio: number } | null>(null)

  const handleOverlayClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!editing) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const xRatio = Math.max(0.05, Math.min(0.95, (event.clientX - rect.left) / rect.width))
    const yRatio = Math.max(0.05, Math.min(0.95, (event.clientY - rect.top) / rect.height))
    setPendingPoint({ xRatio, yRatio })
  }

  return (
    <div
      data-ui="android-emulator.gaming-overlay"
      tabIndex={editing ? 0 : -1}
      onClick={handleOverlayClick}
      onKeyDown={(event) => {
        if (!editing || !pendingPoint) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') {
          setPendingPoint(null)
          return
        }
        if (event.key.length === 1) {
          onAddTapBinding(pendingPoint.xRatio, pendingPoint.yRatio, event.key.toLowerCase())
          setPendingPoint(null)
        }
      }}
      className={`absolute inset-0 ${editing ? 'cursor-crosshair bg-background/15' : 'pointer-events-none'}`}>
      {profile.bindings.map((binding: AndroidKeymapBinding) => {
        if (binding.type === 'dpad') {
          const dpadKeys = [binding.upKey, binding.downKey, binding.leftKey, binding.rightKey]
          const isDpadActive = dpadKeys.some((k) => activeKeys.has(k.toLowerCase()))
          return (
            <div
              key={binding.id}
              style={{ left: `${binding.centerXRatio * 100}%`, top: `${binding.centerYRatio * 100}%` }}
              className={`absolute flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border text-[10px] font-semibold shadow-sm transition-colors ${
                isDpadActive
                  ? 'border-primary bg-primary/40 text-primary-foreground'
                  : 'border-border bg-card/75 text-foreground'
              } ${editing ? 'pointer-events-auto cursor-pointer' : ''}`}
              onClick={(e) => {
                if (!editing) return
                e.stopPropagation()
                onRemoveBinding(binding.id)
              }}>
              <div className="grid grid-cols-3 gap-0.5 text-center leading-none">
                <span />
                <span>{binding.upKey.toUpperCase()}</span>
                <span />
                <span>{binding.leftKey.toUpperCase()}</span>
                <span className="text-muted-foreground">+</span>
                <span>{binding.rightKey.toUpperCase()}</span>
                <span />
                <span>{binding.downKey.toUpperCase()}</span>
                <span />
              </div>
            </div>
          )
        }

        const active = activeKeys.has(binding.key.toLowerCase())
        return (
          <div
            key={binding.id}
            style={{ left: `${binding.xRatio * 100}%`, top: `${binding.yRatio * 100}%` }}
            title={editing ? t('androidEmulator.gaming.clickToRemove') : binding.label}
            onClick={(e) => {
              if (!editing) return
              e.stopPropagation()
              onRemoveBinding(binding.id)
            }}
            className={`absolute flex min-w-7 h-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border px-1.5 font-mono text-[11px] font-semibold shadow-sm transition-colors ${
              active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card/80 text-foreground'
            } ${editing ? 'pointer-events-auto cursor-pointer hover:border-destructive hover:text-destructive' : ''}`}>
            {binding.label}
          </div>
        )
      })}

      {editing && pendingPoint && (
        <div
          style={{ left: `${pendingPoint.xRatio * 100}%`, top: `${pendingPoint.yRatio * 100}%` }}
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md border border-primary bg-card px-2 py-1 text-[11px] font-medium text-primary shadow-md">
          {t('androidEmulator.gaming.pressKeyPrompt')}
        </div>
      )}
    </div>
  )
}
