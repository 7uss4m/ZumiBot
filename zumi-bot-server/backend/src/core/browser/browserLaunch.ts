export function launchArgs(scale: number, gpu: boolean): string[] {
  return [
    // CDP screencasts otherwise ignore the context device scale on Linux.
    `--force-device-scale-factor=${scale}`,
    ...(gpu ? ['--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist'] : [])
  ]
}

export function isRealGpu(renderer: string | null): boolean {
  return !!renderer?.trim() && !/swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer)
}

export function filmScale(gpu: boolean): 1 | 2 {
  return gpu ? 2 : 1
}
