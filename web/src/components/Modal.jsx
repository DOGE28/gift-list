import React, { useCallback, useEffect, useId, useRef } from 'react';

/**
 * Focusable descendants of the dialog, in DOM order.
 *
 * Deliberately does *not* filter on `offsetParent` or computed visibility:
 * jsdom performs no layout, so `offsetParent` is always null there and such a
 * filter would turn the focus trap into a silent no-op under test. Disabled
 * controls are excluded instead, which is the case that actually matters.
 */
const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Accessible modal dialog.
 *
 * Renders the `.modal-overlay` > `.modal` structure the stylesheet expects and
 * adds the behaviour the hand-rolled dialogs were missing: Escape to close, a
 * Tab focus trap, focus moved into the dialog on open and returned to the
 * invoking control on close, backdrop press to dismiss, and a scroll lock on
 * the page behind.
 *
 * The overlay is *not* portalled to <body>: no ancestor applies a transform or
 * `overflow: hidden`, so `position: fixed` resolves against the viewport from
 * where the dialog is declared, and keeping it inline avoids a second React
 * root to reason about.
 *
 * Callers own the dialog body and its `.modal-actions` row -- pass them as
 * `children` -- so this component adds no opinion about button ordering.
 *
 * @param {string} [title]        Heading text; rendered as the `<h3>` that
 *                                `aria-labelledby` points at.
 * @param {Function} [onClose]    Omitted/undefined makes the dialog
 *                                non-dismissible: Escape and backdrop presses
 *                                are ignored, but the focus trap still applies.
 * @param {Object} [initialFocusRef] Ref to the element that should receive
 *                                focus on open instead of the first focusable
 *                                descendant (use it to avoid landing on a
 *                                destructive button by default).
 */
export default function Modal({ title, onClose, initialFocusRef, children }) {
  const panelRef = useRef(null);
  const titleId = useId();
  const hasTitle = title != null;

  const focusables = useCallback(
    () => [...(panelRef.current?.querySelectorAll(FOCUSABLE) || [])],
    []
  );

  // Escape dismisses; Tab and Shift+Tab are kept inside the dialog. Registered
  // on the document rather than the panel so the trap holds even when focus
  // has drifted outside it.
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!onClose) return;
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const nodes = focusables();
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }

      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      const inside = panelRef.current?.contains(active);

      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, focusables]);

  // Move focus into the dialog on mount, lock the page behind it, and put the
  // focus back where it came from on unmount.
  //
  // Runs once per mount: callers conditionally render the dialog, so each
  // open/close is a single mount/unmount cycle and the refs above are stable.
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const target = initialFocusRef?.current || focusables()[0] || panelRef.current;
    target?.focus?.();

    document.body.classList.add('modal-open');

    return () => {
      document.body.classList.remove('modal-open');
      // Only restore if the invoking control is still in the document; the
      // caller may have unmounted it (e.g. removed a participant row).
      if (typeof previouslyFocused?.focus === 'function' && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleOverlayMouseDown = (event) => {
    // Dismiss only when the press *started* on the backdrop itself, so a drag
    // that begins inside the dialog and is released over the backdrop does not
    // close it and lose the user's input.
    if (event.target === event.currentTarget && onClose) {
      onClose();
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={hasTitle ? titleId : undefined}
      aria-label={hasTitle ? undefined : 'Dialog'}
      onMouseDown={handleOverlayMouseDown}
    >
      {/* tabIndex={-1} makes the panel itself a focus fallback for the rare
          dialog with no focusable descendant; the [tabindex]:not(-1) selector
          above keeps it out of the trap's own list. */}
      <div className="modal" ref={panelRef} tabIndex={-1}>
        {hasTitle && <h3 id={titleId}>{title}</h3>}
        {children}
      </div>
    </div>
  );
}