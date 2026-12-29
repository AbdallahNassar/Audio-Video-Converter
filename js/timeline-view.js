import { fmtTimecodeShort } from "./captions.js";
import { t } from "./i18n.js";

const byId = (id) => document.getElementById(id);
const clamp = (value, max) => Math.max(0, Math.min(max, value));
const SCALES = [0, 12, 24, 48, 96, 192];

export function bindTimelineView({ seek, move, select, trim }) {
  const panel = byId("editTimeline");
  const scroll = byId("timelineScroll");
  const sheet = byId("timelineSheet");
  const ruler = byId("timelineRuler");
  const playhead = byId("timelinePlayhead");
  const zoom = byId("timelineZoom");
  const rows = {
    main: byId("timelineMain"),
    sound: byId("timelineSound"),
    captions: byId("timelineCaptions"),
  };
  let model;
  let drag;
  let lastTime = 0;
  let scrub = null; // pointer id while the playhead is being dragged
  let trimming = null; // { edge, pointer, startX, time }

  const timeAt = (clientX) => {
    const rect = sheet.getBoundingClientRect();
    return clamp((clientX - rect.left) / rect.width * model.duration, model.duration);
  };

  // Keeps a zoomed timeline moving while a finger is held near either side.
  function edgeScroll(clientX) {
    const rect = scroll.getBoundingClientRect();
    if (clientX > rect.right - 28) scroll.scrollLeft += 14;
    else if (clientX < rect.left + 28) scroll.scrollLeft -= 14;
  }

  // The track names open the file picker too, also when the track already has something.
  byId("timelineSoundPick").addEventListener("click", () => model.actions.sound());
  byId("timelineCaptionsPick").addEventListener("click", () => model.actions.captions());

  const knob = document.createElement("i");
  knob.className = "timeline-knob";
  knob.setAttribute("aria-hidden", "true");
  playhead.append(knob);

  for (const target of [ruler, playhead]) {
    target.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !model?.duration || drag || trimming) return;
      e.preventDefault();
      scrub = e.pointerId;
      sheet.setPointerCapture(e.pointerId);
      seek(timeAt(e.clientX));
    });
  }

  // Dimmed outside the kept window, framed inside it.
  const [before, after, keep] = ["timeline-shade", "timeline-shade", "timeline-keep"].map((name) => {
    const element = document.createElement("i");
    element.className = name;
    element.setAttribute("aria-hidden", "true");
    sheet.append(element);
    return element;
  });

  const limit = (edge, time) => edge === "start"
    ? Math.max(0, Math.min(time, model.trim.end - 0.5))
    : Math.min(model.duration, Math.max(time, model.trim.start + 0.5));

  const handles = ["start", "end"].map((edge) => {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = `timeline-trim is-${edge}`;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || drag || trimming) return;
      e.preventDefault();
      const offset = timeAt(e.clientX) - model.trim[edge];
      trimming = { edge, pointer: e.pointerId, startX: e.clientX, offset, time: null };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
      if (trimming?.pointer !== e.pointerId) return;
      if (trimming.time === null && Math.abs(e.clientX - trimming.startX) < 4) return;
      edgeScroll(e.clientX);
      // The finger grabbed somewhere inside the handle, not exactly on the edge.
      trimming.time = limit(edge, timeAt(e.clientX) - trimming.offset);
      placeTrim({ ...model.trim, [edge]: trimming.time });
      seek(trimming.time);
    });
    handle.addEventListener("pointerup", (e) => {
      if (trimming?.pointer !== e.pointerId) return;
      const { time } = trimming;
      endTrim();
      if (time !== null) trim(edge, time);
    });
    handle.addEventListener("pointercancel", endTrim);
    handle.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const step = (e.shiftKey ? 1 : 0.5) * (e.key === "ArrowLeft" ? -1 : 1);
      trim(edge, limit(edge, model.trim[edge] + step));
    });
    sheet.append(handle);
    return handle;
  });

  function placeTrim({ start, end }) {
    handles[0].style.left = percent(start);
    handles[1].style.left = percent(end);
    before.style.left = "0%";
    before.style.width = percent(start);
    after.style.left = percent(end);
    after.style.width = percent(model.duration - end);
    keep.style.left = percent(start);
    keep.style.width = percent(end - start);
    sheet.classList.toggle("is-trimmed", start > 0.05 || end < model.duration - 0.05);
  }

  function endTrim() {
    trimming = null;
    placeTrim(model.trim);
  }

  function block(track, item) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "timeline-block";
    button.dataset.clip = item.id;
    button.style.left = percent(item.start);
    button.style.width = percent(item.end - item.start);
    button.textContent = item.label;
    button.dir = "auto";
    button.title = item.label;
    button.setAttribute("aria-label", `${item.label}, ${fmtTimecodeShort(item.start)}`);
    button.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight");
    if (track === "main") button.setAttribute("aria-pressed", String(model.selected === item.id));

    button.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || drag) return;
      if (track === "main" && model.main.length === 1) return;
      drag = { track, item, button, pointer: e.pointerId, startX: e.clientX, startScroll: scroll.scrollLeft, moved: false };
      button.setPointerCapture(e.pointerId);
    });
    button.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const dir = e.key === "ArrowLeft" ? -1 : 1;
      if (track === "main") {
        move(track, item, clamp(item.index + dir, model.main.length - 1));
      } else {
        move(track, item, clamp(item.start + dir * (e.shiftKey ? 1 : 0.1), maxStart(track, item)));
      }
    });
    button.addEventListener("click", (e) => {
      // A completed drag redraws its block, so its following pointer click has no target.
      if (drag?.moved) return;
      e.stopPropagation();
      if (track === "main") select(item);
      seek(e.detail ? timeAt(e.clientX) : item.start);
    });
    return button;
  }

  function percent(time) {
    return `${time / model.duration * 100}%`;
  }

  function maxStart(track, item) {
    return track === "sound" ? model.duration - Math.min(0.1, model.duration)
      : model.duration - (item.end - item.start);
  }

  function updateDrag(clientX) {
    const width = sheet.clientWidth;
    const dx = clientX - drag.startX + scroll.scrollLeft - drag.startScroll;
    if (!drag.moved && Math.abs(dx) < 5) return;
    drag.moved = true;
    const { track, item, button } = drag;
    const delta = dx / width * model.duration;
    if (track === "main") {
      const center = (item.start + item.end) / 2 + delta;
      drag.target = model.main.filter((other) =>
        other.id !== item.id && (other.start + other.end) / 2 < center).length;
      button.style.translate = `${dx}px`;
      for (const candidate of rows.main.children) {
        candidate.classList.toggle("is-drop-target", model.main[drag.target].id === candidate.dataset.clip);
      }
    } else {
      drag.target = clamp(item.start + delta, maxStart(track, item));
      button.style.left = percent(drag.target);
      if (track === "sound") button.style.width = percent(Math.min(item.length, model.duration - drag.target));
    }
    button.classList.add("is-dragging");
  }

  sheet.addEventListener("pointermove", (e) => {
    if (scrub === e.pointerId) {
      edgeScroll(e.clientX);
      seek(timeAt(e.clientX));
    } else if (drag?.pointer === e.pointerId) updateDrag(e.clientX);
  });
  for (const type of ["pointerup", "pointercancel"]) {
    sheet.addEventListener(type, (e) => { if (scrub === e.pointerId) scrub = null; });
  }
  sheet.addEventListener("pointercancel", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    drag = null;
    render(model);
  });
  sheet.addEventListener("pointerup", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    const { track, item, target, moved } = drag;
    drag = null;
    if (!moved) return;
    move(track, item, target);
    render(model);
  });
  sheet.addEventListener("click", (e) => {
    if (!model?.duration || e.target.closest("button")) return;
    seek(timeAt(e.clientX));
  });

  function renderRuler() {
    const maxTicks = Math.max(3, Math.floor(sheet.clientWidth / 62));
    const roughStep = model.duration / maxTicks;
    const mag = 10 ** Math.floor(Math.log10(Math.max(0.2, roughStep)));
    const step = Math.max(1, (roughStep <= mag ? 1 : roughStep <= 2 * mag ? 2 : roughStep <= 5 * mag ? 5 : 10) * mag);
    ruler.replaceChildren();
    for (let seconds = 0; seconds < model.duration; seconds += step) {
      if (seconds && (model.duration - seconds) / model.duration * sheet.clientWidth < 42) break;
      const stamp = document.createElement("span");
      stamp.style.left = percent(seconds);
      stamp.textContent = fmtTimecodeShort(seconds);
      ruler.append(stamp);
    }
  }

  function render(data) {
    model = data;
    panel.hidden = !data.duration;
    if (panel.hidden) return;
    const activeId = sheet.contains(document.activeElement) ? document.activeElement.dataset.clip : null;
    const width = Math.min(250000, data.duration * SCALES[+zoom.value]);
    sheet.style.width = `max(100%, ${width}px)`;
    byId("timelineMainLabel").textContent = t(data.isVideo ? "timelineVideo" : "timelineImage");
    byId("timelineUndo").disabled = !data.undo;
    byId("timelineRemove").disabled = !data.selected || data.main.length < 2;
    renderRuler();
    handles[0].setAttribute("aria-label", t("trimStartHandle"));
    handles[1].setAttribute("aria-label", t("trimEndHandle"));
    for (const element of [...handles, before, after, keep]) element.hidden = !data.canTrim;
    placeTrim(data.trim);
    for (const [track, row] of Object.entries(rows)) {
      row.replaceChildren(...data[track].map((item) => block(track, item)));
      if (!data[track].length && data.actions[track]) {
        const add = document.createElement("button");
        add.type = "button";
        add.className = "timeline-add";
        add.textContent = `+ ${t(track === "sound" ? "timelineAddSound" : "timelineAddCaptions")}`;
        add.addEventListener("click", data.actions[track]);
        row.append(add);
      }
    }
    if (activeId) {
      [...sheet.querySelectorAll("[data-clip]")].find((button) => button.dataset.clip === activeId)?.focus({ preventScroll: true });
    }
    updateTime(lastTime);
  }

  function updateTime(time, follow = false) {
    lastTime = time;
    if (!model?.duration) return;
    const position = clamp(time, model.duration) / model.duration;
    playhead.style.left = `${position * 100}%`;
    if (follow) {
      const x = position * sheet.clientWidth;
      if (x >= scroll.scrollLeft + scroll.clientWidth || x < scroll.scrollLeft) {
        scroll.scrollLeft = x - scroll.clientWidth * 0.25;
      }
    }
  }

  zoom.addEventListener("input", () => {
    render(model);
    updateTime(lastTime, true);
  });
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => { if (model?.duration) renderRuler(); }).observe(scroll);
  }
  return { render, updateTime };
}
