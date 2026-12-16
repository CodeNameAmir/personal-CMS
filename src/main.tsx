import {createRoot} from 'react-dom/client';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/vazirmatn/700.css';
import App from './App.tsx';
import './index.css';

try {
  const savedTheme = localStorage.getItem('logbook_theme');
  if (savedTheme === 'dark' || savedTheme === 'midnight' || savedTheme === 'light') {
    document.documentElement.dataset.theme = savedTheme;
  }
  const savedLang = localStorage.getItem('logbook_lang');
  if (savedLang === 'en' || savedLang === 'fa') {
    document.documentElement.lang = savedLang;
    document.documentElement.dir = savedLang === 'fa' ? 'rtl' : 'ltr';
  }
} catch {
  // ignore storage errors
}

createRoot(document.getElementById('root')!).render(<App />);

