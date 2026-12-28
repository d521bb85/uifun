"use client";

import {
  createSliderController,
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
  SliderValue,
  type SliderValueChangeDetails,
  type SliderValueCommitDetails,
} from "@ui-sdk/react/slider";
import {
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useStageActive } from "@/components/stage/StageContext";
import { cn } from "@/lib/cn";
import {
  createInitialSimState,
  getHeadHitArea,
  isPointOnHead,
  stepSimState,
} from "./botanyPhysics";
import { clamp } from "./colorAndCurves";
import { renderSunflowerFrame } from "./renderFrame";
import { releaseLeafSpriteCache } from "./sunflowerPainter";
import {
  BLEED_X,
  BLEED_Y,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  CARD_HEIGHT,
  CARD_WIDTH,
  HEAD_CARD_Y_MAX,
  HEAD_CARD_Y_MIN,
  type HeadPose,
  type Point2D,
  type SunflowerSimState,
  TRACK_HEIGHT,
} from "./types";

export interface SunflowerFaderProps {
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number, details: SliderValueChangeDetails) => void;
  onValueCommit?: (value: number, details: SliderValueCommitDetails) => void;
  label?: string;
  name?: string;
  form?: string;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
}

const formatPercent = (v: number) => `${Math.round(v)}%`;

export function computeVerticalSliderValue(
  trackTop: number,
  trackHeight: number,
  clientY: number,
  grabOffsetY = 0,
): number {
  if (!Number.isFinite(trackHeight) || trackHeight <= 0) return 0;
  const effectiveY = clientY - grabOffsetY;
  const trackBottom = trackTop + trackHeight;
  return Math.round(clamp((trackBottom - effectiveY) / trackHeight, 0, 1) * 100);
}

interface Gesture {
  pointerId: number;
  source: "touch" | "pen" | "mouse";
  origin: Point2D;
  grabOffset: Point2D;
  moved: boolean;
  thumb: { start: number; last: number; committed: boolean } | null;
}

function toCanvasPoint(event: globalThis.PointerEvent, rect: DOMRect): Point2D {
  return {
    x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
    y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
  };
}

// The SDK positions the thumb at the accepted value. Its hit area follows the painted flower
// even during a track glide or elastic pull. Percentages keep it aligned on small cards.
function headTransform(head: HeadPose): string {
  const { rx, ry } = getHeadHitArea(head);
  const dx = ((head.center.x - CANVAS_WIDTH / 2) / CARD_WIDTH) * 100;
  const dy = ((head.center.y - BLEED_Y - HEAD_CARD_Y_MIN) / TRACK_HEIGHT) * 100;
  return `translate(${dx.toFixed(1)}%, calc(var(--slider-thumb-position) + ${dy.toFixed(1)}%)) scale(${((2 * rx) / CARD_WIDTH).toFixed(3)}, ${((2 * ry) / TRACK_HEIGHT).toFixed(3)})`;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
const DRAG_ACTIVATION_PX = 6;
const WHEEL_COMMIT_DELAY_MS = 160;

const CARD_FRAME_STYLE: CSSProperties = {
  width: `min(${CARD_WIDTH}px, max(120px, calc((100dvh - 132px) * ${CARD_WIDTH / CARD_HEIGHT})), calc(100vw - 104px))`,
  aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}`,
};

const CANVAS_BLEED_STYLE: CSSProperties = {
  left: `${(-BLEED_X / CARD_WIDTH) * 100}%`,
  top: `${(-BLEED_Y / CARD_HEIGHT) * 100}%`,
  width: `${(CANVAS_WIDTH / CARD_WIDTH) * 100}%`,
  height: `${(CANVAS_HEIGHT / CARD_HEIGHT) * 100}%`,
};

const SLIDER_TRACK_BOUNDS_STYLE: CSSProperties = {
  top: `${(HEAD_CARD_Y_MAX / CARD_HEIGHT) * 100}%`,
  bottom: `${((CARD_HEIGHT - HEAD_CARD_Y_MIN) / CARD_HEIGHT) * 100}%`,
};

type ScaleTickTier = "anchor" | "major" | "minor";

const SCALE_TICKS: readonly { value: number; tier: ScaleTickTier }[] = Array.from(
  { length: 21 },
  (_, index) => {
    const value = index * 5;
    const tier: ScaleTickTier =
      value === 0 || value === 50 || value === 100
        ? "anchor"
        : value % 10 === 0
          ? "major"
          : "minor";
    return { value, tier };
  },
);

export function SunflowerFader({
  value,
  defaultValue = 75,
  onValueChange,
  onValueCommit,
  label = "Sunflower bloom",
  name,
  form,
  disabled,
  readOnly,
  className,
}: SunflowerFaderProps) {
  const isControlled = value !== undefined;
  const controlledValue = isControlled ? clamp(value, 0, 100) : undefined;
  const [initialValue] = useState(() => clamp(isControlled ? value : defaultValue, 0, 100));

  const [controller] = useState(() => createSliderController<number>());
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
  );
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );

  const stageActive = useStageActive();
  const visible = stageActive && pageVisible;
  const animateLoop = visible && !reducedMotion;

  const frameRef = useRef<HTMLDivElement | null>(null);
  const controlRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const canvasRectRef = useRef<DOMRect | null>(null);
  const trackRectRef = useRef<DOMRect | null>(null);

  const simRef = useRef<SunflowerSimState | null>(null);
  if (!simRef.current) {
    simRef.current = createInitialSimState(initialValue);
  }
  const initialSim = simRef.current;
  const [initialTransform] = useState(() => headTransform(initialSim.head));

  const isControlledRef = useRef(isControlled);
  isControlledRef.current = isControlled;

  const targetValueRef = useRef(initialValue);
  if (controlledValue !== undefined) {
    targetValueRef.current = controlledValue;
  }

  const staticFrameRef = useRef(false);
  staticFrameRef.current = visible && reducedMotion;

  const onValueCommitRef = useRef(onValueCommit);
  onValueCommitRef.current = onValueCommit;

  const pointerCanvasRef = useRef<Point2D | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const correctingDragRef = useRef(false);
  const wheelAccumRef = useRef(0);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const pendingWheelValueRef = useRef<number | null>(null);
  const lastModalityRef = useRef<"keyboard" | "pointer">("pointer");
  const lastTransformRef = useRef(initialTransform);

  const paintCanvas = useCallback((sim: SunflowerSimState) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(CANVAS_WIDTH * dpr);
    const targetH = Math.round(CANVAS_HEIGHT * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    let ctx = ctxRef.current;
    if (!ctx || ctx.canvas !== canvas) {
      ctx = canvas.getContext("2d");
      ctxRef.current = ctx;
    }
    if (!ctx) return;
    renderSunflowerFrame(ctx, sim, dpr);
    const transform = headTransform(sim.head);
    if (thumbRef.current && lastTransformRef.current !== transform) {
      thumbRef.current.style.transform = transform;
      lastTransformRef.current = transform;
    }
  }, []);

  const paintSettledValue = useCallback(
    (nextValue: number) => {
      const sim = simRef.current;
      if (!sim) return;
      stepSimState(sim, 0, {
        targetValue: nextValue,
        dragging: false,
        hoverHead: false,
        pointerCanvas: null,
        reducedMotion: true,
      });
      paintCanvas(sim);
    },
    [paintCanvas],
  );

  const finishWheel = useCallback(() => {
    if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
    wheelCommitTimerRef.current = null;
    wheelAccumRef.current = 0;
    const pending = pendingWheelValueRef.current;
    pendingWheelValueRef.current = null;
    if (pending !== null && controller.getValue() === pending) {
      onValueCommitRef.current?.(pending, { reason: "imperative", source: "mouse", thumb: 0 });
    }
  }, [controller]);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (MODIFIER_KEYS.has(event.key)) return;
      finishWheel();
      lastModalityRef.current = "keyboard";
    };
    const onWindowPointerDown = () => {
      finishWheel();
      lastModalityRef.current = "pointer";
    };
    const onWindowPointerMove = (event: globalThis.PointerEvent) => {
      const gesture = gestureRef.current;
      if (
        !gesture ||
        event.pointerId !== gesture.pointerId ||
        !controlRef.current?.hasAttribute("data-dragging")
      )
        return;
      const dx = event.clientX - gesture.origin.x;
      const dy = event.clientY - gesture.origin.y;
      const threshold = gesture.thumb ? 0 : DRAG_ACTIVATION_PX;
      if (dx * dx + dy * dy > threshold * threshold) {
        gesture.moved = true;
      }
      const rect = canvasRectRef.current ?? canvasRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      canvasRectRef.current = rect;
      pointerCanvasRef.current = toCanvasPoint(event, rect);

      // Subtract the grab offset before clamping. The SDK clamps the pointer to the track first.
      const thumb = gesture.thumb;
      if (thumb) {
        const track = trackRectRef.current ?? trackRef.current?.getBoundingClientRect();
        if (!track || track.height <= 0) return;
        trackRectRef.current = track;
        const expected = computeVerticalSliderValue(
          track.top,
          track.height,
          event.clientY,
          (gesture.grabOffset.y * track.height) / TRACK_HEIGHT,
        );
        if (expected === thumb.last) return;
        correctingDragRef.current = true;
        try {
          if (controller.setValue(expected, { reason: "drag", event })) thumb.last = expected;
        } finally {
          correctingDragRef.current = false;
        }
      }
    };
    const clearCachedRect = () => {
      canvasRectRef.current = null;
      trackRectRef.current = null;
    };
    const onWindowPointerEnd = (event: globalThis.PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const thumb = gesture.thumb;
      const canceled = event.type === "pointercancel";
      if (thumb && !canceled && thumb.last !== thumb.start) {
        queueMicrotask(() => {
          if (!thumb.committed) {
            onValueCommitRef.current?.(thumb.last, {
              reason: "drag",
              source: gesture.source,
              event,
              thumb: 0,
            });
          }
        });
      }
      gestureRef.current = null;
      const rect = canvasRectRef.current;
      clearCachedRect();
      pointerCanvasRef.current =
        !canceled && event.pointerType !== "touch" && rect && rect.width > 0 && rect.height > 0
          ? toCanvasPoint(event, rect)
          : null;
    };
    const onWindowBlur = () => {
      finishWheel();
      clearCachedRect();
      gestureRef.current = null;
      pointerCanvasRef.current = null;
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("resize", clearCachedRect, { passive: true });
    window.addEventListener("scroll", clearCachedRect, { passive: true, capture: true });
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("pointerdown", onWindowPointerDown, true);
      window.removeEventListener("pointermove", onWindowPointerMove, true);
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("resize", clearCachedRect);
      window.removeEventListener("scroll", clearCachedRect, true);
    };
  }, [controller, finishWheel]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncVisibility = () => {
      setPageVisible(document.visibilityState !== "hidden");
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  useEffect(() => {
    const sim = simRef.current;
    if (!sim || !animateLoop) return;

    paintCanvas(sim);
    let rafId = 0;
    let lastTime = performance.now();
    let activeUntil = 0;
    let nextAmbientFrame = lastTime;
    const ambientInterval = 1000 / 30;

    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      const gesture = gestureRef.current;
      const dragging = gesture?.moved === true;
      const pointerCanvas = pointerCanvasRef.current;
      const hoverHead =
        !dragging && !!pointerCanvas && isPointOnHead(pointerCanvas.x, pointerCanvas.y, sim.head);
      // A flower caught mid-glide should stay in the hand until the first movement.
      const targetValue = gesture?.thumb && !dragging ? sim.displayValue : targetValueRef.current;
      if (
        dragging !== sim.dragging ||
        targetValue !== sim.targetValue ||
        (!dragging && targetValue !== sim.displayValue) ||
        hoverHead !== sim.hoverHead ||
        ((dragging || hoverHead) && pointerCanvas !== sim.pointerCanvas)
      ) {
        activeUntil = now + 550;
      }

      if (now > activeUntil && !sim.insect.active) {
        if (now < nextAmbientFrame - 1) return;
        nextAmbientFrame = Math.max(
          nextAmbientFrame + ambientInterval,
          now + ambientInterval * 0.5,
        );
      } else {
        nextAmbientFrame = now + ambientInterval;
      }

      stepSimState(sim, (now - lastTime) / 1000, {
        targetValue,
        dragging,
        grabOffset: gesture?.grabOffset,
        hoverHead,
        pointerCanvas,
        reducedMotion: false,
      });
      lastTime = now;
      paintCanvas(sim);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [animateLoop, paintCanvas]);

  useEffect(() => {
    if (visible && reducedMotion) paintSettledValue(controlledValue ?? targetValueRef.current);
  }, [controlledValue, visible, reducedMotion, paintSettledValue]);

  useEffect(() => {
    if (visible && !disabled && !readOnly) return;
    gestureRef.current = null;
    pointerCanvasRef.current = null;
  }, [visible, disabled, readOnly]);

  // Release canvas GPU surfaces on unmount so mobile WebKit doesn't retain detached buffers.
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      ctxRef.current = null;
      if (simRef.current) {
        releaseLeafSpriteCache(simRef.current);
      }
    };
  }, []);

  // Native non-passive wheel listener so preventDefault stops page scroll only over the card.
  useEffect(() => {
    const frameEl = frameRef.current;
    if (!frameEl) return;

    const handleWheel = (event: WheelEvent) => {
      if (disabled || readOnly || controlRef.current?.hasAttribute("data-disabled")) return;
      if (event.ctrlKey || event.metaKey) return;
      if (Math.abs(event.deltaY) < 0.01 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (gestureRef.current) return;
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = window.setTimeout(finishWheel, WHEEL_COMMIT_DELAY_MS);

      const raw =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * 120
            : event.deltaY;
      wheelAccumRef.current += -raw * 0.03;

      const wholeSteps = Math.trunc(wheelAccumRef.current);
      if (wholeSteps === 0) return;
      wheelAccumRef.current -= wholeSteps;

      const current = controller.getValue();
      const next = clamp(current + wholeSteps, 0, 100);
      if (next === current) {
        wheelAccumRef.current = 0;
        return;
      }
      if (controller.setValue(next, { event })) pendingWheelValueRef.current = next;
    };

    frameEl.addEventListener("wheel", handleWheel, { passive: false });
    return () => frameEl.removeEventListener("wheel", handleWheel);
  }, [controller, disabled, readOnly, finishWheel]);

  const handleValueChange = useCallback(
    (next: number, details: SliderValueChangeDetails) => {
      if (!correctingDragRef.current && details.reason === "drag" && gestureRef.current?.thumb) {
        details.cancel();
        return;
      }
      onValueChange?.(next, details);
      if (details.canceled || isControlledRef.current) {
        return;
      }
      targetValueRef.current = next;
      if (staticFrameRef.current) {
        paintSettledValue(next);
      }
    },
    [onValueChange, paintSettledValue],
  );

  const handleValueCommit = useCallback(
    (committedValue: number, details: SliderValueCommitDetails) => {
      const gesture = gestureRef.current;
      if (gesture && (details.reason === "track-press" || details.reason === "drag")) {
        // The SDK can report controller-corrected drags as virtual track presses.
        if (gesture.thumb) {
          gesture.thumb.committed = true;
          onValueCommit?.(committedValue, { ...details, reason: "drag", source: gesture.source });
        } else {
          onValueCommit?.(committedValue, { ...details, source: gesture.source });
        }
        return;
      }
      onValueCommit?.(committedValue, details);
    },
    [onValueCommit],
  );

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" || disabled || readOnly || gestureRef.current) return;
    const rect = canvasRectRef.current ?? canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    canvasRectRef.current = rect;
    pointerCanvasRef.current = toCanvasPoint(event.nativeEvent, rect);
  };

  const handlePointerLeave = () => {
    if (!gestureRef.current) {
      pointerCanvasRef.current = null;
      canvasRectRef.current = null;
    }
  };

  const handleScaleTickClick = useCallback(
    (tickValue: number, event: MouseEvent<HTMLButtonElement>) => {
      if (disabled || readOnly || controlRef.current?.hasAttribute("data-disabled")) return;
      lastModalityRef.current = "pointer";
      setKeyboardFocus(false);
      const accepted = controller.setValue(tickValue, {
        reason: "track-press",
        event: event.nativeEvent,
      });
      if (accepted) {
        const nativeEvent = event.nativeEvent;
        const pointerType =
          typeof globalThis.PointerEvent === "function" &&
          nativeEvent instanceof globalThis.PointerEvent
            ? nativeEvent.pointerType
            : "mouse";
        const source = pointerType === "touch" ? "touch" : pointerType === "pen" ? "pen" : "mouse";
        onValueCommitRef.current?.(tickValue, {
          reason: "track-press",
          source,
          thumb: 0,
        });
      }
    },
    [controller, disabled, readOnly],
  );

  return (
    <Slider<number>
      orientation="vertical"
      min={0}
      max={100}
      step={1}
      largeStep={10}
      value={controlledValue}
      defaultValue={isControlled ? undefined : initialValue}
      onValueChange={handleValueChange}
      onValueCommit={handleValueCommit}
      controller={controller}
      format={formatPercent}
      name={name}
      form={form}
      disabled={disabled}
      readOnly={readOnly}
      className={cn(
        "group/slider inline-flex w-auto min-w-0 flex-col items-center gap-4 select-none",
        className,
      )}
    >
      <div
        ref={frameRef}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        className="relative"
        style={CARD_FRAME_STYLE}
      >
        <div
          aria-hidden="true"
          data-slot="scale"
          className={cn(
            "absolute right-[calc(100%+14px)] w-7 touch-manipulation [-webkit-tap-highlight-color:transparent] group-data-disabled/slider:opacity-45",
            disabled && "opacity-45",
          )}
          style={SLIDER_TRACK_BOUNDS_STYLE}
        >
          {SCALE_TICKS.map((tick) => (
            <button
              key={tick.value}
              type="button"
              tabIndex={-1}
              disabled={disabled}
              data-tick={tick.tier}
              data-value={tick.value}
              style={{ top: `${100 - tick.value}%` }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={(event) => handleScaleTickClick(tick.value, event)}
              className={cn(
                "group/tick absolute right-0 flex h-[5%] w-full -translate-y-1/2 appearance-none items-center justify-end border-0 bg-transparent p-0 pr-1.5 outline-none",
                disabled ? "cursor-not-allowed" : readOnly ? "cursor-default" : "cursor-pointer",
              )}
            >
              <span
                className={cn(
                  "block h-px origin-right rounded-full transition-[background-color,transform] duration-150 ease-out",
                  tick.tier === "anchor" && "w-3 bg-fg/42",
                  tick.tier === "major" && "w-2 bg-fg/28",
                  tick.tier === "minor" && "w-[5px] bg-fg/18",
                  !disabled &&
                    !readOnly &&
                    "group-hover/tick:scale-x-[1.2] group-hover/tick:bg-fg/80 group-active/tick:bg-fg",
                )}
              />
            </button>
          ))}
        </div>
        <canvas
          ref={canvasRef}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          className="pointer-events-none absolute block max-w-none"
          style={CANVAS_BLEED_STYLE}
        />
        {/* Track keyboard vs pointer modality because Chrome matches :focus-visible on programmatic range input focus during drag. */}
        <SliderControl
          ref={controlRef}
          data-focus-keyboard={keyboardFocus ? "" : undefined}
          onPointerDown={(event) => {
            if (
              event.button !== 0 ||
              !event.isPrimary ||
              gestureRef.current ||
              disabled ||
              readOnly ||
              event.currentTarget.hasAttribute("data-disabled")
            )
              return;
            lastModalityRef.current = "pointer";
            setKeyboardFocus(false);

            const rect = canvasRef.current?.getBoundingClientRect();
            const sim = simRef.current;
            if (!rect || rect.width <= 0 || rect.height <= 0 || !sim) return;
            canvasRectRef.current = rect;
            trackRectRef.current = trackRef.current?.getBoundingClientRect() ?? null;
            const point = toCanvasPoint(event.nativeEvent, rect);
            const hitThumb = thumbRef.current?.contains(event.target as Node);
            const start = controller.getValue();
            pointerCanvasRef.current = point;
            gestureRef.current = {
              pointerId: event.pointerId,
              source:
                event.pointerType === "touch" || event.pointerType === "pen"
                  ? event.pointerType
                  : "mouse",
              origin: { x: event.clientX, y: event.clientY },
              grabOffset: hitThumb
                ? { x: point.x - sim.head.center.x, y: point.y - sim.head.center.y }
                : { x: 0, y: 0 },
              moved: false,
              thumb: hitThumb ? { start, last: start, committed: false } : null,
            };
          }}
          onFocus={() => {
            setKeyboardFocus(lastModalityRef.current === "keyboard");
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setKeyboardFocus(false);
            }
          }}
          onKeyDown={(event) => {
            if (!MODIFIER_KEYS.has(event.key)) {
              lastModalityRef.current = "keyboard";
              setKeyboardFocus(true);
            }
          }}
          className={cn(
            "absolute inset-0 block h-full w-full rounded-[18px] p-0 touch-none [-webkit-tap-highlight-color:transparent]",
            "data-[focus-keyboard]:outline-2 data-[focus-keyboard]:outline-offset-4 data-[focus-keyboard]:outline-muted",
            "data-dragging:cursor-grabbing data-disabled:cursor-not-allowed",
            readOnly ? "cursor-default" : "cursor-pointer",
          )}
        >
          <div className="absolute inset-x-0" style={SLIDER_TRACK_BOUNDS_STYLE}>
            <SliderTrack ref={trackRef} className="h-full w-full rounded-none bg-transparent">
              <SliderIndicator
                aria-hidden="true"
                className="pointer-events-none absolute z-10 w-5 -translate-x-9 bg-transparent before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:-translate-y-1/2 before:rounded-full before:bg-[#995914] dark:before:bg-[#eeb357]"
              />
              <SliderThumb
                ref={thumbRef}
                aria-label={label}
                style={{ transform: initialTransform }}
                className={cn(
                  "h-full w-full rounded-[50%] border-0 bg-transparent",
                  readOnly ? "cursor-default" : "cursor-grab",
                  "data-dragging:cursor-grabbing data-disabled:cursor-not-allowed",
                  "has-[:focus-visible]:outline-none",
                )}
              />
            </SliderTrack>
          </div>
        </SliderControl>
      </div>

      <SliderValue className="font-mono text-[13px] font-normal tracking-[0.04em] tabular-nums text-muted select-none" />
    </Slider>
  );
}
