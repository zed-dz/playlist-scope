import './lib/apiBase.js';
import './lib/native.js';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { ToastProvider } from './components/Toast.jsx';
import './styles/global.css';
import './styles/phone.css';
import './styles/home.css';
import './lib/lang.js';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </React.StrictMode>
);

// Installable app (phone + PC): register the service worker in production.
if ('serviceWorker' in navigator && import.meta.env.PROD && window.location.hostname !== 'appassets.androidplatform.net') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
