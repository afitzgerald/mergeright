import { bucketIcons } from "../inbox-format.js";

// [bucket id, title, apple symbol, icon name]; "settings" opens the Settings sheet.
export const tabs = [
  ["needsMyReview", "Review", "eye.fill"],
  ["mine", "Mine", "person.crop.circle.fill"],
  ["watching", "Watching", "binoculars.fill"],
  ["settings", "Settings", "gearshape.fill"],
].map(([id, title, symbol]) => [id, title, symbol, bucketIcons[id] ?? "gear"]);
