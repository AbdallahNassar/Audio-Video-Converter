export const DEFAULT_FRAMING = { fit: "cover", zoom: 1, x: 0, y: 0 };
export const FRAME_MATTE = "#0e0b09";

export function mediaRect(width, height, sourceWidth, sourceHeight, frame = DEFAULT_FRAMING) {
  const fit = frame.fit === "contain" ? Math.min : Math.max;
  const scale = fit(width / sourceWidth, height / sourceHeight) * frame.zoom;
  const w = sourceWidth * scale;
  const h = sourceHeight * scale;
  return {
    x: (width - w) / 2 + frame.x * width,
    y: (height - h) / 2 + frame.y * height,
    w,
    h,
  };
}
