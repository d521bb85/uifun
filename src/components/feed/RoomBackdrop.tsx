import { useEffect, useRef, useState } from "react";
import {
  type CornerSide,
  disposeRoomWebGL,
  drawRoomFrame,
  initRoomWebGL,
} from "./roomBackdropShader";

export interface RoomBackdropProps {
  active?: boolean;
  cornerSide?: CornerSide;
}

function readIsDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const scheme = document.documentElement.dataset.colorScheme;
  if (scheme === "dark") return true;
  if (scheme === "light") return false;
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

function matchesMedia(query: string): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches
  );
}

export function computeRelativeParallax(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
  origin: { x: number; y: number } | null,
): { origin: { x: number; y: number }; x: number; y: number } {
  const normX = clientX / Math.max(viewportWidth, 1);
  const normY = clientY / Math.max(viewportHeight, 1);

  if (origin === null) {
    return {
      origin: { x: normX, y: normY },
      x: 0,
      y: 0,
    };
  }

  const dx = Math.max(-1, Math.min(1, (normX - origin.x) * 2));
  const dy = Math.max(-1, Math.min(1, (normY - origin.y) * 2));
  return { origin, x: dx, y: dy };
}

export function RoomBackdrop({ active = true, cornerSide = "left" }: RoomBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [webglReady, setWebglReady] = useState(false);

  const activeRef = useRef(active);
  activeRef.current = active;
  const cornerSideRef = useRef(cornerSide);
  cornerSideRef.current = cornerSide;

  const syncPropsRef = useRef<((nextActive: boolean, nextCornerSide: CornerSide) => void) | null>(
    null,
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let glState = initRoomWebGL(canvas);
    if (!glState) {
      setWebglReady(false);
      return;
    }

    let rafId: number | null = null;
    let lastTimestamp: number | null = null;
    let width = 1;
    let height = 1;
    let currentX = 0;
    let currentY = 0;
    let targetX = 0;
    let targetY = 0;
    let pointerOrigin: { x: number; y: number } | null = null;
    let targetTheme = readIsDarkTheme() ? 1 : 0;
    let currentTheme = targetTheme;
    let hasPainted = false;

    const isMotionAllowed = () =>
      !matchesMedia("(prefers-reduced-motion: reduce)") && !matchesMedia("(pointer: coarse)");

    const syncCanvasSize = (): boolean => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = Math.max(1, Math.round(rect.width * dpr));
      const nextHeight = Math.max(1, Math.round(rect.height * dpr));
      if (nextWidth === width && nextHeight === height && canvas.width === width) {
        return false;
      }
      width = nextWidth;
      height = nextHeight;
      canvas.width = width;
      canvas.height = height;
      return true;
    };

    const paint = () => {
      if (!glState) return;
      drawRoomFrame(
        glState,
        width,
        height,
        currentX,
        currentY,
        currentTheme,
        cornerSideRef.current,
      );
      if (!hasPainted) {
        hasPainted = true;
        setWebglReady(true);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTimestamp = null;
    };

    const tick = (timestamp: number) => {
      rafId = null;
      if (!glState || !activeRef.current) {
        lastTimestamp = null;
        return;
      }

      const dt =
        lastTimestamp === null ? 1 / 60 : Math.min((timestamp - lastTimestamp) / 1000, 0.1);
      lastTimestamp = timestamp;

      const motionAllowed = isMotionAllowed();
      if (!motionAllowed) {
        targetX = 0;
        targetY = 0;
      }

      const parallaxAlpha = motionAllowed ? 1 - Math.exp(-dt * 5.2) : 1;
      const themeAlpha = matchesMedia("(prefers-reduced-motion: reduce)")
        ? 1
        : 1 - Math.exp(-dt * 12);

      currentX += (targetX - currentX) * parallaxAlpha;
      currentY += (targetY - currentY) * parallaxAlpha;
      currentTheme += (targetTheme - currentTheme) * themeAlpha;

      const settledX = Math.abs(targetX - currentX) < 1e-4;
      const settledY = Math.abs(targetY - currentY) < 1e-4;
      const settledTheme = Math.abs(targetTheme - currentTheme) < 1e-3;

      if (settledX) currentX = targetX;
      if (settledY) currentY = targetY;
      if (settledTheme) currentTheme = targetTheme;

      paint();

      if (!settledX || !settledY || !settledTheme) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastTimestamp = null;
      }
    };

    const scheduleRender = () => {
      if (!glState || !activeRef.current) return;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    syncPropsRef.current = (nextActive, nextCornerSide) => {
      activeRef.current = nextActive;
      cornerSideRef.current = nextCornerSide;
      if (!nextActive) {
        pointerOrigin = null;
        targetX = 0;
        targetY = 0;
        stopLoop();
        return;
      }
      syncCanvasSize();
      scheduleRender();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!activeRef.current || !isMotionAllowed() || event.pointerType === "touch") return;
      const next = computeRelativeParallax(
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight,
        pointerOrigin,
      );
      pointerOrigin = next.origin;
      targetX = next.x;
      targetY = next.y;
      scheduleRender();
    };

    const resetParallax = () => {
      pointerOrigin = null;
      if (targetX === 0 && targetY === 0) return;
      targetX = 0;
      targetY = 0;
      scheduleRender();
    };

    const onThemeChange = () => {
      const nextTheme = readIsDarkTheme() ? 1 : 0;
      if (nextTheme === targetTheme) return;
      targetTheme = nextTheme;
      if (activeRef.current) {
        scheduleRender();
      } else {
        currentTheme = nextTheme;
        paint();
      }
    };

    const onMotionPreferenceChange = () => {
      if (!isMotionAllowed()) {
        resetParallax();
      }
    };

    const onResize = () => {
      if (syncCanvasSize()) {
        paint();
      }
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      stopLoop();
      glState = null;
      setWebglReady(false);
    };

    const onContextRestored = () => {
      hasPainted = false;
      glState = initRoomWebGL(canvas);
      if (glState) {
        syncCanvasSize();
        paint();
      }
    };

    syncCanvasSize();
    paint();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    resizeObserver?.observe(canvas);
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", resetParallax, { passive: true });
    window.addEventListener("blur", resetParallax, { passive: true });

    const colorSchemeMedia =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const reducedMotionMedia =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    colorSchemeMedia?.addEventListener("change", onThemeChange);
    reducedMotionMedia?.addEventListener("change", onMotionPreferenceChange);

    const themeObserver = new MutationObserver(onThemeChange);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-color-scheme"],
    });

    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    return () => {
      syncPropsRef.current = null;
      stopLoop();
      resizeObserver?.disconnect();
      themeObserver.disconnect();
      colorSchemeMedia?.removeEventListener("change", onThemeChange);
      reducedMotionMedia?.removeEventListener("change", onMotionPreferenceChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", resetParallax);
      window.removeEventListener("blur", resetParallax);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (glState) {
        disposeRoomWebGL(glState);
        glState = null;
      }
    };
  }, []);

  useEffect(() => {
    syncPropsRef.current?.(active, cornerSide);
  }, [active, cornerSide]);

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
      {!webglReady && (
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 46% 38% at 50% 44%, rgba(255, 140, 66, 0.08), transparent 72%)",
          }}
        />
      )}
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
        style={{ opacity: webglReady ? 1 : 0 }}
      />
    </div>
  );
}
