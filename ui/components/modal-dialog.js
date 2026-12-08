// `v-modal-dialog` on a <dialog> keeps it open as a modal while its component draws it: on insert,
// and on every patch, so a sheet that closed natively without `cancel` (its state still set) reopens.
const open = (dialog) => { if (dialog.isConnected && !dialog.open) dialog.showModal(); };
export const vModalDialog = { mounted: open, updated: open };
