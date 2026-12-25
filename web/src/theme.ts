import { useState } from 'react'

const KEY = 'hookline.theme'
export type Theme = 'light' | 'dark'

const apply = (theme: Theme) => { document.documentElement.dataset.theme = theme }
const saved = localStorage.getItem(KEY)
if (saved === 'light' || saved === 'dark') apply(saved)

/** Follows the system setting until the user picks a side. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() =>
    saved === 'light' || saved === 'dark' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem(KEY, next)
    apply(next)
    setTheme(next)
  }
  return { theme, toggle }
}
