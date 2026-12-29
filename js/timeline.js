// Non-destructive clip timeline: trim, split at playhead, delete any segment (including middle),
// snap remaining pieces together seamlessly, and choose Jump Cut vs Smooth Fade transitions.

let segCounter = 1;
const nextSegId = () => `seg_${segCounter++}`;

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
    if (t <= r.editEnd + 0.0005) {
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

/**
 * Remap existing captions when an edited time window [cutStart, cutEnd] is removed:
 * - Cues fully inside the deleted range are dropped.
 * - Cues overlapping the cut are clipped cleanly.
 * - Cues after cutEnd shift earlier by (cutEnd - cutStart).
 */
export function remapCuesAfterCut(cues, cutStart, cutEnd, ensureWordsFn) {
  if (!Array.isArray(cues) || !cues.length || cutEnd <= cutStart) return cues;
  const delta = cutEnd - cutStart;
  const next = [];
  for (const c of cues) {
    if (c.end <= cutStart) {
      next.push(c);
    } else if (c.start >= cutEnd) {
      const shifted = {
        ...c,
        start: +(c.start - delta).toFixed(3),
        end: +(c.end - delta).toFixed(3),
        words: Array.isArray(c.words)
          ? c.words.map((w) => ({ ...w, start: +(w.start - delta).toFixed(3), end: +(w.end - delta).toFixed(3) }))
          : undefined,
        enWords: Array.isArray(c.enWords)
          ? c.enWords.map((w) => ({ ...w, start: +(w.start - delta).toFixed(3), end: +(w.end - delta).toFixed(3) }))
          : undefined,
      };
      next.push(shifted);
    } else {
      // Partially overlaps the cut
      const newStart = c.start < cutStart ? c.start : cutStart;
      const newEnd = c.end > cutEnd ? c.end - delta : cutStart;
      if (newEnd - newStart >= 0.25) {
        const updated = { ...c, start: +newStart.toFixed(3), end: +newEnd.toFixed(3), words: null, enWords: null };
        next.push(ensureWordsFn ? ensureWordsFn(updated) : updated);
      }
    }
  }
  return next;
}
