// The display face is bundled, not linked from a font host: the CSP (vercel.json) allows fonts from this site only.
import '@fontsource-variable/bricolage-grotesque/opsz.css'
import { App } from './App.tsx'
import { mount } from './mount.ts'
import './styles.css'

mount(App)
