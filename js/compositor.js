// Builds each exported frame on a canvas the video encoder can take cheaply.
// On iPhone, a VideoFrame made from a 2D canvas costs ~130ms at 1080p (the picture is read
// back every time); one made from a WebGL canvas costs a few. So the picture is composed
// with WebGL, and 2D is only used to paint captions, which are uploaded when they change.

const VERTEX = `#version 300 es
uniform vec4 rect;
uniform mat2 turn;
out vec2 uv;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uv = turn * (corner - 0.5) + 0.5;
  vec2 p = rect.xy + corner * rect.zw;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D picture;
uniform float shade;
in vec2 uv;
out vec4 color;
void main() {
  color = shade > 0.0 ? vec4(0.0, 0.0, 0.0, shade) : texture(picture, uv);
}`;

const WHOLE = [1, 0, 0, 1];

/** Column-major matrix taking a corner of the shown picture to its place in the stored one. */
function turnMatrix(rotation, flip) {
  const [a, b, c, d] = {
    90: [0, -1, 1, 0],
    180: [-1, 0, 0, -1],
    270: [0, 1, -1, 0],
  }[rotation] || WHOLE;
  return flip ? [-a, -b, c, d] : [a, b, c, d];
}

function canvasOf(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

const release = (canvas) => { canvas.width = canvas.height = 0; };

function createGpu(width, height, matte) {
  const canvas = canvasOf(width, height);
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  if (!gl) return null;

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const rect = gl.getUniformLocation(program, "rect");
  const turn = gl.getUniformLocation(program, "turn");
  const shade = gl.getUniformLocation(program, "shade");

  const texture = () => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  };
  const video = texture();
  const overlay = texture();
  const layer = canvasOf(width, height);
  const layerCtx = layer.getContext("2d");
  let painted = null;

  const upload = (tex, image) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  };
  const quad = (box, matrix, darkness) => {
    gl.uniform4fv(rect, box);
    gl.uniformMatrix2fv(turn, false, matrix);
    gl.uniform1f(shade, darkness);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const [r, g, b] = [1, 3, 5].map((at) => parseInt(matte.slice(at, at + 2), 16) / 255);
  gl.clearColor(r, g, b, 1);
  gl.viewport(0, 0, width, height);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  return {
    canvas,
    compose({ picture, dest, fade = 0, overlayKey = null, paint = null }) {
      if (gl.isContextLost()) throw new Error("video-gpu-lost");
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (picture) {
        const { image, rotation, flip, release: done } = picture.texture();
        try {
          upload(video, image);
        } finally {
          done?.();
        }
        quad(
          [dest.x / width, dest.y / height, dest.w / width, dest.h / height],
          turnMatrix(rotation, flip),
          0,
        );
      }
      if (fade > 0) quad([0, 0, 1, 1], WHOLE, fade);
      if (paint && overlayKey !== "none") {
        if (overlayKey !== painted) {
          layerCtx.clearRect(0, 0, width, height);
          paint(layerCtx);
          upload(overlay, layer);
          painted = overlayKey;
        }
        gl.bindTexture(gl.TEXTURE_2D, overlay);
        quad([0, 0, 1, 1], WHOLE, 0);
      }
    },
    healthy: () => gl.getError() === gl.NO_ERROR,
    close() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      release(canvas);
      release(layer);
    },
  };
}

function createFlat(width, height, matte) {
  const canvas = canvasOf(width, height);
  // Opaque: WebKit hands an opaque canvas to the encoder far faster.
  const ctx = canvas.getContext("2d", { alpha: false });
  return {
    canvas,
    compose({ picture, dest, fade = 0, paint = null }) {
      ctx.fillStyle = matte;
      ctx.fillRect(0, 0, width, height);
      picture?.draw(ctx, dest.x, dest.y, dest.w, dest.h);
      if (fade > 0) {
        ctx.fillStyle = `rgba(0,0,0,${fade.toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);
      }
      paint?.(ctx);
    },
    close: () => release(canvas),
  };
}

/**
 * compose() takes { picture, dest, fade, overlayKey, paint } and returns the canvas to encode.
 * `picture` offers draw(ctx, x, y, w, h) and texture() -> { image, rotation, flip, release }.
 * `paint(ctx)` is repeated only when `overlayKey` changes; "none" means nothing to paint.
 * The canvas must be encoded before anything else is awaited.
 */
export function createCompositor(width, height, matte) {
  let active = null;
  try { active = createGpu(width, height, matte); } catch (error) { console.warn("WebGL unavailable:", error); }
  let trusted = !active;
  active ||= createFlat(width, height, matte);

  return {
    compose(layers) {
      if (!trusted) {
        // The first frame shows whether this browser accepts these pictures as textures.
        trusted = true;
        try {
          active.compose(layers);
          if (!active.healthy()) throw new Error("webgl-upload-failed");
          return active.canvas;
        } catch (error) {
          console.warn("WebGL cannot take these frames, drawing in 2D:", error);
          active.close();
          active = createFlat(width, height, matte);
        }
      }
      active.compose(layers);
      return active.canvas;
    },
    close: () => active.close(),
  };
}
