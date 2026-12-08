import { createApp } from "vue";
import App from "./App.vue";
import "./select-focus.js";

createApp(App).mount("#app");
// The legacy renderer looks up the shell by id, so it starts after the mount.
import("./app.js");
