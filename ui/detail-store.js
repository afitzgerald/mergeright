import { shallowReactive } from "vue";
import { createDetailState } from "./detail-state.js";

// The detail pane's shared state as a reactive store; app.js hands it to createDetail().
export const detailStore = shallowReactive(createDetailState());
