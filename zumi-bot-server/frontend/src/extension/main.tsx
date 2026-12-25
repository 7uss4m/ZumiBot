import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/controls.css'
import './panel.css'
import { Panel } from './Panel'

createRoot(document.getElementById('root')!).render(<Panel />)
