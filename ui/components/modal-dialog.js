// `v-modal-dialog` on a <dialog> opens it as a modal when its element is inserted, so a sheet shows
// itself the moment its component draws it, however the pane patches around it.
export const vModalDialog = {
  mounted(dialog) {
    if (dialog.isConnected && !dialog.open) dialog.showModal();
  },
};
