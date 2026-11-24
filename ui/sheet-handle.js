export function bindSheetHandle(handle, {
  onTap, onSwipeUp, onSwipeDown, onDrag, onDragEnd,
  preserveFocus = false, isSwipe = (distance) => Math.abs(distance) > 24, signal,
}) {
  const options = { signal };
  let pointer;
  let suppressClick = false;

  handle.addEventListener("pointerdown", (event) => {
    if (pointer || !event.isPrimary || event.button !== 0) return;
    if (preserveFocus) event.preventDefault();
    suppressClick = false;
    pointer = { id: event.pointerId, start: event.clientY };
    handle.setPointerCapture(event.pointerId);
  }, options);

  if (onDrag) {
    handle.addEventListener("pointermove", (event) => {
      if (pointer?.id === event.pointerId) onDrag(event.clientY - pointer.start);
    }, options);
  }

  function finish(event) {
    if (pointer?.id !== event.pointerId) return;
    const distance = event.clientY - pointer.start;
    const cancelled = event.type !== "pointerup";
    const swiped = !cancelled && isSwipe(distance);
    pointer = undefined;
    suppressClick = cancelled || swiped;
    onDragEnd?.();
    if (swiped) (distance < 0 ? onSwipeUp : onSwipeDown)();
  }

  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    handle.addEventListener(type, finish, options);
  }

  handle.addEventListener("click", (event) => {
    // Keyboard and assistive-technology activation do not follow the pointer gesture.
    const skip = suppressClick && event.detail !== 0;
    suppressClick = false;
    if (!skip) onTap();
  }, options);
}
