export type CornerSide = "left" | "right";

export interface RoomCamera {
  pos: readonly [number, number, number];
  forward: readonly [number, number, number];
  right: readonly [number, number, number];
  up: readonly [number, number, number];
  focal: number;
  lensShiftY: number;
  glowCenter: readonly [number, number];
}

// Corner lives at origin (0, 0, 0). Interior faces are:
// - Wall A (broad main wall behind links): z = 0, x >= 0, y >= 0
// - Wall B (foreshortened side wall):      x = 0, z >= 0, y >= 0
// - Floor:                                 y = 0, x >= 0, z >= 0
const BASE_YAW_RAD = 0.42; // ~24 deg into the corner
const CORNER_DEPTH = 6.2;
const BASE_CAM_HEIGHT = 2.32;
const BASE_LENS_SHIFT_Y = -0.17;
const PARALLAX_X_STRAFE = 0.3;
const PARALLAX_X_FORWARD_ARC = 0.32;
const PARALLAX_Y_FORWARD = 0.44;
const PARALLAX_Y_HEIGHT = 0.14;
const PARALLAX_YAW_TURN = 0.075; // ~4.3 deg head turn left/right
const PARALLAX_PITCH_TILT = 0.055; // ~3.1 deg head tilt up/down

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Computes a perspective camera standing inside the first octant
 * (x > 0, y > 0, z > 0), looking into the corner at (0, 0, 0).
 * At rest (parallax = 0), vertical world lines stay strictly vertical via
 * vertical lens shift. Pointer motion drives multi-axis head turn (yaw/pitch)
 * coupled with subtle forward/back and lateral steps.
 */
export function computeRoomCamera(
  aspect: number,
  parallaxX: number,
  parallaxY: number,
  cornerSide: CornerSide = "left",
): RoomCamera {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.2 ? aspect : 16 / 9;
  const px = clamp(parallaxX, -1, 1);
  const py = clamp(parallaxY, -1, 1);

  // Mirror horizontal parallax when rendering the right-hand corner variant.
  const signedPx = cornerSide === "right" ? -px : px;

  // Responsive focal length & corner framing so portrait phones and ultrawide
  // monitors both show all 3 interior faces while keeping the vertical corner
  // rib clear of the centered link list.
  const wideFactor = clamp((safeAspect - 0.5) / 0.85, 0, 1);
  const focal = 1.48 + (1.95 - 1.48) * wideFactor;
  const targetCornerNdcX = -0.58 + (-0.48 - -0.58) * wideFactor;

  const baseForwardX = -Math.sin(BASE_YAW_RAD);
  const baseForwardZ = -Math.cos(BASE_YAW_RAD);
  const baseRightX = Math.cos(BASE_YAW_RAD);
  const baseRightZ = -Math.sin(BASE_YAW_RAD);

  const cornerPx = targetCornerNdcX * safeAspect;
  const cornerVx = (cornerPx / focal) * CORNER_DEPTH;

  // Place base camera so origin (0, 0, 0) projects cleanly to targetCornerNdcX.
  const baseCamX = -CORNER_DEPTH * baseForwardX - cornerVx * baseRightX;
  const baseCamZ = -CORNER_DEPTH * baseForwardZ - cornerVx * baseRightZ;

  // Multi-axis head rotation: yaw left/right with X, pitch up/down with Y.
  const yaw = BASE_YAW_RAD - signedPx * PARALLAX_YAW_TURN;
  const pitch = -py * PARALLAX_PITCH_TILT;
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);

  const hForwardX = -Math.sin(yaw);
  const hForwardZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  const forwardX = hForwardX * cosPitch;
  const forwardY = sinPitch;
  const forwardZ = hForwardZ * cosPitch;

  const upX = -hForwardX * sinPitch;
  const upY = cosPitch;
  const upZ = -hForwardZ * sinPitch;

  // Coupled spatial step:
  // - X: gentle lateral shift + subtle forward lean as you glance left/right
  // - Y: step forward when looking up (py < 0), step back when looking down (py > 0)
  const forwardStep = px * px * PARALLAX_X_FORWARD_ARC - py * PARALLAX_Y_FORWARD;
  const lateralStep = signedPx * PARALLAX_X_STRAFE;

  const camX = Math.max(0.6, baseCamX + baseRightX * lateralStep + baseForwardX * forwardStep);
  const camZ = Math.max(0.6, baseCamZ + baseRightZ * lateralStep + baseForwardZ * forwardStep);
  const camY = Math.max(0.6, BASE_CAM_HEIGHT - py * PARALLAX_Y_HEIGHT);

  // Links sit at translateY(-6vh) -> 56% up from bottom in WebGL UV coordinates.
  // Subtle shift anchors the glow in depth behind the links as the head turns.
  const glowCenterX = 0.5 - px * 0.02;
  const glowCenterY = 0.56 + py * 0.015;

  return {
    pos: [camX, camY, camZ],
    forward: [forwardX, forwardY, forwardZ],
    right: [rightX, 0, rightZ],
    up: [upX, upY, upZ],
    focal,
    lensShiftY: BASE_LENS_SHIFT_Y,
    glowCenter: [glowCenterX, glowCenterY],
  };
}

export const VERTEX_SHADER_WEBGL2 = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const VERTEX_SHADER_WEBGL1 = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAGMENT_BODY = `
precision highp float;

uniform vec2 uResolution;
uniform vec3 uCamPos;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uFocal;
uniform float uLensShiftY;
uniform vec2 uGlowCenter;
uniform float uTheme; // 0.0 = light (#fafafa), 1.0 = dark (#000000)
uniform float uMirrorX; // 1.0 = corner left, -1.0 = corner right

float gridLine1D(float coord, float df, float cellSize, float widthPx) {
  float scaled = coord / cellSize;
  float w = df / cellSize;
  float dist = abs(fract(scaled - 0.5) - 0.5);
  float aa = 1.0 - smoothstep(w * (widthPx * 0.5), w * (widthPx * 0.5 + 1.25), dist);
  float moireFade = 1.0 - smoothstep(0.18, 0.44, w);
  return aa * moireFade;
}

float seamLine1D(float coord, float df, float widthPx) {
  return 1.0 - smoothstep(df * (widthPx * 0.5), df * (widthPx * 0.5 + 1.35), abs(coord));
}

// Interleaved gradient noise for invisible anti-banding dithering.
float interleavedGradientNoise(vec2 pixel) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixel, magic.xy)));
}

vec4 renderRoom(vec2 fragCoord) {
  vec2 uv = fragCoord / uResolution;
  float aspect = uResolution.x / max(uResolution.y, 1.0);

  vec2 ndc = uv * 2.0 - 1.0;
  vec2 p = vec2(ndc.x * aspect * uMirrorX, ndc.y);

  vec3 rayDir = normalize(
    uCamRight * p.x +
    uCamUp * (p.y + uLensShiftY) +
    uCamForward * uFocal
  );

  // Intersect camera ray with the 3 interior faces meeting at (0, 0, 0).
  float tFloor = rayDir.y < -1e-5 ? -uCamPos.y / rayDir.y : 1e9;
  float tWallA = rayDir.z < -1e-5 ? -uCamPos.z / rayDir.z : 1e9;
  float tWallB = rayDir.x < -1e-5 ? -uCamPos.x / rayDir.x : 1e9;

  float t = min(tFloor, min(tWallA, tWallB));

  // Page backgrounds matching styles.css (--page).
  vec3 bgLight = vec3(0.9804, 0.9804, 0.9804); // #fafafa
  vec3 bgDark = vec3(0.0, 0.0, 0.0);           // #000000
  vec3 bg = mix(bgLight, bgDark, uTheme);

  // Ultra-delicate warm peach-orange ambient glow behind centered links (~#ff8c42).
  vec2 glowDelta = (uv - uGlowCenter) * vec2(max(aspect * 0.78, 0.78), 1.0);
  float glowDistSq = dot(glowDelta, glowDelta);
  float glowWide = exp(-glowDistSq * 4.4);
  float glowCore = exp(-glowDistSq * 13.5);
  float glow = glowWide * 0.74 + glowCore * 0.26;

  vec3 peachDark = vec3(1.0, 0.549, 0.259);  // #ff8c42
  vec3 peachLight = vec3(1.0, 0.57, 0.28);

  vec3 darkBase = bgDark + peachDark * (glow * 0.085);
  vec3 lightBase = mix(bgLight, peachLight, glow * 0.125);
  vec3 color = mix(lightBase, darkBase, uTheme);

  if (t < 1e8) {
    vec3 hit = uCamPos + rayDir * t;
    // Compute derivatives on continuous 3D hit position before face branching
    // to prevent any fwidth discontinuities along the 3 corner seams.
    vec3 fw = max(fwidth(hit), vec3(1e-4));

    float cellSize = 0.95;
    float grid = 0.0;
    float seam = 0.0;

    if (t == tFloor) {
      float gx = gridLine1D(hit.x, fw.x, cellSize, 0.9);
      float gz = gridLine1D(hit.z, fw.z, cellSize, 0.9);
      grid = max(gx, gz);
      float sx = seamLine1D(hit.x, fw.x, 1.25);
      float sz = seamLine1D(hit.z, fw.z, 1.25);
      seam = max(sx, sz);
    } else if (t == tWallA) {
      float gx = gridLine1D(hit.x, fw.x, cellSize, 0.9);
      float gy = gridLine1D(hit.y, fw.y, cellSize, 0.9);
      grid = max(gx, gy);
      float sx = seamLine1D(hit.x, fw.x, 1.25);
      float sy = seamLine1D(hit.y, fw.y, 1.25);
      seam = max(sx, sy);
    } else {
      float gz = gridLine1D(hit.z, fw.z, cellSize, 0.9);
      float gy = gridLine1D(hit.y, fw.y, cellSize, 0.9);
      grid = max(gz, gy);
      float sz = seamLine1D(hit.z, fw.z, 1.25);
      float sy = seamLine1D(hit.y, fw.y, 1.25);
      seam = max(sz, sy);
    }

    // Soft depth attenuation from the room corner + graceful fade toward viewport edges.
    float cornerDist = length(hit);
    float depthFade = exp(-cornerDist * 0.088);
    vec2 edge = abs(ndc);
    float edgeFade =
      (1.0 - smoothstep(0.58, 1.02, edge.x)) *
      (1.0 - smoothstep(0.58, 1.02, edge.y));
    float visibility = depthFade * (0.18 + 0.82 * edgeFade);

    // Separate subtle calibration for light and dark themes.
    float gridAlpha = mix(0.052, 0.068, uTheme);
    float seamAlpha = mix(0.118, 0.148, uTheme);

    // Slight warm brightness lift for lines passing through the central glow.
    float glowLift = 1.0 + glow * mix(0.42, 0.55, uTheme);
    float lineStrength = max(grid * gridAlpha, seam * seamAlpha) * visibility * glowLift;

    vec3 monoLine = mix(vec3(0.09, 0.09, 0.09), vec3(1.0, 1.0, 1.0), uTheme);
    vec3 warmLine = mix(vec3(0.80, 0.38, 0.14), peachDark, uTheme);
    vec3 lineColor = mix(monoLine, warmLine, glow * mix(0.65, 0.72, uTheme));

    color = mix(color, lineColor, clamp(lineStrength, 0.0, 1.0));
  }

  // Subtle triangular-like dither to remove 8-bit banding on dark gradients.
  float dither = (interleavedGradientNoise(fragCoord) - 0.5) / 255.0;
  color = clamp(color + dither, 0.0, 1.0);

  return vec4(color, 1.0);
}
`;

export const FRAGMENT_SHADER_WEBGL2 = `#version 300 es
${FRAGMENT_BODY}
out vec4 fragColor;
void main() {
  fragColor = renderRoom(gl_FragCoord.xy);
}
`;

export const FRAGMENT_SHADER_WEBGL1 = `#extension GL_OES_standard_derivatives : enable
${FRAGMENT_BODY}
void main() {
  gl_FragColor = renderRoom(gl_FragCoord.xy);
}
`;

export type GLContext = WebGL2RenderingContext | WebGLRenderingContext;

export interface RoomGLState {
  gl: GLContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  positionLocation: number;
  uniforms: {
    resolution: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camForward: WebGLUniformLocation | null;
    camRight: WebGLUniformLocation | null;
    camUp: WebGLUniformLocation | null;
    focal: WebGLUniformLocation | null;
    lensShiftY: WebGLUniformLocation | null;
    glowCenter: WebGLUniformLocation | null;
    theme: WebGLUniformLocation | null;
    mirrorX: WebGLUniformLocation | null;
  };
}

function compileShader(gl: GLContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function initRoomWebGL(canvas: HTMLCanvasElement): RoomGLState | null {
  const contextOptions: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  };

  let gl: GLContext | null = canvas.getContext("webgl2", contextOptions);
  let isWebGL2 = Boolean(gl);

  if (!gl) {
    const gl1 = canvas.getContext("webgl", contextOptions);
    if (!gl1?.getExtension("OES_standard_derivatives")) {
      return null;
    }
    gl = gl1;
    isWebGL2 = false;
  }

  const vertexShader = compileShader(
    gl,
    gl.VERTEX_SHADER,
    isWebGL2 ? VERTEX_SHADER_WEBGL2 : VERTEX_SHADER_WEBGL1,
  );
  const fragmentShader = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    isWebGL2 ? FRAGMENT_SHADER_WEBGL2 : FRAGMENT_SHADER_WEBGL1,
  );

  if (!vertexShader || !fragmentShader) {
    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }

  // Fullscreen oversized triangle covering [-1, 1] clip space with a single draw call.
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const positionLocation = gl.getAttribLocation(program, "aPosition");
  if (positionLocation < 0) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    return null;
  }

  return {
    gl,
    program,
    buffer,
    positionLocation,
    uniforms: {
      resolution: gl.getUniformLocation(program, "uResolution"),
      camPos: gl.getUniformLocation(program, "uCamPos"),
      camForward: gl.getUniformLocation(program, "uCamForward"),
      camRight: gl.getUniformLocation(program, "uCamRight"),
      camUp: gl.getUniformLocation(program, "uCamUp"),
      focal: gl.getUniformLocation(program, "uFocal"),
      lensShiftY: gl.getUniformLocation(program, "uLensShiftY"),
      glowCenter: gl.getUniformLocation(program, "uGlowCenter"),
      theme: gl.getUniformLocation(program, "uTheme"),
      mirrorX: gl.getUniformLocation(program, "uMirrorX"),
    },
  };
}

export function drawRoomFrame(
  state: RoomGLState,
  width: number,
  height: number,
  parallaxX: number,
  parallaxY: number,
  theme: number,
  cornerSide: CornerSide,
): void {
  const { gl, program, buffer, positionLocation, uniforms } = state;
  if (gl.isContextLost()) return;

  gl.viewport(0, 0, width, height);
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGLRenderingContext.useProgram is not a React hook
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(positionLocation);
  gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

  const camera = computeRoomCamera(width / height, parallaxX, parallaxY, cornerSide);

  gl.uniform2f(uniforms.resolution, width, height);
  gl.uniform3f(uniforms.camPos, camera.pos[0], camera.pos[1], camera.pos[2]);
  gl.uniform3f(uniforms.camForward, camera.forward[0], camera.forward[1], camera.forward[2]);
  gl.uniform3f(uniforms.camRight, camera.right[0], camera.right[1], camera.right[2]);
  gl.uniform3f(uniforms.camUp, camera.up[0], camera.up[1], camera.up[2]);
  gl.uniform1f(uniforms.focal, camera.focal);
  gl.uniform1f(uniforms.lensShiftY, camera.lensShiftY);
  gl.uniform2f(uniforms.glowCenter, camera.glowCenter[0], camera.glowCenter[1]);
  gl.uniform1f(uniforms.theme, theme);
  gl.uniform1f(uniforms.mirrorX, cornerSide === "right" ? -1 : 1);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export function disposeRoomWebGL(state: RoomGLState): void {
  const { gl, buffer, program } = state;
  if (!gl.isContextLost()) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  }
}
