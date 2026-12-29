// Non-destructive clip timeline: trim, split at playhead, delete any segment (including middle),
// snap remaining pieces together seamlessly, and choose Jump Cut vs Smooth Fade transitions.

let segCounter = 1;
const nextSegId = () => `seg_${segCounter++}`;

/** Keep new ids clear of ones restored from an earlier visit. */
export function reserveSegmentIds(segments) {
  for (const s of segments) segCounter = Math.max(segCounter, (Number(String(s.id).slice(4)) || 0) + 1);
}

export function createTimeline(duration) {
  const d = Math.max(0, Number(duration) || 0);
  return {
    sourceDuration: d,
    segments: d > 0 ? [{ id: nextSegId(), srcStart: 0, srcEnd: +d.toFixed(3) }] : [],
    transition: "fade", // "jump" | "fade"
    fadeSec: 0.32,      // duration of fade-out/fade-in across a cut boundary when transition === "fade"
    history: [],        // undo stack of previous segment snapshots
  };
}

export function cloneSegments(segs) {
  return segs.map((s) => ({ id: s.id, srcStart: s.srcStart, srcEnd: s.srcEnd }));
}

function pushUndo(tl) {
  tl.history.push(cloneSegments(tl.segments));
  if (tl.history.length > 25) tl.history.shift();
}

export function canUndo(tl) {
  return tl && tl.history.length > 0;
}

export function undoTimeline(tl) {
  if (!tl || !tl.history.length) return false;
  tl.segments = tl.history.pop();
  return true;
}

export function resetTimeline(tl) {
  if (!tl || !tl.sourceDuration) return false;
  pushUndo(tl);
  tl.segments = [{ id: nextSegId(), srcStart: 0, srcEnd: +tl.sourceDuration.toFixed(3) }];
  return true;
}

export function editedDuration(tl) {
  if (!tl || !tl.segments.length) return tl ? tl.sourceDuration : 0;
  let sum = 0;
  for (const s of tl.segments) sum += Math.max(0, s.srcEnd - s.srcStart);
  return +sum.toFixed(3);
}

export function hasEdits(tl) {
  if (!tl || !tl.sourceDuration || !tl.segments.length) return false;
  if (tl.segments.length > 1) return true;
  const s = tl.segments[0];
  return s.srcStart > 0.05 || Math.abs(s.srcEnd - tl.sourceDuration) > 0.05;
}

/**
 * Compute each segment's start/end in edited timeline coordinates.
 */
export function getSegmentRanges(tl) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < tl.segments.length; i++) {
    const s = tl.segments[i];
    const dur = Math.max(0, s.srcEnd - s.srcStart);
    out.push({
      ...s,
      index: i,
      dur,
      editStart: +acc.toFixed(3),
      editEnd: +(acc + dur).toFixed(3),
    });
    acc += dur;
  }
  return out;
}

/**
 * Map an edited timeline timestamp (0..editedDuration) to source media coordinates
 * plus optional fade brightness (0..1) near cut boundaries when transition === "fade".
 */
export function mapEditedToSource(tl, editTime) {
  const ranges = getSegmentRanges(tl);
  if (!ranges.length) {
    return { segIndex: -1, segment: null, srcTime: Math.max(0, editTime), fadeAlpha: 1 };
  }
  const t = Math.max(0, Math.min(editTime, ranges[ranges.length - 1].editEnd));
  let hit = ranges[ranges.length - 1];
  for (const r of ranges) {
    if (t < r.editEnd) {
      hit = r;
      break;
    }
  }
  const localT = Math.max(0, Math.min(hit.dur, t - hit.editStart));
  const srcTime = +(hit.srcStart + localT).toFixed(4);

  let fadeAlpha = 1;
  if (tl.transition === "fade" && ranges.length > 1) {
    const half = Math.min(tl.fadeSec * 0.55, hit.dur * 0.35);
    // Fade in on segments after a cut
    if (hit.index > 0 && localT < half && half > 0.01) {
      fadeAlpha = Math.min(fadeAlpha, localT / half);
    }
    // Fade out on segments before a cut
    if (hit.index < ranges.length - 1 && (hit.dur - localT) < half && half > 0.01) {
      fadeAlpha = Math.min(fadeAlpha, (hit.dur - localT) / half);
    }
  }

  return { segIndex: hit.index, segment: hit, srcTime, localT, fadeAlpha: Math.max(0, Math.min(1, fadeAlpha)) };
}

/**
 * Split the segment containing `editTime` into two adjacent segments.
 * Returns { ok, newSegIndex } or { ok: false }.
 */
export function splitAtEditTime(tl, editTime) {
  const ranges = getSegmentRanges(tl);
  const MIN_SEG = 0.25;
  for (const r of ranges) {
    if (editTime > r.editStart + MIN_SEG && editTime < r.editEnd - MIN_SEG) {
      const splitSrc = +(r.srcStart + (editTime - r.editStart)).toFixed(3);
      pushUndo(tl);
      const a = { id: r.id, srcStart: r.srcStart, srcEnd: splitSrc };
      const b = { id: nextSegId(), srcStart: splitSrc, srcEnd: r.srcEnd };
      tl.segments.splice(r.index, 1, a, b);
      return { ok: true, newSegIndex: r.index + 1, splitSrc };
    }
  }
  return { ok: false };
}

/**
 * Trim the start of the segment at `editTime` (removes everything in this segment before editTime),
 * OR if `editTime` is inside a single segment, moves its start forward.
 */
export function trimStartAtEditTime(tl, editTime) {
  const ranges = getSegmentRanges(tl);
  const MIN_SEG = 0.25;
  for (const r of ranges) {
    if (editTime > r.editStart + 0.05 && editTime < r.editEnd - MIN_SEG) {
      const removed = editTime - r.editStart;
      const newSrcStart = +(r.srcStart + removed).toFixed(3);
      pushUndo(tl);
      tl.segments[r.index] = { id: r.id, srcStart: newSrcStart, srcEnd: r.srcEnd };
      return { ok: true, cutStart: r.editStart, cutEnd: editTime };
    }
  }
  return { ok: false };
}

/**
 * Trim the end of the segment at `editTime` (removes everything in this segment after editTime).
 */
export function trimEndAtEditTime(tl, editTime) {
  const ranges = getSegmentRanges(tl);
  const MIN_SEG = 0.25;
  for (const r of ranges) {
    if (editTime > r.editStart + MIN_SEG && editTime < r.editEnd - 0.05) {
      const keep = editTime - r.editStart;
      const newSrcEnd = +(r.srcStart + keep).toFixed(3);
      pushUndo(tl);
      tl.segments[r.index] = { id: r.id, srcStart: r.srcStart, srcEnd: newSrcEnd };
      return { ok: true, cutStart: editTime, cutEnd: r.editEnd };
    }
  }
  return { ok: false };
}

/**
 * Remove everything before (edge "start") or after (edge "end") `editTime`, across
 * as many segments as that covers, as one undo step.
 */
export function trimEdge(tl, edge, editTime) {
  const total = editedDuration(tl);
  const from = edge === "start" ? editTime : 0;
  const to = edge === "start" ? total : editTime;
  if (total - (to - from) < 0.05 || to - from < 0.5) return { ok: false };
  const kept = [];
  for (const r of getSegmentRanges(tl)) {
    const a = Math.max(r.editStart, from);
    const b = Math.min(r.editEnd, to);
    if (b - a < 0.05) continue;
    kept.push({
      id: r.id,
      srcStart: +(r.srcStart + a - r.editStart).toFixed(3),
      srcEnd: +(r.srcStart + b - r.editStart).toFixed(3),
    });
  }
  if (!kept.length) return { ok: false };
  pushUndo(tl);
  tl.segments = kept;
  return edge === "start"
    ? { ok: true, cutStart: 0, cutEnd: from }
    : { ok: true, cutStart: to, cutEnd: total };
}

/**
 * Delete a segment by index (e.g. a middle piece after splitting twice).
 * Remaining segments automatically snap together seamlessly.
 * Must keep at least 1 segment.
 */
export function deleteSegment(tl, index) {
  if (!tl || tl.segments.length <= 1) return { ok: false };
  const ranges = getSegmentRanges(tl);
  const r = ranges[index];
  if (!r) return { ok: false };
  pushUndo(tl);
  tl.segments.splice(index, 1);
  return { ok: true, cutStart: r.editStart, cutEnd: r.editEnd };
}

export function moveSegment(tl, from, to) {
  if (from === to || !tl.segments[from] || !tl.segments[to]) return false;
  pushUndo(tl);
  const [segment] = tl.segments.splice(from, 1);
  tl.segments.splice(to, 0, segment);
  return true;
}

/**
 * Adjust a segment's srcStart or srcEnd directly (e.g. from numeric inputs or trim handles).
 */
export function updateSegmentBounds(tl, index, newSrcStart, newSrcEnd) {
  if (!tl || !tl.segments[index]) return false;
  const s = Math.max(0, Math.min(tl.sourceDuration - 0.2, Number(newSrcStart) || 0));
  const e = Math.max(s + 0.2, Math.min(tl.sourceDuration, Number(newSrcEnd) || tl.sourceDuration));
  pushUndo(tl);
  tl.segments[index] = { ...tl.segments[index], srcStart: +s.toFixed(3), srcEnd: +e.toFixed(3) };
  return true;
}

function cloneCue(c) {
  return {
    ...c,
    words: Array.isArray(c.words) ? c.words.map((w) => ({ ...w })) : c.words,
    enWords: Array.isArray(c.enWords) ? c.enWords.map((w) => ({ ...w })) : c.enWords,
  };
}

export function shiftCue(c, delta) {
  return {
    ...c,
    start: +(c.start + delta).toFixed(3),
    end: +(c.end + delta).toFixed(3),
    words: Array.isArray(c.words)
      ? c.words.map((w) => ({ ...w, start: +(w.start + delta).toFixed(3), end: +(w.end + delta).toFixed(3) }))
      : c.words,
    enWords: Array.isArray(c.enWords)
      ? c.enWords.map((w) => ({ ...w, start: +(w.start + delta).toFixed(3), end: +(w.end + delta).toFixed(3) }))
      : c.enWords,
  };
}

export function moveCuesWithSegments(cues, before, after) {
  const starts = new Map(after.map((r) => [r.id, r.editStart]));
  const duration = after.at(-1)?.editEnd ?? 0;
  const shifts = new Map();
  const moved = cues.map((cue) => {
    const clip = before.find((r) => cue.start >= r.editStart && cue.start < r.editEnd);
    if (!clip) return cloneCue(cue);
    const delta = Math.max(-cue.start, Math.min(duration - cue.end, starts.get(clip.id) - clip.editStart));
    shifts.set(cue.id, delta);
    return shiftCue(cue, delta);
  });
  return { cues: moved.sort((a, b) => a.start - b.start), entry: { kind: "reorder", shifts } };
}

/**
 * Push an entry onto an immutable caption undo log capped at `maxLen` (aligned with tl.history).
 */
export function pushCaptionLog(log, entry, maxLen = 25) {
  const next = Array.isArray(log) ? log.slice() : [];
  next.push(entry);
  while (next.length > maxLen) next.shift();
  return next;
}

/**
 * Neutralise logged caption originals/snapshots after a wholesale caption replace
 * (AI generate, SRT/JSON import, paste, load sample, clear all) while keeping log length
 * aligned with timeline history: snapshot -> {kind:"none"}, cut -> originals: [].
 */
export function neutralizeCaptionLog(log) {
  if (!Array.isArray(log)) return [];
  return log.map((entry) => {
    if (!entry || entry.kind === "none" || entry.kind === "snapshot") {
      return { kind: "none" };
    }
    if (entry.kind === "cut") {
      return { kind: "cut", cutStart: entry.cutStart, cutEnd: entry.cutEnd, originals: [] };
    }
    return { kind: "none" };
  });
}

/**
 * Pure cut application for captions:
 * - Drops cues fully inside [cutStart, cutEnd]
 * - Clips overlapping cues
 * - Shifts cues after cutEnd earlier by (cutEnd - cutStart)
 * Returns { cues, entry } where entry records dropped/clipped originals for lossless undo.
 */
export function applyCutToCues(cues, cutStart, cutEnd, ensureWordsFn) {
  const list = Array.isArray(cues) ? cues : [];
  if (cutEnd <= cutStart) {
    return {
      cues: list.map(cloneCue),
      entry: { kind: "cut", cutStart, cutEnd, originals: [] },
    };
  }
  const delta = cutEnd - cutStart;
  const next = [];
  const originals = [];
  for (const c of list) {
    if (c.end <= cutStart) {
      next.push(cloneCue(c));
    } else if (c.start >= cutEnd) {
      next.push(shiftCue(c, -delta));
    } else {
      originals.push(cloneCue(c));
      const newStart = c.start < cutStart ? c.start : cutStart;
      const newEnd = c.end > cutEnd ? c.end - delta : cutStart;
      if (newEnd - newStart >= 0.25) {
        const updated = { ...c, start: +newStart.toFixed(3), end: +newEnd.toFixed(3), words: null, enWords: null };
        next.push(ensureWordsFn ? ensureWordsFn(updated) : updated);
      }
    }
  }
  return {
    cues: next,
    entry: { kind: "cut", cutStart, cutEnd, originals },
  };
}

/**
 * Undo a single caption log entry on `cues`:
 * - {kind:"none"}: returns copy of cues unchanged
 * - {kind:"snapshot", cues}: restores saved snapshot
 * - {kind:"cut", cutStart, cutEnd, originals}: shifts current cues with start >= cutStart
 *   later by (cutEnd - cutStart), then restores originals by id while preserving any edited ar/en text.
 */
export function undoCaptionEntry(cues, entry, ensureWordsFn) {
  const list = Array.isArray(cues) ? cues : [];
  if (!entry || entry.kind === "none") return list.map(cloneCue);
  if (entry.kind === "snapshot") {
    return Array.isArray(entry.cues) ? entry.cues.map(cloneCue) : [];
  }
  if (entry.kind === "reorder") {
    return list.map((cue) => shiftCue(cue, -(entry.shifts.get(cue.id) || 0)))
      .sort((a, b) => a.start - b.start);
  }
  if (entry.kind !== "cut") return list.map(cloneCue);

  const delta = entry.cutEnd - entry.cutStart;
  const originals = Array.isArray(entry.originals) ? entry.originals : [];
  const currentById = new Map(list.map((c) => [c.id, c]));
  const origIds = new Set(originals.map((o) => o.id));

  const restored = [];
  for (const c of list) {
    if (origIds.has(c.id)) continue;
    if (c.start >= entry.cutStart) restored.push(shiftCue(c, delta));
    else restored.push(cloneCue(c));
  }

  for (const orig of originals) {
    const cur = currentById.get(orig.id);
    if (cur && (cur.ar !== orig.ar || cur.en !== orig.en || Boolean(cur.sample) !== Boolean(orig.sample))) {
      const merged = {
        ...orig,
        ar: cur.ar,
        en: cur.en,
        ...(cur.sample ? { sample: true } : { sample: false }),
        words: null,
        enWords: null,
      };
      if (!merged.sample) delete merged.sample;
      restored.push(ensureWordsFn ? ensureWordsFn(merged) : merged);
    } else {
      restored.push(cloneCue(orig));
    }
  }

  return restored.sort((a, b) => a.start - b.start);
}

/**
 * Pop the last entry from `log` and undo it against `cues`.
 */
export function undoCuesWithLog(cues, log, ensureWordsFn) {
  const nextLog = Array.isArray(log) ? log.slice() : [];
  if (!nextLog.length) {
    return { cues: Array.isArray(cues) ? cues.map(cloneCue) : [], log: nextLog };
  }
  const entry = nextLog.pop();
  return {
    cues: undoCaptionEntry(cues, entry, ensureWordsFn),
    log: nextLog,
  };
}

/**
 * Reset captions to unedited timeline positions by unwinding logged entries in reverse
 * on a copy (stopping at the most recent reset snapshot if any), then logging a snapshot
 * of the pre-reset cues so Undo of Reset restores them cleanly.
 */
export function resetCuesWithLog(cues, log, ensureWordsFn, maxLen = 25) {
  const preReset = Array.isArray(cues) ? cues.map(cloneCue) : [];
  const srcLog = Array.isArray(log) ? log : [];
  let unwound = preReset.map(cloneCue);
  for (let i = srcLog.length - 1; i >= 0; i--) {
    const entry = srcLog[i];
    if (!entry) continue;
    if (entry.kind === "snapshot") break;
    unwound = undoCaptionEntry(unwound, entry, ensureWordsFn);
  }
  const nextLog = pushCaptionLog(srcLog, { kind: "snapshot", cues: preReset }, maxLen);
  return { cues: unwound, log: nextLog };
}

/**
 * Remap existing captions when an edited time window [cutStart, cutEnd] is removed:
 * - Cues fully inside the deleted range are dropped.
 * - Cues overlapping the cut are clipped cleanly.
 * - Cues after cutEnd shift earlier by (cutEnd - cutStart).
 */
export function remapCuesAfterCut(cues, cutStart, cutEnd, ensureWordsFn) {
  if (!Array.isArray(cues) || !cues.length || cutEnd <= cutStart) return cues;
  return applyCutToCues(cues, cutStart, cutEnd, ensureWordsFn).cues;
}
