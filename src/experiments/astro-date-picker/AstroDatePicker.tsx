"use client";

import { createDateInputController, DateInput, DateInputSegment } from "@ui-sdk/react/date-input";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import {
  type ComponentProps,
  type DragEvent,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useStageActive } from "@/components/stage/StageContext";
import styles from "./AstroDatePicker.module.css";
import { AstroDatePickerSkeletonOverlay } from "./AstroDatePickerSkeleton";
import type { AstroFocusMode, AstroSceneRenderer } from "./AstroScene";
import { preloadAstroAssets, preloadAstroScene } from "./astroAssets";
import { computeAstroState, getTodayIsoDate, parseIsoDate } from "./astronomy";
import {
  classifyDragIntent,
  computeDragStepTransition,
  DEFAULT_CARD_WIDTH_PX,
  type EditableDateUnit,
  getDragOrigin,
  getStepPxForUnit,
  isEditableUnit,
  resolveTouchEndBehavior,
  type TouchSessionState,
} from "./dragMath";

type DateInputProps = ComponentProps<typeof DateInput>;
type DateInputOnValueChange = NonNullable<DateInputProps["onValueChange"]>;

export interface AstroDatePickerProps {
  label?: string;
  value?: string | null;
  defaultValue?: string;
  onValueChange?: DateInputOnValueChange;
  min?: string;
  max?: string;
  unavailable?: DateInputProps["unavailable"];
  locale?: string;
  name?: string;
  form?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  className?: string;
}

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  originX: number;
  stepPx: number;
  appliedSteps: number;
  baseIso: string;
  anchorDay: number | null;
  currentIso: string;
  unit: EditableDateUnit;
  active: boolean;
}

export function AstroDatePicker({
  label = "Date",
  value,
  defaultValue,
  onValueChange,
  min = "0001-01-01",
  max = "9999-12-31",
  unavailable,
  locale,
  name,
  form,
  disabled = false,
  readOnly = false,
  required = false,
  className,
}: AstroDatePickerProps) {
  const stageActive = useStageActive();
  const [controller] = useState(createDateInputController);
  const [initialDefault] = useState<string | undefined>(() => defaultValue);
  const isControlled = value !== undefined;

  const [lastValidIso, setLastValidIso] = useState<string>(() => {
    if (isControlled && value && parseIsoDate(value)) return value;
    if (initialDefault && parseIsoDate(initialDefault)) return initialDefault;
    return getTodayIsoDate();
  });

  const activeIso = isControlled && value && parseIsoDate(value) ? value : lastValidIso;

  const [focusMode, setFocusMode] = useState<AstroFocusMode>("idle");
  const [assetsReady, setAssetsReady] = useState(false);
  const [skeletonMounted, setSkeletonMounted] = useState(true);
  const [sceneInteractive, setSceneInteractive] = useState(false);
  const [dragging, setDragging] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<AstroSceneRenderer | null>(null);

  const focusModeRef = useRef<AstroFocusMode>("idle");
  const lastInputSourceRef = useRef<"keyboard" | "pointer">("pointer");
  const activeIsoRef = useRef(activeIso);
  const stageActiveRef = useRef(stageActive);
  const dragRef = useRef<ActiveDragState | null>(null);
  const touchSessionRef = useRef<TouchSessionState | null>(null);

  useEffect(() => {
    if (isControlled && value && parseIsoDate(value)) {
      setLastValidIso(value);
    }
  }, [isControlled, value]);

  useEffect(() => {
    focusModeRef.current = focusMode;
  }, [focusMode]);

  useEffect(() => {
    activeIsoRef.current = activeIso;
  }, [activeIso]);

  useEffect(() => {
    stageActiveRef.current = stageActive;
  }, [stageActive]);

  useEffect(() => {
    void preloadAstroAssets();
    const sceneModulePromise = preloadAstroScene();
    const canvas = canvasRef.current;
    const card = cardRef.current;
    if (!canvas || !card) return;

    const motionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    let SceneRendererCtor: typeof import("./AstroScene")["AstroSceneRenderer"] | null = null;
    let currentScene: AstroSceneRenderer | null = null;
    let unmounted = false;

    const syncCardSize = () => {
      if (!currentScene) return;
      const rect = canvas.getBoundingClientRect();
      currentScene.resize(rect.width || DEFAULT_CARD_WIDTH_PX, rect.height || 290);
    };

    const mountScene = () => {
      if (unmounted || !SceneRendererCtor) return;
      currentScene?.dispose();
      currentScene = SceneRendererCtor.create(canvas, computeAstroState(activeIsoRef.current));
      rendererRef.current = currentScene;

      if (!currentScene) {
        // WebGL unavailable (e.g. restricted or headless environment): still allow drag scrubbing
        setAssetsReady(true);
        setSceneInteractive(true);
        return;
      }

      currentScene.setOnAssetsReadyChange(setAssetsReady);
      currentScene.setOnSceneInteractiveChange(setSceneInteractive);
      currentScene.setOnContextRestored(mountScene);
      currentScene.setReducedMotion(motionQuery?.matches ?? false);
      currentScene.setPageVisible(typeof document === "undefined" ? true : !document.hidden);
      syncCardSize();
      if (focusModeRef.current !== "idle") {
        currentScene.setMode(focusModeRef.current);
      }
      currentScene.setActive(stageActiveRef.current);
      currentScene.start();
    };

    void sceneModulePromise
      .then((mod) => {
        if (unmounted) return;
        SceneRendererCtor = mod.AstroSceneRenderer;
        mountScene();
      })
      .catch(() => {
        if (unmounted) return;
        setAssetsReady(true);
        setSceneInteractive(true);
      });

    const handleMotionChange = (event: MediaQueryListEvent) => {
      currentScene?.setReducedMotion(event.matches);
    };
    motionQuery?.addEventListener("change", handleMotionChange);

    const handleVisibilityChange = () => {
      currentScene?.setPageVisible(typeof document === "undefined" ? true : !document.hidden);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Watch devicePixelRatio changes (moving between displays or browser zoom)
    let dprMediaQuery: MediaQueryList | null = null;
    const handleDprChange = () => {
      syncCardSize();
      watchDpr();
    };
    const watchDpr = () => {
      dprMediaQuery?.removeEventListener("change", handleDprChange);
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        dprMediaQuery = null;
        return;
      }
      dprMediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprMediaQuery.addEventListener("change", handleDprChange);
    };
    watchDpr();

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
              currentScene?.resize(entry.contentRect.width, entry.contentRect.height);
            }
          })
        : null;
    // The canvas spans the padding as well as the content of the card.
    resizeObserver?.observe(canvas);

    return () => {
      unmounted = true;
      motionQuery?.removeEventListener("change", handleMotionChange);
      dprMediaQuery?.removeEventListener("change", handleDprChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      resizeObserver?.disconnect();
      currentScene?.dispose();
      currentScene = null;
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!assetsReady) {
      setSkeletonMounted(true);
      return;
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setSkeletonMounted(false);
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setSkeletonMounted(false);
    }, 450);
    return () => window.clearTimeout(timeoutId);
  }, [assetsReady]);

  useEffect(() => {
    rendererRef.current?.setDate(activeIso);
  }, [activeIso]);

  useEffect(() => {
    rendererRef.current?.setMode(focusMode, {
      deferUntilValueSettled: lastInputSourceRef.current === "keyboard",
    });
  }, [focusMode]);

  useEffect(() => {
    rendererRef.current?.setActive(stageActive);
  }, [stageActive]);

  const endActiveDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.active && cardRef.current) {
      try {
        if (cardRef.current.hasPointerCapture?.(drag.pointerId)) {
          cardRef.current.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Capture may already have been dropped when crossing an iframe boundary.
      }
      setDragging(false);
    }
    if (drag.active) rendererRef.current?.setDrag(null);
    dragRef.current = null;
  }, []);

  useEffect(() => {
    if (disabled) {
      endActiveDrag();
      setFocusMode("idle");
    }
  }, [disabled, endActiveDrag]);

  useEffect(() => {
    if (readOnly) {
      endActiveDrag();
    }
  }, [readOnly, endActiveDrag]);

  const handleValueChange: DateInputOnValueChange = (next, details) => {
    onValueChange?.(next, details);
    if (details.canceled) return;
    if (next && parseIsoDate(next)) {
      if (!isControlled) {
        setLastValidIso(next);
      }
    }
  };

  const getFirstEditableUnit = (): EditableDateUnit => {
    const first = cardRef.current?.querySelector<HTMLElement>(
      '[data-slot="date-input-segment"]:not([data-type="literal"])',
    )?.dataset.type;
    return isEditableUnit(first) ? first : "month";
  };

  const isFieldDisabled = () => disabled || Boolean(cardRef.current?.hasAttribute("data-disabled"));

  const focusUnitWithoutScroll = useCallback(
    (unit: EditableDateUnit) => {
      const segmentEl = cardRef.current?.querySelector<HTMLElement>(
        `[data-slot="date-input-segment"][data-type="${unit}"]`,
      );
      if (segmentEl) {
        segmentEl.focus({ preventScroll: true });
      } else {
        controller.focus(unit);
      }
    },
    [controller],
  );

  const handleFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const segmentEl = target?.closest<HTMLElement>('[data-slot="date-input-segment"]');
    const unit = segmentEl?.dataset.type;
    if (isEditableUnit(unit)) {
      setFocusMode(unit);
    }
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    const nextFocused = event.relatedTarget as Node | null;
    if (nextFocused && cardRef.current?.contains(nextFocused)) {
      return;
    }
    touchSessionRef.current = null;
    endActiveDrag();
    setFocusMode("idle");
  };

  const markKeyboardInput = () => {
    endActiveDrag();
    lastInputSourceRef.current = "keyboard";
  };

  const markPointerInput = useCallback(() => {
    lastInputSourceRef.current = "pointer";
  }, []);

  useEffect(() => {
    const handleGlobalPointerDown = (event: globalThis.PointerEvent) => {
      markPointerInput();
      if (
        event.isPrimary &&
        focusModeRef.current !== "idle" &&
        !cardRef.current?.contains(event.target as Node | null)
      ) {
        touchSessionRef.current = null;
        endActiveDrag();
        setFocusMode("idle");
        // On iOS Safari, tapping non-interactive background space often leaves the
        // segment input focused and the virtual keyboard open unless explicitly blurred.
        if (
          document.activeElement instanceof HTMLElement &&
          cardRef.current?.contains(document.activeElement)
        ) {
          document.activeElement.blur();
        }
      }
    };
    const handleGlobalPointerEnd = (event: globalThis.PointerEvent) => {
      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        endActiveDrag();
      }
    };
    const handleGlobalRelease = () => {
      touchSessionRef.current = null;
      if (dragRef.current) {
        endActiveDrag();
      }
    };

    window.addEventListener("pointerdown", handleGlobalPointerDown, true);
    window.addEventListener("pointerup", handleGlobalPointerEnd, true);
    window.addEventListener("pointercancel", handleGlobalPointerEnd, true);
    window.addEventListener("mouseup", handleGlobalRelease, true);
    window.addEventListener("blur", handleGlobalRelease);
    document.addEventListener("visibilitychange", handleGlobalRelease);

    return () => {
      window.removeEventListener("pointerdown", handleGlobalPointerDown, true);
      window.removeEventListener("pointerup", handleGlobalPointerEnd, true);
      window.removeEventListener("pointercancel", handleGlobalPointerEnd, true);
      window.removeEventListener("mouseup", handleGlobalRelease, true);
      window.removeEventListener("blur", handleGlobalRelease);
      document.removeEventListener("visibilitychange", handleGlobalRelease);
    };
  }, [endActiveDrag, markPointerInput]);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;

    const handleTouchMove = (event: TouchEvent) => {
      if (dragRef.current?.active && event.cancelable) {
        event.preventDefault();
      }
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (event.touches.length > 0) return;
      const session = touchSessionRef.current;
      touchSessionRef.current = null;
      if (!session) return;

      // Keep the focused segment and mobile virtual keyboard open after dragging or tapping card chrome.
      const behavior = resolveTouchEndBehavior(session);
      if (behavior.preventDefault && event.cancelable) {
        event.preventDefault();
        if (behavior.refocusUnit && !card.hasAttribute("data-disabled")) {
          focusUnitWithoutScroll(behavior.refocusUnit);
        }
      }
    };

    const handleTouchCancel = () => {
      touchSessionRef.current = null;
    };

    card.addEventListener("touchmove", handleTouchMove, { passive: false });
    card.addEventListener("touchend", handleTouchEnd, { passive: false });
    card.addEventListener("touchcancel", handleTouchCancel);

    return () => {
      card.removeEventListener("touchmove", handleTouchMove);
      card.removeEventListener("touchend", handleTouchEnd);
      card.removeEventListener("touchcancel", handleTouchCancel);
    };
  }, [focusUnitWithoutScroll]);

  useEffect(() => {
    if (!stageActive && dragRef.current) {
      endActiveDrag();
    }
  }, [stageActive, endActiveDrag]);

  const isFocusedInside = () =>
    Boolean(document.activeElement && cardRef.current?.contains(document.activeElement));

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (isFieldDisabled() || event.button !== 0 || !event.isPrimary) return;
    if (dragRef.current?.active) return;
    lastInputSourceRef.current = "pointer";

    const target = event.target as HTMLElement | null;
    const isTouch = event.pointerType === "touch";
    const focusedInside = isFocusedInside();
    const isLabel = Boolean(target?.closest('[data-slot="field-label"]'));

    if (isLabel) {
      if (isTouch) {
        const activeUnit =
          focusModeRef.current === "idle" ? getFirstEditableUnit() : focusModeRef.current;
        touchSessionRef.current = {
          startedOnCardChrome: true,
          wasFocusedAtStart: focusedInside,
          didDrag: false,
          targetUnit: activeUnit,
        };
      }
      if (focusedInside) {
        event.preventDefault();
      }
      return;
    }

    const isDateInput = Boolean(target?.closest('[data-slot="date-input"]'));
    const segmentEl = target?.closest<HTMLElement>('[data-slot="date-input-segment"]');
    const clickedType = segmentEl?.dataset.type;
    const clickedUnit = isEditableUnit(clickedType) ? clickedType : null;

    if (isDateInput && !clickedUnit) return;

    const activeUnit: EditableDateUnit =
      clickedUnit ??
      (focusModeRef.current === "idle" ? getFirstEditableUnit() : focusModeRef.current);

    if (isTouch) {
      touchSessionRef.current = {
        startedOnCardChrome: !isDateInput,
        wasFocusedAtStart: focusedInside,
        didDrag: false,
        targetUnit: activeUnit,
      };
    }

    const renderer = rendererRef.current;
    if (!isDateInput) {
      if (isTouch) {
        // Defer unfocused touch focus() to click so iOS Safari opens the virtual keyboard;
        // when already focused, preventDefault stops blur so scrubbing never dismisses it.
        if (focusedInside) {
          event.preventDefault();
        }
      } else {
        event.preventDefault();
        focusUnitWithoutScroll(activeUnit);
        setFocusMode(activeUnit);
      }
    }

    if (!isTouch || activeUnit === focusModeRef.current) {
      renderer?.setMode(activeUnit);
    }

    if (readOnly || !stageActive) return;

    const cardWidth = cardRef.current?.getBoundingClientRect().width || DEFAULT_CARD_WIDTH_PX;
    const stepPx = getStepPxForUnit(activeUnit, cardWidth);
    const baseIso = controller.getValue() ?? activeIsoRef.current;

    dragRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      originX: event.clientX,
      stepPx,
      appliedSteps: 0,
      baseIso,
      anchorDay: parseIsoDate(baseIso)?.day ?? null,
      currentIso: baseIso,
      unit: activeUnit,
      active: false,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    // Catch releases that happened outside an iframe or browser window
    if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
      endActiveDrag();
      return;
    }

    if (!drag.active) {
      const intent = classifyDragIntent(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
        drag.pointerType,
      );
      if (intent === "pending") return;
      if (intent === "cancel") {
        dragRef.current = null;
        return;
      }
      drag.active = true;
      if (touchSessionRef.current) {
        touchSessionRef.current.didDrag = true;
      }
      // A coalesced move may already span several dates. Only consume the tap threshold.
      drag.originX = getDragOrigin(drag.startX, event.clientX - drag.startX, drag.pointerType);
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore if capture is disallowed in the current browsing context.
      }
      if (focusModeRef.current !== drag.unit) {
        setFocusMode(drag.unit);
        focusUnitWithoutScroll(drag.unit);
      }
      rendererRef.current?.setMode(drag.unit);
    }

    const rawSteps = (event.clientX - drag.originX) / drag.stepPx;
    const transition = computeDragStepTransition({
      baseIso: drag.baseIso,
      currentIso: drag.currentIso,
      unit: drag.unit,
      appliedSteps: drag.appliedSteps,
      rawSteps,
      min,
      max,
    });

    const changed = transition.nextIso !== drag.currentIso;
    const accepted =
      !changed ||
      controller.setValue(transition.nextIso, { reason: "input-change", event: event.nativeEvent });
    const scene = rendererRef.current;
    scene?.setDrag(drag.unit, accepted ? transition.fraction : 0, drag.anchorDay);
    if (accepted && transition.deltaSteps !== 0) {
      drag.appliedSteps = transition.nextSteps;
      drag.currentIso = transition.nextIso;
      if (!isControlled || !changed) {
        scene?.setDate(drag.currentIso, drag.unit, transition.deltaSteps);
      }
    }

    if (transition.clampedAtBoundary || !accepted) {
      // Discard travel beyond the stop so the next movement can reverse immediately.
      drag.originX = event.clientX - drag.appliedSteps * drag.stepPx;
    }
  };

  const handleCardMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (isFieldDisabled() || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-slot="date-input"]')) return;
    if (isFocusedInside()) {
      event.preventDefault();
    }
  };

  const handleCardClick = (event: MouseEvent<HTMLDivElement>) => {
    if (isFieldDisabled() || isFocusedInside()) return;
    const target = event.target as HTMLElement | null;
    const segmentEl = target?.closest<HTMLElement>('[data-slot="date-input-segment"]');
    const clickedType = segmentEl?.dataset.type;
    const activeUnit: EditableDateUnit = isEditableUnit(clickedType)
      ? clickedType
      : focusModeRef.current === "idle"
        ? getFirstEditableUnit()
        : focusModeRef.current;
    focusUnitWithoutScroll(activeUnit);
  };

  const handleLabelClick = (event: MouseEvent<HTMLLabelElement>) => {
    if (isFieldDisabled()) return;
    if (isFocusedInside()) {
      event.preventDefault();
    }
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endActiveDrag();
  };

  const cardClassName = className ? `${styles.card} ${className}` : styles.card;

  return (
    <Field
      ref={cardRef}
      className={cardClassName}
      disabled={disabled}
      data-assets-loading={assetsReady ? undefined : ""}
      data-focus-mode={focusMode}
      data-scene-ready={sceneInteractive && focusMode !== "idle" && !readOnly ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      onDragStart={handleDragStart}
      onKeyDownCapture={markKeyboardInput}
      onBeforeInputCapture={markKeyboardInput}
      onInputCapture={markKeyboardInput}
      onPointerDownCapture={markPointerInput}
      onFocusCapture={handleFocusCapture}
      onBlur={handleBlur}
      onMouseDown={handleCardMouseDown}
      onClick={handleCardClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
    >
      <canvas ref={canvasRef} className={styles.canvas} />
      {skeletonMounted ? <AstroDatePickerSkeletonOverlay ready={assetsReady} /> : null}
      <div className={styles.scrim} aria-hidden="true" />
      <FieldLabel className={styles.label} onClick={handleLabelClick}>
        {label}
      </FieldLabel>
      <DateInput
        className={styles.dateInput}
        controller={controller}
        value={value}
        defaultValue={isControlled ? undefined : initialDefault}
        onValueChange={handleValueChange}
        min={min}
        max={max}
        unavailable={unavailable}
        locale={locale}
        name={name}
        form={form}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
      >
        {({ segments }) =>
          segments.map((segment) =>
            segment.editable ? (
              <DateInputSegment key={segment.key} segment={segment} className={styles.segment} />
            ) : (
              <DateInputSegment key={segment.key} segment={segment} className={styles.literal} />
            ),
          )
        }
      </DateInput>
    </Field>
  );
}
