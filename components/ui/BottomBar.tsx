'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A bar pinned to the bottom of the phone, rendered into `document.body`.
 *
 * ---------------------------------------------------------------------------
 * Why not simply `fixed bottom-0` where it is written
 *
 * The trap `ConfirmDialog` documents in full. `AppChrome` puts every screen
 * inside `<main class="screen-in">`, whose animation runs with `fill: both`,
 * so it KEEPS an identity transform after it finishes — and an element with a
 * transform is the containing block for its `position: fixed` children. A
 * "fixed" bar written inside a screen is therefore pinned to the bottom of the
 * PAGE, not the phone: on a long screen it sits under the last line and
 * scrolls away with everything else.
 *
 * Found on the compose screen (§64) by measuring it in a browser: the running
 * total — "watching the number change is the point of the screen" — was 1,100
 * pixels below the fold on a five-product invoice. jsdom does no layout, so
 * every test that read the total passed throughout.
 * ---------------------------------------------------------------------------
 *
 * Renders nothing on the server, where there is no `document.body`, and
 * renders from the first client render onward. `useSyncExternalStore` with a store
 * that never changes is how React spells "am I on the client" without a
 * setState inside an effect (the extra render the linter flags).
 */
const noSubscription = () => () => {};

export function BottomBar({ children }: { children: ReactNode }) {
  const onClient = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  if (!onClient) return null;

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-card"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      {children}
    </div>,
    document.body,
  );
}
