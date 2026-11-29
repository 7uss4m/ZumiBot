import { INLINE_IMAGE_MAX_BYTES } from '@zumibot/shared/attachments'
import { frameSize } from '../state/screenShare'

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality))

// A video shows a real frame only after it played; some browsers report 0x0 until then.
async function firstFrame(video: HTMLVideoElement): Promise<void> {
  await video.play()
  if (video.videoWidth > 0 && video.readyState >= 2) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no frame')), 3000)
    video.addEventListener(
      'loadeddata',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

/** One frame of the stream through a hidden video and a canvas: PNG, else JPEG at 0.9, else it rejects. DOM only, so it is not unit tested. */
export async function grabFrame(stream: MediaStream): Promise<Blob> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  try {
    await firstFrame(video)
    const { width, height } = frameSize(video.videoWidth, video.videoHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.drawImage(video, 0, 0, width, height)
    const png = await toBlob(canvas, 'image/png')
    if (png && png.size <= INLINE_IMAGE_MAX_BYTES) return png
    const jpeg = await toBlob(canvas, 'image/jpeg', 0.9)
    if (jpeg && jpeg.size <= INLINE_IMAGE_MAX_BYTES) return jpeg
    throw new Error('frame too big')
  } finally {
    video.pause()
    video.srcObject = null
  }
}
