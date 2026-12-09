import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useTheme } from 'next-themes';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { Button } from '@/components/ui/button';

function ThemeProbe() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme-value">{theme ?? 'unset'}</span>
      <span data-testid="resolved-theme">{resolvedTheme ?? 'unset'}</span>
      <Button type="button" onClick={() => setTheme('dark')}>
        Dark Mode
      </Button>
      <Button type="button" onClick={() => setTheme('light')}>
        Light Mode
      </Button>
      <Button type="button" onClick={() => setTheme('system')}>
        System Mode
      </Button>
    </div>
  );
}

describe('Theme management via next-themes', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.style.colorScheme = '';
  });

  it('restores the saved theme without rendering an executable client-side script', async () => {
    window.localStorage.setItem('theme', 'dark');
    const errors = vi.spyOn(console, 'error');

    try {
      render(
        <AppProviders defaultTheme="light" disableAutoHydrate>
          <ThemeProbe />
        </AppProviders>
      );

      await waitFor(() => {
        expect(screen.getByTestId('theme-value')).toHaveTextContent('dark');
        expect(document.documentElement.classList.contains('dark')).toBe(true);
        expect(document.documentElement.style.colorScheme).toBe('dark');
      });
      expect(errors.mock.calls.some((args) =>
        args.some((value) => typeof value === 'string' && value.includes('Encountered a script tag'))
      )).toBe(false);
    } finally {
      errors.mockRestore();
    }
  });

  it('switches light, dark, and system themes, updates root class, and persists preference', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders defaultTheme="light" disableAutoHydrate>
        <ThemeProbe />
      </AppProviders>
    );

    await waitFor(() => {
      expect(screen.getByTestId('theme-value')).toHaveTextContent('light');
    });

    await user.click(screen.getByRole('button', { name: 'Dark Mode' }));
    await waitFor(() => {
      expect(screen.getByTestId('theme-value')).toHaveTextContent('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(window.localStorage.getItem('theme')).toBe('dark');
    });

    await user.click(screen.getByRole('button', { name: 'Light Mode' }));
    await waitFor(() => {
      expect(screen.getByTestId('theme-value')).toHaveTextContent('light');
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(window.localStorage.getItem('theme')).toBe('light');
    });

    await user.click(screen.getByRole('button', { name: 'System Mode' }));
    await waitFor(() => {
      expect(screen.getByTestId('theme-value')).toHaveTextContent('system');
      expect(window.localStorage.getItem('theme')).toBe('system');
    });
  });
});
