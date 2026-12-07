import { createApp, shallowReactive } from "vue";
import TicketView from "./TicketView.vue";

export function mountTicketView(host, services) {
  const model = shallowReactive({ visible: false });
  const app = createApp(TicketView, { ...services, model });
  app.mount(host);
  return {
    update: (snapshot) => Object.assign(model, snapshot),
    unmount: () => app.unmount(),
  };
}
