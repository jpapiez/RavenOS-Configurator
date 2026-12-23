// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { detectHost } from './host';
import './styles.css';
import { installTooltips } from './tooltips';

installTooltips();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App host={detectHost()} />
  </StrictMode>,
);
