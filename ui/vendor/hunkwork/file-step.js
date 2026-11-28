// Previous always follows display order. With a viewed set, Next marks the
// current file and finds the next unviewed one, wrapping at the end.
export function stepFile(files, path, direction, viewed) {
  if (direction !== -1 && direction !== 1) return {};
  const index = files.findIndex(file => file.path === path);
  if (index < 0) return { path: files[0]?.path };
  if (direction < 0 || !viewed) return { path: files[index + direction]?.path };
  viewed.add(path);
  for (let offset = 1; offset <= files.length; offset++) {
    const next = files[(index + offset) % files.length].path;
    if (!viewed.has(next)) return { path: next };
  }
  return { finished: true };
}
