// Bundled like the home page's: the CSP (vercel.json) allows fonts from this site only.
import '@fontsource-variable/bricolage-grotesque/opsz.css'
import { mount } from './mount.ts'
import { PacksPage } from './PacksPage.tsx'
import './styles.css'

mount(PacksPage)
