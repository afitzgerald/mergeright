import { createApp } from "vue";
import PrLabelPicker from "./PrLabelPicker.vue";

export function mountPrLabelPicker(host, props) {
  return createApp(PrLabelPicker, props).mount(host);
}
