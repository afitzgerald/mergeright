import { login } from "./markup.js";

export function threadNeedsResolution(thread, author) {
  if (thread.resolved) return false;
  const opener = thread.comments?.[0]?.author;
  if (!opener || !author) return true;
  return login(opener).toLowerCase() !== login(author).toLowerCase();
}
