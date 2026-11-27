import React from 'react';
import { createRoot } from 'react-dom/client';
import { HeroUIProvider } from '@heroui/react';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles.css';

// Automatically redirect to /login if an active session expires or is revoked
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const response = await originalFetch(input, init);
  if (response.status === 401) {
    const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (reqUrl.startsWith('/') || reqUrl.startsWith(window.location.origin)) {
      window.location.assign('/login');
    }
  }
  return response;
};

const container = document.getElementById('root');
const root = createRoot(container!);

document.documentElement.classList.add('dark');

if ('scrollRestoration' in window.history) {
  window.history.scrollRestoration = 'manual';
}

root.render(
  <React.StrictMode>
    <HeroUIProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </HeroUIProvider>
  </React.StrictMode>
);
