import { msg, useGT } from "gt-react";
import {
  CircleIcon,
  EraserIcon,
  Grid3x3Icon,
  HighlighterIcon,
  MinusIcon,
  MoonIcon,
  MoveUpRightIcon,
  PaperclipIcon,
  PenIcon,
  Redo2Icon,
  SquareIcon,
  SunIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";

export type SketchTool = "pen" | "highlighter" | "line" | "rect" | "circle" | "arrow" | "eraser";
export type SketchPaper = "dark" | "light" | "grid";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface SketchAction {
  readonly tool: SketchTool;
  readonly color: string;
  readonly size: number;
  readonly points: ReadonlyArray<Point>;
}

const SKETCH_COLORS: ReadonlyArray<{ readonly hex: string; readonly label: string }> = [
  { hex: "#111827", label: m(msg("Ink")) },
  { hex: "#ffffff", label: m(msg("White")) },
  { hex: "#64748b", label: m(msg("Slate")) },
  { hex: "#ef4444", label: m(msg("Red")) },
  { hex: "#f97316", label: m(msg("Orange")) },
  { hex: "#f59e0b", label: m(msg("Amber")) },
  { hex: "#10b981", label: m(msg("Emerald")) },
  { hex: "#0ea5e9", label: m(msg("Sky")) },
  { hex: "#6366f1", label: m(msg("Indigo")) },
  { hex: "#a855f7", label: m(msg("Violet")) },
];

const CANVAS_WIDTH = 960;
const CANVAS_HEIGHT = 560;

function drawPaperBackground(ctx: CanvasRenderingContext2D, paper: SketchPaper) {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = paper === "dark" ? "#12151e" : "#ffffff";
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  if (paper === "grid") {
    ctx.strokeStyle = "rgba(100, 116, 139, 0.16)";
    ctx.lineWidth = 1;
    const step = 24;
    ctx.beginPath();
    for (let x = step; x < CANVAS_WIDTH; x += step) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, CANVAS_HEIGHT);
    }
    for (let y = step; y < CANVAS_HEIGHT; y += step) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(CANVAS_WIDTH, y + 0.5);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawActionOnLayer(ctx: CanvasRenderingContext2D, action: SketchAction) {
  if (action.points.length === 0) return;
  const start = action.points[0]!;
  const end = action.points[action.points.length - 1]!;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (action.tool === "eraser") {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "rgba(0,0,0,1)";
    ctx.lineWidth = action.size * 2.2;
  } else if (action.tool === "highlighter") {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 0.34;
    ctx.strokeStyle = action.color;
    ctx.lineWidth = Math.max(10, action.size * 2);
  } else {
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = action.color;
    ctx.lineWidth = action.size;
  }

  if (action.tool === "pen" || action.tool === "highlighter" || action.tool === "eraser") {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    if (action.points.length === 1) {
      ctx.lineTo(start.x + 0.01, start.y + 0.01);
    } else {
      for (let i = 1; i < action.points.length; i++) {
        const pt = action.points[i]!;
        ctx.lineTo(pt.x, pt.y);
      }
    }
    ctx.stroke();
  } else if (action.tool === "line") {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  } else if (action.tool === "rect") {
    ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
  } else if (action.tool === "circle") {
    const cx = (start.x + end.x) / 2;
    const cy = (start.y + end.y) / 2;
    const rx = Math.abs(end.x - start.x) / 2;
    const ry = Math.abs(end.y - start.y) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (action.tool === "arrow") {
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = Math.max(12, action.size * 3.2);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle - Math.PI / 6),
      end.y - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle + Math.PI / 6),
      end.y - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.stroke();
  }

  ctx.restore();
}

function renderSketchCanvas(
  canvas: HTMLCanvasElement | null,
  strokeLayerRef: { current: HTMLCanvasElement | null },
  actions: ReadonlyArray<SketchAction>,
  active: SketchAction | null,
  currentPaper: SketchPaper,
) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (!strokeLayerRef.current) {
    const layer = document.createElement("canvas");
    layer.width = CANVAS_WIDTH;
    layer.height = CANVAS_HEIGHT;
    strokeLayerRef.current = layer;
  }
  const layer = strokeLayerRef.current;
  const layerCtx = layer.getContext("2d");
  if (!layerCtx) return;

  layerCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  for (const action of actions) drawActionOnLayer(layerCtx, action);
  if (active) drawActionOnLayer(layerCtx, active);

  drawPaperBackground(ctx, currentPaper);
  ctx.drawImage(layer, 0, 0);
}

export interface SketchModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAttach: (file: File) => void;
}

export function SketchModal({ open, onOpenChange, onAttach }: SketchModalProps) {
  const gt = useGT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokeLayerRef = useRef<HTMLCanvasElement | null>(null);

  const [tool, setTool] = useState<SketchTool>("pen");
  const [color, setColor] = useState<string>("#6366f1");
  const [size, setSize] = useState<number>(4);
  const [paper, setPaper] = useState<SketchPaper>("dark");
  const [history, setHistory] = useState<ReadonlyArray<SketchAction>>([]);
  const [redoStack, setRedoStack] = useState<ReadonlyArray<SketchAction>>([]);
  const [draftAction, setDraftAction] = useState<SketchAction | null>(null);
  const [exporting, setExporting] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Redraws HTML5 canvas whenever strokes or paper change.
  useEffect(() => {
    if (!open) return;
    renderSketchCanvas(canvasRef.current, strokeLayerRef, history, draftAction, paper);
  }, [open, history, draftAction, paper]);

  const handleUndo = () => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setRedoStack((r) => [...r, last]);
      return prev.slice(0, -1);
    });
  };

  const handleRedo = () => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1]!;
      setHistory((h) => [...h, next]);
      return prev.slice(0, -1);
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Handles Ctrl/Cmd+Z and Redo keyboard shortcuts while SketchModal is open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        setHistory((prev) => {
          if (prev.length === 0) return prev;
          const last = prev[prev.length - 1]!;
          setRedoStack((r) => [...r, last]);
          return prev.slice(0, -1);
        });
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        setRedoStack((prev) => {
          if (prev.length === 0) return prev;
          const next = prev[prev.length - 1]!;
          setHistory((h) => [...h, next]);
          return prev.slice(0, -1);
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const toCanvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const pt = toCanvasPoint(event);
    setDraftAction({ tool, color, size, points: [pt] });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!draftAction) return;
    const pt = toCanvasPoint(event);
    if (
      draftAction.tool === "pen" ||
      draftAction.tool === "highlighter" ||
      draftAction.tool === "eraser"
    ) {
      setDraftAction((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
    } else {
      setDraftAction((prev) => (prev ? { ...prev, points: [prev.points[0]!, pt] } : null));
    }
  };

  const commitDraft = () => {
    if (!draftAction) return;
    setHistory((prev) => [...prev, draftAction]);
    setRedoStack([]);
    setDraftAction(null);
  };

  const handleClear = () => {
    setHistory([]);
    setRedoStack([]);
    setDraftAction(null);
  };

  const handleAttach = () => {
    const canvas = canvasRef.current;
    if (!canvas || exporting) return;
    setExporting(true);
    renderSketchCanvas(canvas, strokeLayerRef, history, null, paper);
    canvas.toBlob(
      (blob) => {
        setExporting(false);
        if (!blob) return;
        const file = new File([blob], `sketch-${Date.now()}.png`, { type: "image/png" });
        onAttach(file);
        onOpenChange(false);
      },
      "image/png",
      1,
    );
  };

  const tools: ReadonlyArray<{
    readonly id: SketchTool;
    readonly label: string;
    readonly icon: typeof PenIcon;
  }> = [
    { id: "pen", label: gt`Pen`, icon: PenIcon },
    { id: "highlighter", label: gt`Highlighter`, icon: HighlighterIcon },
    { id: "line", label: gt`Line`, icon: MinusIcon },
    { id: "rect", label: gt`Rectangle`, icon: SquareIcon },
    { id: "circle", label: gt`Circle`, icon: CircleIcon },
    { id: "arrow", label: gt`Arrow`, icon: MoveUpRightIcon },
    { id: "eraser", label: gt`Eraser`, icon: EraserIcon },
  ];

  const papers: ReadonlyArray<{
    readonly id: SketchPaper;
    readonly label: string;
    readonly icon: typeof MoonIcon;
  }> = [
    { id: "dark", label: gt`Dark`, icon: MoonIcon },
    { id: "light", label: gt`Light`, icon: SunIcon },
    { id: "grid", label: gt`Grid`, icon: Grid3x3Icon },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-5xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{gt`Sketch Pad`}</DialogTitle>
          <DialogDescription>
            {gt`Draw a diagram, wireframe, or annotation and attach it to your chat as a PNG.`}
          </DialogDescription>
        </DialogHeader>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-y border-border/60 bg-muted/30 px-6 py-2">
          {/* Drawing tools */}
          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label={gt`Drawing tools`}
          >
            {tools.map((item) => {
              const Icon = item.icon;
              return (
                <Button
                  key={item.id}
                  size="icon-xs"
                  variant={tool === item.id ? "default" : "ghost"}
                  aria-label={item.label}
                  onClick={() => setTool(item.id)}
                >
                  <Icon />
                </Button>
              );
            })}
          </div>

          {/* 10-color palette */}
          <div className="flex items-center gap-1" role="group" aria-label={gt`Color palette`}>
            {SKETCH_COLORS.map((swatch) => (
              <button
                key={swatch.hex}
                type="button"
                aria-label={swatch.label}
                onClick={() => {
                  setColor(swatch.hex);
                  if (tool === "eraser") setTool("pen");
                }}
                className={cn(
                  "size-5 rounded-full border transition-transform hover:scale-110",
                  color === swatch.hex
                    ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                    : "border-border/80",
                )}
                style={{ backgroundColor: swatch.hex }}
              />
            ))}
          </div>

          {/* Stroke width */}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{gt`Width`}</span>
            <input
              type="range"
              min={2}
              max={24}
              value={size}
              onChange={(event) => setSize(Number(event.target.value))}
              className="h-1.5 w-20 accent-primary"
            />
            <span className="w-7 text-right font-mono">{size}px</span>
          </label>

          {/* Paper + Undo/Redo/Clear */}
          <div className="flex items-center gap-1">
            <div className="inline-flex rounded-md border border-border/70 bg-background p-0.5">
              {papers.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={item.label}
                    onClick={() => setPaper(item.id)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs transition-colors",
                      paper === item.id
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3" />
                    <span className="hidden sm:inline">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Undo`}
              disabled={history.length === 0}
              onClick={handleUndo}
            >
              <Undo2Icon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Redo`}
              disabled={redoStack.length === 0}
              onClick={handleRedo}
            >
              <Redo2Icon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              aria-label={gt`Clear canvas`}
              disabled={history.length === 0 && !draftAction}
              onClick={handleClear}
            >
              <Trash2Icon />
            </Button>
          </div>
        </div>

        {/* Canvas Stage */}
        <div className="flex items-center justify-center bg-muted/20 p-4">
          <canvas
            ref={canvasRef}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={commitDraft}
            onPointerCancel={commitDraft}
            className="aspect-[960/560] w-full max-w-[920px] cursor-crosshair touch-none rounded-xl border border-border/80 shadow-sm"
          />
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {gt`Cancel`}
          </Button>
          <Button size="sm" disabled={exporting} onClick={handleAttach}>
            <PaperclipIcon />
            {exporting ? gt`Exporting…` : gt`Attach sketch`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
