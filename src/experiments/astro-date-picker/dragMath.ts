import { addDateSegment, daysInMonth, parseIsoDate } from "./astronomy";

export type EditableDateUnit = "year" | "month" | "day";

export const DRAG_THRESHOLD_PX = 5;
export const TOUCH_DRAG_THRESHOLD_PX = 8;
export const DEFAULT_CARD_WIDTH_PX = 460;
export const MONTHS_PER_CARD_WIDTH = 24;
export const DAYS_PER_CARD_WIDTH = 30;
// A 20% hysteresis band around each half-step keeps the digits stable under finger jitter.
const SNAP_THRESHOLD = 0.6;

export type DragIntent = "pending" | "drag" | "cancel";

export interface TouchSessionState {
  startedOnCardChrome: boolean;
  wasFocusedAtStart: boolean;
  didDrag: boolean;
  targetUnit: EditableDateUnit;
}

export interface TouchEndBehavior {
  preventDefault: boolean;
  refocusUnit: EditableDateUnit | null;
}

export function resolveTouchEndBehavior(session: TouchSessionState): TouchEndBehavior {
  if (session.didDrag) {
    return { preventDefault: true, refocusUnit: null };
  }
  if (session.startedOnCardChrome && session.wasFocusedAtStart) {
    return { preventDefault: true, refocusUnit: session.targetUnit };
  }
  return { preventDefault: false, refocusUnit: null };
}

/**
 * Classifies pointer movement before a horizontal scrub engages:
 * - Mouse/pen: activates once |dx| reaches DRAG_THRESHOLD_PX.
 * - Touch: uses a slightly larger threshold to absorb finger-pad jitter on taps,
 *   and cancels into native vertical page scroll if |dy| dominates |dx|.
 */
export function classifyDragIntent(dx: number, dy: number, pointerType: string): DragIntent {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (pointerType === "touch") {
    if (absY >= TOUCH_DRAG_THRESHOLD_PX && absY > absX) {
      return "cancel";
    }
    if (absX >= TOUCH_DRAG_THRESHOLD_PX && absX >= absY) {
      return "drag";
    }
    return "pending";
  }
  return absX >= DRAG_THRESHOLD_PX ? "drag" : "pending";
}

export const STEP_PX_BY_UNIT: Record<EditableDateUnit, number> = {
  year: 11,
  month: DEFAULT_CARD_WIDTH_PX / MONTHS_PER_CARD_WIDTH,
  day: DEFAULT_CARD_WIDTH_PX / DAYS_PER_CARD_WIDTH,
};

export function isEditableUnit(type: string | null | undefined): type is EditableDateUnit {
  return type === "year" || type === "month" || type === "day";
}

export function getStepPxForUnit(unit: EditableDateUnit, cardWidth: number): number {
  const safeWidth = Number.isFinite(cardWidth) && cardWidth > 0 ? cardWidth : DEFAULT_CARD_WIDTH_PX;
  if (unit === "month") return safeWidth / MONTHS_PER_CARD_WIDTH;
  if (unit === "day") return safeWidth / DAYS_PER_CARD_WIDTH;
  return STEP_PX_BY_UNIT[unit];
}

export function computeSnappedSteps(
  rawSteps: number,
  currentSteps: number,
  threshold: number,
): number {
  if (!Number.isFinite(rawSteps) || !Number.isFinite(threshold) || threshold <= 0) {
    return currentSteps;
  }
  const delta = rawSteps - currentSteps;
  if (Math.abs(delta) < threshold) return currentSteps;
  const steps = currentSteps + Math.sign(delta) * (Math.floor(Math.abs(delta) - threshold) + 1);
  return Number.isSafeInteger(steps) ? steps : currentSteps;
}

export function getDragOrigin(startX: number, dx: number, pointerType: string): number {
  const threshold = pointerType === "touch" ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;
  return startX + Math.sign(dx) * threshold;
}

export interface DragStepInput {
  baseIso: string;
  currentIso: string;
  unit: EditableDateUnit;
  appliedSteps: number;
  rawSteps: number;
  min: string;
  max: string;
}

export interface DragStepResult {
  nextSteps: number;
  nextIso: string;
  // Whole turns still move the scene when the displayed date is unchanged.
  deltaSteps: number;
  fraction: number;
  clampedAtBoundary: boolean;
}

export function computeDragStepTransition(input: DragStepInput): DragStepResult {
  const { baseIso, currentIso, unit, appliedSteps, rawSteps, min, max } = input;
  const target = computeSnappedSteps(rawSteps, appliedSteps, SNAP_THRESHOLD);
  const base = parseIsoDate(baseIso);
  const dateAt = (steps: number) => addDateSegment(baseIso, unit, steps, min, max);
  let nextSteps = appliedSteps;
  let nextIso = currentIso;

  if (base && target !== appliedSteps) {
    if (unit === "year") {
      // A large first movement can cross the limit before we receive a second pointer event.
      const candidate = dateAt(target);
      nextSteps = Number(candidate.slice(0, 4)) - base.year;
      if (nextSteps !== appliedSteps) nextIso = candidate;
    } else {
      // Check for a min/max stop at most once around the dial. Further turns repeat
      // exactly, so the renderer only needs the final date and the signed distance.
      const period = unit === "month" ? 12 : daysInMonth(base.year, base.month);
      const direction = Math.sign(target - appliedSteps);
      for (let i = 0; i < period && nextSteps !== target; i++) {
        const candidate = dateAt(nextSteps + direction);
        if (candidate === nextIso) break;
        nextSteps += direction;
        nextIso = candidate;
      }
      if (Math.abs(nextSteps - appliedSteps) === period) {
        nextSteps = target;
        nextIso = dateAt(target);
      }
    }
  }

  const remainder = Number.isFinite(rawSteps) ? Math.max(-1, Math.min(1, rawSteps - nextSteps)) : 0;
  const clampedAtBoundary =
    nextSteps !== target ||
    (remainder !== 0 &&
      (unit === "year"
        ? dateAt(nextSteps + Math.sign(remainder)).slice(0, 4) === nextIso.slice(0, 4)
        : dateAt(nextSteps + Math.sign(remainder)) === nextIso));

  return {
    nextSteps,
    nextIso,
    deltaSteps: nextSteps - appliedSteps,
    fraction: clampedAtBoundary ? 0 : remainder,
    clampedAtBoundary,
  };
}
