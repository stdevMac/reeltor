/**
 * happy-dom's <dialog> support is partial. Install showModal/close stubs that
 * reflect open state for a11y queries, and restore the original prototypes so
 * tests do not leak across files.
 */

type DialogProto = typeof HTMLDialogElement.prototype & {
  __a11yStub?: boolean;
};

const originalShowModal = HTMLDialogElement.prototype.showModal;
const originalClose = HTMLDialogElement.prototype.close;

export function installDialogStubs(): void {
  const proto = HTMLDialogElement.prototype as DialogProto;
  if (proto.__a11yStub) return;

  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
    this.setAttribute('open', '');
  };
  proto.close = function close(this: HTMLDialogElement) {
    this.open = false;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  proto.__a11yStub = true;
}

export function restoreDialogStubs(): void {
  const proto = HTMLDialogElement.prototype as DialogProto;
  if (!proto.__a11yStub) return;

  proto.showModal = originalShowModal;
  proto.close = originalClose;
  delete proto.__a11yStub;
}

/** Mirror native modal Escape: cancelable `cancel`, then close if not prevented. */
export function pressEscape(dialog: HTMLElement): void {
  const cancelEvent = new Event('cancel', { bubbles: true, cancelable: true });
  dialog.dispatchEvent(cancelEvent);
  if (!cancelEvent.defaultPrevented) {
    (dialog as HTMLDialogElement).close();
  }
}

export function buttonInDialog(dialog: HTMLElement, name: RegExp): HTMLElement {
  const buttons = Array.from(dialog.querySelectorAll('button'));
  const match = buttons.find((btn) => name.test(btn.textContent ?? ''));
  if (!match) throw new Error(`No button matching ${name} inside dialog`);
  return match;
}
