import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'

const marketOnly = location.hash === '#mt5'
window.addEventListener('hashchange', () => {
  if ((location.hash === '#mt5') !== marketOnly) location.reload()
})

const entry = marketOnly ? import('./components/MarketView') : import('./App')
void entry.then(({ default: Root }) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  )
})
