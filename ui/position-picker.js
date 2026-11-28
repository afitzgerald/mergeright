export function positionPicker(picker, trigger, { gap, bottomInset }) {
  const anchor = trigger.getBoundingClientRect();
  const width = picker.offsetWidth;
  const height = picker.offsetHeight;
  const edgeInset = 8;
  const centeredLeft = anchor.left + (anchor.width - width) / 2;
  const below = anchor.bottom + gap;
  const fitsBelow = below + height + bottomInset <= window.innerHeight;

  picker.style.left = `${Math.max(edgeInset, Math.min(centeredLeft, window.innerWidth - width - edgeInset))}px`;
  picker.style.top = `${Math.max(edgeInset, fitsBelow ? below : anchor.top - gap - height)}px`;
}
