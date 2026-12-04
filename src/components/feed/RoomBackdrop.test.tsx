import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeRelativeParallax, RoomBackdrop } from "./RoomBackdrop";
import { computeRoomCamera } from "./roomBackdropShader";

function dot(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function projectOriginNdcX(aspect: number, cornerSide: "left" | "right"): number {
  const cam = computeRoomCamera(aspect, 0, 0, cornerSide);
  const toOriginX = -cam.pos[0];
  const toOriginZ = -cam.pos[2];
  const vx = toOriginX * cam.right[0] + toOriginZ * cam.right[2];
  const vz = toOriginX * cam.forward[0] + toOriginZ * cam.forward[2];
  const px = (cam.focal * vx) / vz;
  const mirror = cornerSide === "right" ? -1 : 1;
  return (px / aspect) * mirror;
}

describe("computeRoomCamera", () => {
  it("stays strictly inside the room with an orthonormal basis across aspects and parallax", () => {
    const aspects = [0.46, 0.75, 1.0, 16 / 10, 16 / 9, 21 / 9];
    const inputs: readonly [number, number][] = [
      [0, 0],
      [-1, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
    ];

    for (const aspect of aspects) {
      for (const [px, py] of inputs) {
        for (const side of ["left", "right"] as const) {
          const cam = computeRoomCamera(aspect, px, py, side);
          expect(cam.pos[0]).toBeGreaterThan(0.5);
          expect(cam.pos[1]).toBeGreaterThan(0.5);
          expect(cam.pos[2]).toBeGreaterThan(0.5);

          expect(dot(cam.forward, cam.forward)).toBeCloseTo(1, 5);
          expect(dot(cam.right, cam.right)).toBeCloseTo(1, 5);
          expect(dot(cam.up, cam.up)).toBeCloseTo(1, 5);
          expect(dot(cam.forward, cam.right)).toBeCloseTo(0, 5);
          expect(dot(cam.forward, cam.up)).toBeCloseTo(0, 5);
          expect(dot(cam.right, cam.up)).toBeCloseTo(0, 5);

          if (py === 0) {
            expect(cam.forward[1]).toBeCloseTo(0, 6);
            expect(cam.up[1]).toBeCloseTo(1, 6);
          }
        }
      }
    }
  });

  it("places the vertical corner off-center so it stays clear of the centered links", () => {
    const desktopLeft = projectOriginNdcX(16 / 9, "left");
    expect(desktopLeft).toBeGreaterThan(-0.62);
    expect(desktopLeft).toBeLessThan(-0.42);

    const desktopRight = projectOriginNdcX(16 / 9, "right");
    expect(desktopRight).toBeCloseTo(-desktopLeft, 5);

    const mobileLeft = projectOriginNdcX(390 / 844, "left");
    expect(mobileLeft).toBeGreaterThan(-0.7);
    expect(mobileLeft).toBeLessThan(-0.48);
  });

  it("couples head turn and forward arc on horizontal input, and pitch + forward/back step on vertical input", () => {
    const neutral = computeRoomCamera(16 / 9, 0, 0, "left");
    const lookRight = computeRoomCamera(16 / 9, 1, 0, "left");
    const lookUp = computeRoomCamera(16 / 9, 0, -1, "left");
    const lookDown = computeRoomCamera(16 / 9, 0, 1, "left");

    // Horizontal: yaw turns right and camera steps slightly forward into the room.
    expect(lookRight.forward[0]).toBeGreaterThan(neutral.forward[0]);
    const forwardStepOnX = dot(
      [
        lookRight.pos[0] - neutral.pos[0],
        lookRight.pos[1] - neutral.pos[1],
        lookRight.pos[2] - neutral.pos[2],
      ],
      neutral.forward,
    );
    expect(forwardStepOnX).toBeGreaterThan(0.2);

    // Vertical: head tilts up/down AND steps forward (up) / back (down).
    expect(lookUp.forward[1]).toBeGreaterThan(0.03);
    expect(lookDown.forward[1]).toBeLessThan(-0.03);
    const forwardStepUp = dot(
      [lookUp.pos[0] - neutral.pos[0], 0, lookUp.pos[2] - neutral.pos[2]],
      neutral.forward,
    );
    const forwardStepDown = dot(
      [lookDown.pos[0] - neutral.pos[0], 0, lookDown.pos[2] - neutral.pos[2]],
      neutral.forward,
    );
    expect(forwardStepUp).toBeGreaterThan(0.3);
    expect(forwardStepDown).toBeLessThan(-0.3);
  });
});

describe("computeRelativeParallax", () => {
  it("anchors at the initial pointer position without jumping even near a screen edge", () => {
    const first = computeRelativeParallax(1380, 50, 1440, 900, null);
    expect(first.x).toBe(0);
    expect(first.y).toBe(0);

    // Small move left & down from that edge starts smoothly from 0.
    const second = computeRelativeParallax(1308, 95, 1440, 900, first.origin);
    expect(second.x).toBeCloseTo(-0.1, 4);
    expect(second.y).toBeCloseTo(0.1, 4);

    // Large move clamps cleanly to [-1, 1].
    const farLeft = computeRelativeParallax(100, 880, 1440, 900, first.origin);
    expect(farLeft.x).toBe(-1);
    expect(farLeft.y).toBe(1);
  });
});

describe("RoomBackdrop SSR", () => {
  it("renders decorative aria-hidden canvas cleanly on the server", () => {
    const html = renderToString(<RoomBackdrop active cornerSide="left" />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("<canvas");
  });
});
