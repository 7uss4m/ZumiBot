if (process.argv[2] === 'exit') process.exit(1)
if (process.argv[2] === 'die') {
  process.stderr.write('https://fake-preview.trycloudflare.com\n')
  setTimeout(() => process.exit(1), 50)
}
if (process.argv[2] === 'ready') process.stderr.write('https://fake-preview.trycloudflare.com\n')
setInterval(() => {}, 1000)
