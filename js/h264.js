// Shared H.264 VideoEncoder settings and stall protection.

// Baseline comes first: iOS Safari reports High and Main as supported, then
// never emits a frame and never raises an error.
export const H264_CODECS = ["avc1.420028", "avc1.4d0028", "avc1.640028"];

export const ENCODER_STALLED = "h264-encoder-stalled";

// Waits count elapsed time per tick, so a suspended tab is not mistaken for a stall.
export async function waitForQueue(encoder, max, check, limitMs = 15000) {
  let waited = 0;
  let last = performance.now();
  while (encoder.encodeQueueSize > max) {
    await new Promise((r) => setTimeout(r, 4));
    check();
    const now = performance.now();
    waited += Math.min(now - last, 100);
    last = now;
    if (waited > limitMs) throw new Error(ENCODER_STALLED);
  }
}

export function flushEncoder(encoder, limitMs = 30000) {
  let timer;
  let waited = 0;
  const stalled = new Promise((_, reject) => {
    timer = setInterval(() => {
      waited += 1000;
      if (waited >= limitMs) reject(new Error(ENCODER_STALLED));
    }, 1000);
  });
  return Promise.race([encoder.flush(), stalled]).finally(() => clearInterval(timer));
}
