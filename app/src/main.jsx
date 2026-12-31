import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './styles.css';
import './styles-views.css';

async function start() {
  if (import.meta.env.VITE_MOCK === '1') await import('./mock.js');
  createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
}
start();
