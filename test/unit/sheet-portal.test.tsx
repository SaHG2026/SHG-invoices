import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Sheet } from '@/components/ui/Sheet';

/**
 * A sheet opened from inside a screen is drawn on the page, not in the screen.
 *
 * `<main class="screen-in">` keeps an identity transform after its animation,
 * which makes it the containing block for `fixed` children. The shared Sheet
 * was written inline, so Mark paid (Pending, the Week, an invoice) and the
 * discount sheet on a Deli invoice were laid out against the whole page: on a
 * long list the panel sat below the fold while the sheet's overflow lock
 * stopped anybody scrolling to it. jsdom does no layout, so the structural
 * cause is what is asserted -- the dialog is not inside <main>. 2026-12-03.
 */
describe('Sheet', () => {
  function inScreen(onClose = vi.fn()) {
    return render(
      <main className="screen-in">
        <Sheet open title="Mark paid" onClose={onClose}>
          <p>Body</p>
        </Sheet>
      </main>,
    );
  }

  it('renders outside the screen it was opened from', () => {
    inScreen();
    const dialog = screen.getByRole('dialog', { name: 'Mark paid' });
    expect(dialog.closest('main')).toBeNull();
    expect(dialog.parentElement).toBe(document.body);
  });

  it('still closes from its own button, through the portal', () => {
    const onClose = vi.fn();
    inScreen(onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('renders nothing at all when closed', () => {
    render(
      <main className="screen-in">
        <Sheet open={false} title="Mark paid" onClose={vi.fn()}>
          <p>Body</p>
        </Sheet>
      </main>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
