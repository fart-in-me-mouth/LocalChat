import { useEffect, useRef, useState } from "react";
import { observeResize } from "../../lib/observeResize";

const EXPANDED_SLACK_PX = 12;

const FALLBACK_ACTIONS_WIDTH_PX = 280;
// Width of the controls while the pill is one row. When expanded they stretch across the whole second row, so their live width cannot be used to decide whether the text would fit beside them.
let compactActionsWidth = 0;

function measurePillExpanded(body: HTMLElement, displayedExpanded: boolean): boolean | null {
  const editor = body.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  if (!editor || editor.clientWidth === 0) return null;
  const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight) || 24;
  const range = document.createRange();
  range.selectNodeContents(editor);
  const bounds = range.getBoundingClientRect();
  const wraps = bounds.height > lineHeight + 1;
  const surface = body.closest<HTMLElement>("[data-chat-composer-surface]");
  const actions = surface?.querySelector<HTMLElement>('[data-chat-composer-actions="right"]');
  if (!displayedExpanded) {
    if (actions && actions.offsetWidth > 0) compactActionsWidth = actions.offsetWidth;
    return wraps;
  }
  if (wraps) return true;
  if ((editor.textContent ?? "").length === 0) return false;
  // Back to one row only when the text fits beside the controls, so the layout cannot oscillate.
  const reserved = (compactActionsWidth || FALLBACK_ACTIONS_WIDTH_PX) + 48 + EXPANDED_SLACK_PX;
  return bounds.width > editor.clientWidth - reserved;
}

/** Whether the pill composer shows its controls on a second row, and the ref callback measuring the prompt. */
export function useComposerPillLayout(
  forceExpanded: boolean,
): readonly [boolean, (body: HTMLElement | null) => (() => void) | undefined] {
  const [measuredExpanded, setMeasuredExpanded] = useState(false);
  const measuredRef = useRef(false);
  const forcedRef = useRef(forceExpanded);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the latest prop into a ref read by the measuring frame callback
  useEffect(() => {
    forcedRef.current = forceExpanded;
  }, [forceExpanded]);
  const observeBody = (body: HTMLElement | null) => {
    if (!body) return;
    let frame: number | null = null;
    const measure = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const next = measurePillExpanded(body, measuredRef.current || forcedRef.current);
        if (next === null || next === measuredRef.current) return;
        measuredRef.current = next;
        setMeasuredExpanded(next);
      });
    };
    measure();
    const editor = body.querySelector<HTMLElement>('[data-testid="composer-editor"]');
    const stopObserving = observeResize(editor ? [body, editor] : body, measure);
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(body, { childList: true, characterData: true, subtree: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      stopObserving();
      mutationObserver.disconnect();
    };
  };
  return [measuredExpanded || forceExpanded, observeBody] as const;
}
