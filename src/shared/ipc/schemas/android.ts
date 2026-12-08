import * as z from 'zod'

import { defineRoute } from '../define'

export const androidKeyCodeSchema = z.enum([
  'HOME',
  'BACK',
  'ENTER',
  'DEL',
  'APP_SWITCH',
  'VOLUME_UP',
  'VOLUME_DOWN',
  'POWER',
  'MENU',
  // Not a pane button: the main process uses it to paste the clipboard into a focused editor,
  // which is how non-ASCII text reaches the device without an IME round trip.
  'PASTE'
])
export type AndroidKeyCode = z.infer<typeof androidKeyCodeSchema>

export const androidScreenSizeSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive()
})
export type AndroidScreenSize = z.infer<typeof androidScreenSizeSchema>

export const androidDeviceInfoSchema = z.object({
  id: z.string().min(1),
  state: z.enum(['device', 'offline', 'unauthorized', 'unknown']),
  model: z.string().optional(),
  product: z.string().optional(),
  transportId: z.string().optional(),
  isEmulator: z.boolean(),
  isRemote: z.boolean(),
  screenSize: androidScreenSizeSchema.optional()
})
export type AndroidDeviceInfo = z.infer<typeof androidDeviceInfoSchema>

export const androidAvdInfoSchema = z.object({
  name: z.string().min(1),
  runningDeviceId: z.string().optional()
})
export type AndroidAvdInfo = z.infer<typeof androidAvdInfoSchema>

export const androidRemoteEndpointSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535)
})
export type AndroidRemoteEndpointInput = z.infer<typeof androidRemoteEndpointSchema>

export const androidAvdGpuModeSchema = z.enum(['auto', 'host', 'swiftshader_indirect', 'off'])
export type AndroidAvdGpuMode = z.infer<typeof androidAvdGpuModeSchema>

export const androidNetworkProfileSchema = z.enum(['full', 'lte', 'hsdpa', 'umts', 'edge', 'gprs', 'gsm'])
export type AndroidNetworkProfile = z.infer<typeof androidNetworkProfileSchema>

export const androidAvdCameraModeSchema = z.enum(['emulated', 'webcam0', 'none'])
export type AndroidAvdCameraMode = z.infer<typeof androidAvdCameraModeSchema>

export const androidAvdLaunchOptionsSchema = z.strictObject({
  headless: z.boolean().optional(),
  port: z.number().int().min(5554).max(5584).optional(),
  gpu: androidAvdGpuModeSchema.optional(),
  cores: z.number().int().min(1).max(16).optional(),
  memoryMb: z.number().int().min(512).max(16384).optional(),
  netSpeed: androidNetworkProfileSchema.optional(),
  netDelay: z.enum(['none', 'lte', 'hsdpa', 'umts', 'edge', 'gprs', 'gsm']).optional(),
  readOnly: z.boolean().optional(),
  noSnapshot: z.boolean().optional(),
  enableAudio: z.boolean().optional(),
  cameraMode: androidAvdCameraModeSchema.optional()
})
export type AndroidAvdLaunchOptions = z.infer<typeof androidAvdLaunchOptionsSchema>

export const androidMediaStatusSchema = z.object({
  recording: z.boolean(),
  liveStreaming: z.boolean(),
  rtmpUrl: z.string().optional()
})
export type AndroidMediaStatus = z.infer<typeof androidMediaStatusSchema>

export const androidDeviceFileSchema = z.object({
  name: z.string(),
  path: z.string(),
  isDirectory: z.boolean(),
  size: z.number().optional()
})
export type AndroidDeviceFile = z.infer<typeof androidDeviceFileSchema>

export const androidSensorTypeSchema = z.enum(['acceleration', 'gyroscope', 'magnetic-field', 'orientation', 'light'])
export type AndroidSensorType = z.infer<typeof androidSensorTypeSchema>

export const androidEnvironmentStatusSchema = z.object({
  adbPath: z.string().nullable(),
  adbSource: z.enum(['setting', 'env', 'managed', 'missing']),
  emulatorPath: z.string().nullable(),
  adbVersion: z.string().nullable(),
  managedPlatformToolsInstalled: z.boolean(),
  managedPlatformToolsDir: z.string(),
  sdkRoot: z.string().nullable(),
  sdkManagerPath: z.string().nullable(),
  avdManagerPath: z.string().nullable(),
  javaAvailable: z.boolean(),
  managedSdkDir: z.string(),
  recommendedSystemImage: z.string()
})
export type AndroidEnvironmentStatus = z.infer<typeof androidEnvironmentStatusSchema>

export const androidSdkPackageSchema = z.object({
  id: z.string().min(1),
  version: z.string(),
  description: z.string()
})
export type AndroidSdkPackage = z.infer<typeof androidSdkPackageSchema>

export const androidPackageInfoSchema = z.object({
  packageName: z.string().min(1),
  isSystem: z.boolean()
})
export type AndroidPackageInfo = z.infer<typeof androidPackageInfoSchema>

export const androidFrameSchema = z.object({
  deviceId: z.string().min(1),
  /** Stream session that produced the frame; absent for one-shot screenshots. */
  epoch: z.number().int().nonnegative().optional(),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  dataBase64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  capturedAt: z.number().int().nonnegative()
})
export type AndroidFrame = z.infer<typeof androidFrameSchema>

/**
 * One H.264 chunk of the live screen stream.
 *
 * `config` packets carry the SPS/PPS the decoder needs before the first keyframe;
 * `data` packets are the encoded frames themselves. Both keep the raw Annex-B bytes so
 * the renderer can hand them to WebCodecs without re-encoding.
 *
 * `epoch` identifies the stream session (it increments whenever a session starts for a
 * device, so a reconnected or restarted encoder never feeds the old decoder), and `seq`
 * is monotonic within that session so out-of-order or replayed packets can be dropped
 * instead of decoded. Neither is derivable from `pts`: that is the device clock and
 * survives session restarts.
 */
export const androidVideoPacketSchema = z.object({
  deviceId: z.string().min(1),
  /** Stream session id; 0 until the first session for this pane starts. */
  epoch: z.number().int().nonnegative(),
  /** Per-epoch packet counter, starting at 0 with the config packet. */
  seq: z.number().int().nonnegative(),
  kind: z.enum(['config', 'data']),
  keyframe: z.boolean(),
  /** Presentation timestamp in milliseconds, device clock. */
  pts: z.number().nonnegative(),
  data: z.custom<Uint8Array>((value) => value instanceof Uint8Array)
})
export type AndroidVideoPacket = z.infer<typeof androidVideoPacketSchema>

/**
 * Which transport currently feeds the pane for a device. `video` means the scrcpy
 * stream is live; `snapshot` is the JPEG polling fallback.
 */
export const androidStreamModeSchema = z.object({
  deviceId: z.string().min(1),
  mode: z.enum(['video', 'snapshot']),
  /** Stream session id, so mode changes from a dead session cannot revive the pane. */
  epoch: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative()
})
export type AndroidStreamMode = z.infer<typeof androidStreamModeSchema>

export const androidControlStateSchema = z.object({
  deviceId: z.string().min(1),
  ownerId: z.string().min(1),
  label: z.string(),
  status: z.enum(['active', 'stopped'])
})
export type AndroidControlState = z.infer<typeof androidControlStateSchema>

export const androidSetupProgressSchema = z.object({
  step: z.enum(['checking', 'jdk', 'cmdline_tools', 'sdk_packages', 'avd', 'done', 'error']),
  message: z.string(),
  percent: z.number().min(0).max(100)
})
export type AndroidSetupProgress = z.infer<typeof androidSetupProgressSchema>

/** One app as the store list shows it. `apkSha256` is null when the index carries no usable digest. */
export const androidStoreEntrySchema = z.object({
  packageName: z.string(),
  name: z.string().nullable(),
  summary: z.string().nullable(),
  iconUrl: z.string().nullable(),
  versionName: z.string().nullable(),
  versionCode: z.number().int().nullable(),
  apkUrl: z.string(),
  apkSha256: z.string().nullable(),
  apkSize: z.number().int().nullable(),
  minSdk: z.number().int().nullable(),
  categories: z.array(z.string()),
  antiFeatures: z.array(z.string()),
  license: z.string().nullable(),
  source: z.string(),
  addedAt: z.number().nullable(),
  lastUpdatedAt: z.number().nullable()
})
export type AndroidStoreEntry = z.infer<typeof androidStoreEntrySchema>

export const androidStoreIndexResultSchema = z.object({
  entries: z.array(androidStoreEntrySchema),
  meta: z.object({
    address: z.string(),
    generatedAt: z.number().nullable(),
    totalApps: z.number().int(),
    entriesWithHash: z.number().int(),
    skipped: z.number().int()
  }),
  source: z.enum(['network', 'cache', 'none']),
  ageMs: z.number().int().nullable(),
  stale: z.boolean(),
  /** `INDEX_NOT_UPDATED` is the offline case: the list is shown from disk, honestly labelled. */
  warning: z.enum(['INDEX_NOT_UPDATED', 'INDEX_UNAVAILABLE']).nullable(),
  error: z.string().nullable()
})
export type AndroidStoreIndexResult = z.infer<typeof androidStoreIndexResultSchema>

export const androidTunnelBinarySchema = z.object({
  name: z.enum(['cloudflared', 'frpc']),
  path: z.string(),
  version: z.string().nullable(),
  source: z.enum(['path', 'extra'])
})
export type AndroidTunnelBinary = z.infer<typeof androidTunnelBinarySchema>

export const androidTunnelStatusSchema = z.object({
  state: z.enum(['idle', 'starting', 'running', 'stopping', 'failed']),
  kind: z.enum(['cloudflared', 'frpc']).nullable(),
  publicUrl: z.string().nullable(),
  upstream: z.string().nullable(),
  startedAt: z.number().nullable(),
  expiresAt: z.number().nullable(),
  ttlMs: z.number().nullable(),
  token: z.string().nullable(),
  lastError: z.string().nullable()
})
export type AndroidTunnelStatus = z.infer<typeof androidTunnelStatusSchema>

export const androidTunnelProbeSchema = z.object({
  cloudflared: androidTunnelBinarySchema.nullable(),
  frpc: androidTunnelBinarySchema.nullable(),
  bundled: z.literal(false),
  safety: z.object({
    upstreamHost: z.literal('127.0.0.1'),
    defaultTtlMs: z.number().int(),
    maxTtlMs: z.number().int(),
    blockedPorts: z.array(z.number().int()),
    exposeAdbByDefault: z.literal(false),
    sessionMode: z.literal('one-shot')
  }),
  guidance: z.object({ cloudflared: z.string(), frpc: z.string() })
})
export type AndroidTunnelProbe = z.infer<typeof androidTunnelProbeSchema>

export const androidUrlOpenResultSchema = z.object({
  opened: z.boolean(),
  blocked: z.boolean(),
  reason: z.string().nullable(),
  url: z.string().nullable(),
  finalUrl: z.string().nullable(),
  source: z.enum(['cdp', 'address-bar', 'none']),
  commits: z.number().int(),
  proxyPort: z.number().int().nullable()
})
export type AndroidUrlOpenResult = z.infer<typeof androidUrlOpenResultSchema>

export const androidUrlGuardStatusSchema = z.object({
  active: z.array(z.object({ deviceId: z.string(), port: z.number().int() })),
  log: z.array(
    z.object({
      at: z.number(),
      deviceId: z.string(),
      originalUrl: z.string(),
      requestedUrl: z.string().nullable(),
      finalUrl: z.string().nullable(),
      decision: z.enum(['allowed', 'blocked', 'armed', 'restored']),
      phase: z.enum(['preflight', 'in-transit', 'final', 'lifecycle']),
      reason: z.string().nullable()
    })
  ),
  policy: z.object({
    schemes: z.array(z.string()),
    maxRedirectHops: z.number().int(),
    denyEntries: z.number().int(),
    shorteners: z.number().int(),
    strictHosts: z.boolean()
  })
})
export type AndroidUrlGuardStatus = z.infer<typeof androidUrlGuardStatusSchema>

export type AndroidEventSchemas = {
  'android.frame': AndroidFrame
  /** Live H.264 chunk from the scrcpy transport; carries binary payload. */
  'android.video_packet': AndroidVideoPacket
  'android.stream_mode': AndroidStreamMode
  'android.devices_changed': {
    devices: AndroidDeviceInfo[]
    avds: AndroidAvdInfo[]
  }
  'android.controls_changed': AndroidControlState[]
  'android.setup_progress': AndroidSetupProgress
  /** An AVD was started by the app; the renderer surfaces the Android pane for it. */
  'android.pane.open_requested': { deviceId: string | null }
}

const deviceIdInput = z.string().min(1).max(256)
const packageNameInput = z.string().regex(/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/)

export const androidRequestSchemas = {
  'android.get_environment': defineRoute({
    input: z.void(),
    output: androidEnvironmentStatusSchema
  }),
  'android.install_platform_tools': defineRoute({
    input: z.void(),
    output: z.object({
      adbPath: z.string(),
      adbVersion: z.string().nullable()
    })
  }),
  'android.install_cmdline_tools': defineRoute({
    input: z.void(),
    output: z.object({
      sdkRoot: z.string(),
      sdkManagerPath: z.string(),
      avdManagerPath: z.string()
    })
  }),
  'android.setup_environment': defineRoute({
    input: z.void(),
    output: z.object({
      status: androidEnvironmentStatusSchema,
      defaultAvdName: z.string().nullable()
    })
  }),
  'android.list_sdk_packages': defineRoute({
    input: z.void(),
    output: z.array(androidSdkPackageSchema)
  }),
  'android.install_sdk_packages': defineRoute({
    input: z.strictObject({
      packages: z
        .array(z.string().regex(/^[a-zA-Z0-9;._-]+$/))
        .min(1)
        .max(20)
    }),
    output: z.object({
      installed: z.array(z.string()),
      output: z.string()
    })
  }),
  'android.create_avd': defineRoute({
    input: z.strictObject({
      name: z
        .string()
        .regex(/^[a-zA-Z0-9._-]+$/)
        .max(128),
      systemImage: z.string().regex(/^[a-zA-Z0-9;._-]+$/),
      device: z.string().min(1).max(128).optional()
    }),
    output: z.object({
      name: z.string(),
      created: z.boolean()
    })
  }),
  'android.delete_avd': defineRoute({
    input: z.strictObject({
      name: z
        .string()
        .regex(/^[a-zA-Z0-9._-]+$/)
        .max(128)
    }),
    output: z.void()
  }),
  'android.list_devices': defineRoute({
    input: z.void(),
    output: z.object({
      devices: z.array(androidDeviceInfoSchema),
      avds: z.array(androidAvdInfoSchema),
      remoteEndpoints: z.array(androidRemoteEndpointSchema)
    })
  }),
  'android.start_avd': defineRoute({
    input: z.strictObject({
      name: z.string().min(1).max(256),
      headless: z.boolean().optional(),
      port: z.number().int().min(5554).max(5584).optional(),
      gpu: androidAvdGpuModeSchema.optional(),
      cores: z.number().int().min(1).max(16).optional(),
      memoryMb: z.number().int().min(512).max(16384).optional(),
      netSpeed: androidNetworkProfileSchema.optional(),
      netDelay: z.enum(['none', 'lte', 'hsdpa', 'umts', 'edge', 'gprs', 'gsm']).optional(),
      readOnly: z.boolean().optional(),
      noSnapshot: z.boolean().optional(),
      enableAudio: z.boolean().optional(),
      cameraMode: androidAvdCameraModeSchema.optional()
    }),
    output: z.object({
      deviceId: z.string().optional(),
      started: z.boolean(),
      // The emulator process launched but the guest has not finished booting yet.
      pendingBoot: z.boolean().optional(),
      // `sys.boot_completed` was observed, so screenshots and app launches can be trusted.
      bootCompleted: z.boolean().optional()
    })
  }),
  'android.stop_emulator': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.connect_remote': defineRoute({
    input: z.strictObject({
      host: z.string().trim().min(1).max(255),
      port: z.number().int().min(1).max(65535),
      label: z.string().trim().min(1).max(120).optional(),
      save: z.boolean().optional()
    }),
    output: z.object({
      deviceId: z.string(),
      connected: z.boolean(),
      endpoint: androidRemoteEndpointSchema
    })
  }),
  'android.disconnect_remote': defineRoute({
    input: z.strictObject({
      host: z.string().trim().min(1).max(255),
      port: z.number().int().min(1).max(65535),
      removeSaved: z.boolean().optional()
    }),
    output: z.void()
  }),
  'android.pick_apk_file': defineRoute({
    input: z.void(),
    output: z.object({ path: z.string().nullable() })
  }),
  'android.list_packages': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      includeSystem: z.boolean().optional()
    }),
    output: z.array(androidPackageInfoSchema)
  }),
  'android.install_apk': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      apkPath: z.string().min(1),
      /** Optional supply-chain check: the file must hash to this before adb is invoked. */
      expectedSha256: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/)
        .optional(),
      /** Allow installing over a newer version (`adb install -d`). Default false. */
      allowDowngrade: z.boolean().optional()
    }),
    output: z.object({
      installed: z.boolean(),
      apkPath: z.string(),
      output: z.string(),
      sha256: z.string().optional()
    })
  }),
  'android.install_apk_url': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      url: z.url(),
      expectedSha256: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/)
        .optional(),
      allowDowngrade: z.boolean().optional()
    }),
    output: z.object({
      installed: z.boolean(),
      apkPath: z.string(),
      output: z.string(),
      sha256: z.string().optional()
    })
  }),
  'android.launch_app': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.void()
  }),
  'android.stop_app': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.void()
  }),
  'android.clear_app_data': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.void()
  }),
  'android.open_app_info': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.void()
  }),
  'android.uninstall_app': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.void()
  }),
  'android.send_tap': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      x: z.number().min(0),
      y: z.number().min(0)
    }),
    output: z.void()
  }),
  'android.send_long_press': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      x: z.number().min(0),
      y: z.number().min(0),
      durationMs: z.number().int().min(300).max(5000).optional()
    }),
    output: z.void()
  }),
  'android.send_swipe': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      fromX: z.number().min(0),
      fromY: z.number().min(0),
      toX: z.number().min(0),
      toY: z.number().min(0),
      durationMs: z.number().int().min(50).max(5000).optional()
    }),
    output: z.void()
  }),
  'android.send_text': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      text: z.string().min(1).max(4000)
    }),
    output: z.void()
  }),
  'android.send_key': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      key: androidKeyCodeSchema
    }),
    output: z.void()
  }),
  'android.capture_screenshot': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: androidFrameSchema
  }),
  'android.start_stream': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      viewerId: z.string().min(1).max(128),
      intervalMs: z.number().int().min(100).max(5000).optional()
    }),
    output: z.void()
  }),
  'android.stop_stream': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput.optional(),
      viewerId: z.string().min(1).max(128)
    }),
    output: z.void()
  }),
  // Visibility gating: a hidden viewer stops receiving packets, so a minimised window costs
  // nothing on the wire. The session and its control socket stay alive; `paused` says whether
  // every viewer is hidden.
  'android.set_stream_visibility': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      viewerId: z.string().min(1).max(128),
      visible: z.boolean()
    }),
    output: z.object({ paused: z.boolean() })
  }),
  'android.get_controls': defineRoute({
    input: z.void(),
    output: z.array(androidControlStateSchema)
  }),
  'android.stop_agent_control': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.resume_agent_control': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.save_screenshot': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.object({ path: z.string() })
  }),
  'android.start_recording': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.object({ started: z.boolean() })
  }),
  'android.stop_recording': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.object({ path: z.string().nullable() })
  }),
  'android.start_live_stream': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      rtmpUrl: z.string().trim().min(1).max(512)
    }),
    output: z.object({ started: z.boolean() })
  }),
  'android.stop_live_stream': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.get_media_status': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: androidMediaStatusSchema
  }),
  'android.set_gps': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      altitude: z.number().min(-1000).max(100000).optional()
    }),
    output: z.void()
  }),
  'android.set_battery': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      level: z.number().int().min(0).max(100),
      charging: z.boolean()
    }),
    output: z.void()
  }),
  'android.reset_battery': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.set_network_profile': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      speed: androidNetworkProfileSchema,
      delay: z.enum(['none', 'lte', 'hsdpa', 'umts', 'edge', 'gprs', 'gsm']).optional()
    }),
    output: z.void()
  }),
  'android.set_http_proxy': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      host: z.string().trim().max(255).optional(),
      port: z.number().int().min(1).max(65535).optional()
    }),
    output: z.void()
  }),
  'android.set_sensor': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      sensor: androidSensorTypeSchema,
      x: z.number(),
      y: z.number(),
      z: z.number()
    }),
    output: z.void()
  }),
  'android.sync_clipboard': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      text: z.string().max(4000)
    }),
    output: z.void()
  }),
  'android.list_shared_files': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      remoteDir: z.string().min(1).max(512).optional()
    }),
    output: z.array(androidDeviceFileSchema)
  }),
  'android.push_shared_file': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      localPath: z.string().min(1).optional()
    }),
    output: z.object({ remotePath: z.string().nullable() })
  }),
  'android.pull_shared_file': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      remotePath: z.string().min(1).max(512)
    }),
    output: z.object({ localPath: z.string() })
  }),
  // Opens a file already on the device with whatever app registered for its type. `opened:
  // false` is a legitimate answer (Android blocks file:// for modern apps), not an error.
  'android.open_file': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      remotePath: z.string().min(1).max(512),
      mimeType: z.string().min(1).max(128).optional()
    }),
    output: z.object({ opened: z.boolean(), message: z.string() })
  }),
  'android.run_macro': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      repeat: z.number().int().min(1).max(20).optional(),
      steps: z
        .array(
          z.discriminatedUnion('type', [
            z.strictObject({ type: z.literal('tap'), x: z.number().min(0), y: z.number().min(0) }),
            z.strictObject({
              type: z.literal('long_press'),
              x: z.number().min(0),
              y: z.number().min(0),
              durationMs: z.number().int().min(300).max(5000).optional()
            }),
            z.strictObject({
              type: z.literal('swipe'),
              fromX: z.number().min(0),
              fromY: z.number().min(0),
              toX: z.number().min(0),
              toY: z.number().min(0),
              durationMs: z.number().int().min(50).max(5000).optional()
            }),
            z.strictObject({ type: z.literal('key'), key: androidKeyCodeSchema }),
            z.strictObject({ type: z.literal('text'), text: z.string().min(1).max(1000) }),
            z.strictObject({ type: z.literal('wait'), ms: z.number().int().min(50).max(30000) })
          ])
        )
        .min(1)
        .max(100)
    }),
    output: z.object({ executedSteps: z.number().int().nonnegative() })
  }),
  // The only route that opens a web URL: L1 preflight, L2 proxy, L3 post-commit, L4 restore.
  'android.open_url_safe': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      url: z.string().min(1).max(4096),
      timeoutMs: z.number().int().min(500).max(20000).optional()
    }),
    output: androidUrlOpenResultSchema
  }),
  'android.get_url_guard': defineRoute({
    input: z.void(),
    output: androidUrlGuardStatusSchema
  }),
  'android.stop_url_guard': defineRoute({
    input: z.strictObject({ deviceId: deviceIdInput }),
    output: z.void()
  }),
  'android.store_index': defineRoute({
    input: z.strictObject({
      refresh: z.boolean().optional(),
      locale: z.string().min(2).max(20).optional()
    }),
    output: androidStoreIndexResultSchema
  }),
  'android.store_install': defineRoute({
    input: z.strictObject({
      deviceId: deviceIdInput,
      packageName: packageNameInput
    }),
    output: z.object({
      installed: z.boolean(),
      reason: z.string().nullable(),
      packageName: z.string(),
      versionName: z.string().nullable(),
      versionCode: z.number().int().nullable(),
      sha256: z.string().nullable(),
      apkPath: z.string().nullable()
    })
  }),
  'android.tunnel_probe': defineRoute({
    input: z.void(),
    output: androidTunnelProbeSchema
  }),
  'android.tunnel_status': defineRoute({
    input: z.void(),
    output: androidTunnelStatusSchema
  }),
  'android.tunnel_start': defineRoute({
    input: z.strictObject({
      kind: z.enum(['cloudflared', 'frpc']),
      upstreamPort: z.number().int().min(1).max(65535),
      upstreamHost: z.enum(['127.0.0.1', '::1']).optional(),
      ttlMs: z
        .number()
        .int()
        .min(1)
        .max(60 * 60 * 1000)
        .optional(),
      remote: z
        .strictObject({
          serverAddr: z.string().min(1).max(255),
          serverPort: z.number().int().min(1).max(65535),
          token: z.string().min(1).max(512)
        })
        .optional()
    }),
    output: androidTunnelStatusSchema
  }),
  'android.tunnel_stop': defineRoute({
    input: z.void(),
    output: androidTunnelStatusSchema
  })
}
