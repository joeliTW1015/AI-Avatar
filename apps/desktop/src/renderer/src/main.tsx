import '@fontsource/barlow/400.css'
import '@fontsource/barlow/500.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow-condensed/500.css'
import '@fontsource/barlow-condensed/600.css'
import '@fontsource/jetbrains-mono/400.css'
import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import PetApp from './PetApp'

// The pet window loads the same page with #pet.
const pet = location.hash === '#pet'
document.documentElement.classList.toggle('pet', pet)
if (pet) document.title = 'AI Avatar Pet'

createRoot(document.getElementById('root')!).render(
  <StrictMode>{pet ? <PetApp /> : <App />}</StrictMode>
)
