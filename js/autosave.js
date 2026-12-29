// Captions and cuts are kept on this device and found again by the media's size and length.
// The file name is left out: iOS gives the same video a new one every time it is picked.
const STORE = "dv.captions";
const MAX_ENTRIES = 10;

export function readSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const sameMedia = (a, b) => a.mode === b.mode && a.size === b.size && Math.abs(a.duration - b.duration) < 0.1;

export function findSaved(id) {
  const list = readSaved();
  // A phone may repackage a video on each pick, which changes its size but not its length.
  return list.find((e) => sameMedia(e, id))
    || list.find((e) => e.mode === id.mode && Math.abs(e.duration - id.duration) < 0.05)
    || null;
}

/** Store `data` as the newest entry for this media, or forget the media when data is null. */
export function writeSaved(id, data) {
  let list = readSaved().filter((e) => !sameMedia(e, id));
  if (data) list.unshift({ ...id, ...data });
  list = list.slice(0, MAX_ENTRIES);
  for (;;) {
    try {
      localStorage.setItem(STORE, JSON.stringify(list));
      return true;
    } catch {
      if (!list.length) return false;
      list.pop();
    }
  }
}

/** The caption undo log holds Maps, which JSON cannot carry. */
export const packLog = (log) => (log || []).map((entry) =>
  entry.kind === "reorder" ? { ...entry, shifts: [...entry.shifts] } : entry);

export const unpackLog = (log) => (log || []).map((entry) =>
  entry.kind === "reorder" ? { ...entry, shifts: new Map(entry.shifts) } : entry);
