import React from 'react';
import { BrowserRouter } from 'react-router';
// In the build, so they get hashed names and a year in the browser's cache
import './styles/bootstrap.min.css';
import './styles/theme.css';
import App from './App';
import { createRoot } from 'react-dom/client';

const root = createRoot(document.getElementById('root'));
root.render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
