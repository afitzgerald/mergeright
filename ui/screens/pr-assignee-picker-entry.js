import { createApp } from "vue";
import PrAssigneePicker from "./PrAssigneePicker.vue";

export function mountPrAssigneePicker(host, props) {
  return createApp(PrAssigneePicker, props).mount(host);
}
