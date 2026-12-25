import yauzl from 'yauzl'

// autoClose off: the entries are listed first and read after the list ends, which would close the file.
export function openZip(file: string, damaged: () => Error): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(
      file,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true, decodeStrings: true },
      (err, zip) => (err || !zip ? reject(damaged()) : resolve(zip))
    )
  )
}

export function readStream(zip: yauzl.ZipFile, entry: yauzl.Entry, damaged: () => Error): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (err, s) => (err || !s ? reject(damaged()) : resolve(s))))
}

/** Every entry, read through once: the manifest check and the size check need them all before anything is written. */
export function listEntries(zip: yauzl.ZipFile, damaged: () => Error): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const all: yauzl.Entry[] = []
    zip.on('entry', (e: yauzl.Entry) => {
      all.push(e)
      zip.readEntry()
    })
    zip.once('end', () => resolve(all))
    zip.once('error', () => reject(damaged()))
    zip.readEntry()
  })
}

export async function streamToBuffer(s: NodeJS.ReadableStream, max: number, invalid: () => Error): Promise<Buffer> {
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of s as AsyncIterable<Buffer>) {
    n += chunk.length
    if (n > max) throw invalid()
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
