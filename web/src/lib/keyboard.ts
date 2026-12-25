// Who has the keyboard: the hub, or the interface of an agent in its frame.

// What is typed goes to the interface without a click on it first, unless the hub needs the keyboard just
// then: an agent that is starting is loaded again and again.
export function giveKeyboard(frame: HTMLIFrameElement | null): void {
  if (!document.querySelector('[data-dragging], input:focus, [role=menu], [role=alertdialog]')) frame?.focus();
}

// `blur` alone does nothing in Safari where somebody has clicked into the frame.
export function takeKeyboard(frame: HTMLIFrameElement): void {
  frame.blur();
  window.focus();
}
