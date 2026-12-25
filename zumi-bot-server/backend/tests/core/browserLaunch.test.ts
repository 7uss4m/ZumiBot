import { describe, expect, it } from 'vitest'
import { filmScale, isRealGpu, launchArgs } from '../../src/core/browser/browserLaunch'

describe('filming launch', () => {
  it('preserves normal launch arguments', () => {
    expect(launchArgs(2, false)).toEqual(['--force-device-scale-factor=2'])
  })
  it.each([
    ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER, OpenGL ES 3.2)', true],
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device ...))', false],
    ['ANGLE (Mesa, llvmpipe (LLVM 17), OpenGL ES 3.2)', false],
    ['softpipe', false],
    ['Microsoft Basic Render Driver', false],
    [null, false]
  ])('checks renderer %s', (renderer, real) => {
    expect(isRealGpu(renderer)).toBe(real)
  })
  it('selects the filming scale and GPU flags', () => {
    expect(filmScale(true)).toBe(2)
    expect(filmScale(false)).toBe(1)
    expect(launchArgs(2, true)).toEqual(['--force-device-scale-factor=2', '--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist'])
  })
})

// Failed starts need no Chrome or listening socket.
it('retries a failed GPU start with normal flags at 1x', async () => {
  const { chromium } = await import('playwright-core')
  const { createChromiumAdapter } = await import('../../src/core/browser/chromiumAdapter')
  const { loadBrowserConfig } = await import('../../src/core/browser/config')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { vi } = await import('vitest')
  const dir = await mkdtemp(join(tmpdir(), 'film-launch-'))
  const start = vi.spyOn(chromium, 'launchPersistentContext').mockRejectedValue(new Error('unavailable'))
  try {
    await expect(
      createChromiumAdapter().launch(dir, {
        ...loadBrowserConfig({}),
        executablePath: '/unused',
        film: true
      })
    ).rejects.toThrow('Browser unavailable')
    expect(start).toHaveBeenCalledTimes(2)
    expect(start.mock.calls[0][1]?.args).toEqual(launchArgs(2, true))
    expect(start.mock.calls[1][1]?.args).toEqual(launchArgs(1, false))
    expect(start.mock.calls[1][1]?.deviceScaleFactor).toBe(1)
  } finally {
    start.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

it('closes the software GPU probe before starting the fallback', async () => {
  const { chromium } = await import('playwright-core')
  const { createChromiumAdapter } = await import('../../src/core/browser/chromiumAdapter')
  const { loadBrowserConfig } = await import('../../src/core/browser/config')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { vi } = await import('vitest')
  const dir = await mkdtemp(join(tmpdir(), 'film-launch-'))
  const close = vi.fn().mockResolvedValue(undefined)
  const context = { pages: () => [{ evaluate: async () => 'SwiftShader' }], close }
  const start = vi
    .spyOn(chromium, 'launchPersistentContext')
    .mockResolvedValueOnce(context as unknown as import('playwright-core').BrowserContext)
    .mockImplementationOnce(async () => {
      expect(close).toHaveBeenCalledOnce()
      throw new Error('unavailable')
    })
  try {
    await expect(
      createChromiumAdapter().launch(dir, {
        ...loadBrowserConfig({}),
        executablePath: '/unused',
        film: true
      })
    ).rejects.toThrow('Browser unavailable')
    expect(start).toHaveBeenCalledTimes(2)
    expect(start.mock.calls[1][1]?.deviceScaleFactor).toBe(1)
  } finally {
    start.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})
