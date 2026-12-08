// WebKit counts a clicked <select> as :focus-visible, so its focus ring stays after a mouse pick,
// and a save that refocuses the field brings it back. Mark a clicked select; the CSS hides the ring
// while the mark is there. A key press clears it, and Tab into a select fires keyup on it.
const mark = on => event => {
  if (event.target instanceof HTMLSelectElement) event.target.toggleAttribute("data-pointer", on);
};
document.addEventListener("pointerdown", mark(true), true);
document.addEventListener("keydown", mark(false), true);
document.addEventListener("keyup", mark(false), true);
