let bundle;

export function loadControls() {
  return bundle ??= import("./vendor/row-menu/menu.js").catch(error => {
    console.warn("Could not load the shared controls", error);
  });
}

export async function confirmWithControls(loadPilot, options, isCurrent) {
  const pilot = await loadPilot();
  if (!isCurrent()) return false;
  if (typeof pilot?.confirmAction !== "function") throw new Error("Could not open the confirmation.");
  const confirmed = await pilot.confirmAction(options);
  return confirmed === true && isCurrent();
}
