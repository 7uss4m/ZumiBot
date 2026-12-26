// The CommonJS build loads the chosen chunk before Electron emits ready.
if (process.argv.includes('--zumibot-cursor')) void import('./cursorProcess')
else void import('./index')
