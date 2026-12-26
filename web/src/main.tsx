import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import './index.css';
import { App } from './app.tsx';
import { queryClient } from '@/lib/api.ts';
import { Toaster } from '@/components/ui/sonner.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { ConfirmProvider } from '@/components/confirm.tsx';

// A connection that changes while the page loads, as on a phone that leaves home, can leave it without its looks, and then
// not every button can be pressed. It is loaded once more.
addEventListener('load', () => {
  const hasLooks = getComputedStyle(document.documentElement).getPropertyValue('--background') !== '';
  const [loaded] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (!hasLooks && loaded?.type !== 'reload') location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delay={300}>
        <ConfirmProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ConfirmProvider>
      </TooltipProvider>
      <Toaster position="top-center" />
    </QueryClientProvider>
  </StrictMode>,
);
