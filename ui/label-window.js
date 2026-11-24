import {createLabelPicker} from "./pr-labels.js";

const {invoke} = window.__TAURI__.core;
const {listen} = window.__TAURI__.event;
let serial = -1;
const picker = createLabelPicker({
  mobile: false,
  engine: (_action, payload) => invoke("desktop_label_action", {payload, serial}),
  refresh: id => invoke("desktop_label_changed", {id}),
  dismiss: () => invoke("desktop_label_close", {serial}),
});
function sync({id, serial: next, pointer}) {
  if (next <= serial) return;
  serial = next;
  picker.close();
  const page = document.documentElement;
  if (pointer && id) {
    page.dataset.labelPointer = pointer.edge;
    page.style.setProperty("--label-pointer-height", `${pointer.height}px`);
    page.style.setProperty("--label-pointer-base", `${pointer.base}px`);
    page.style.setProperty("--label-pointer-half-width", `${pointer.halfWidth}px`);
  } else {
    delete page.dataset.labelPointer;
  }
  if (id) {
    void picker.open(id);
    document.querySelector("[data-label-done]")?.focus({preventScroll: true});
  }
}

await listen("desktop://label-panel", ({payload}) => sync(payload));
sync(await invoke("desktop_label_state"));
