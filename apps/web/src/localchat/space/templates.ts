import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import type { ArtifactKind } from "./artifactFence";
import { GAME_STUDIO_TEMPLATES } from "./GameStudioControls";

export interface SpaceTemplate {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly description: string;
  readonly language: string;
  readonly accentClassName: string;
  readonly body: string;
}

const BASE_TEMPLATES: ReadonlyArray<SpaceTemplate> = [
  {
    id: "todo-list",
    kind: "page",
    title: m(msg("To-do list")),
    description: m(msg("Organize daily priorities, quick wins, and upcoming milestones.")),
    language: "markdown",
    accentClassName: "from-emerald-500/20 via-teal-500/10 to-transparent",
    body: `# Weekly To-Do List

## Top Priorities
- [ ] Finalize Q3 launch checklist and confirm owners
- [ ] Review customer feedback notes from onboarding calls
- [ ] Ship updated onboarding guide to Space

## Quick Wins
- [x] Archive completed sprint notes
- [ ] Clean up design assets folder
- [ ] Reply to partner schedule thread

## Notes & Ideas
Keep tasks small enough to finish in one focus block. Revisit this page every morning to drag completed items out of the way.
`,
  },
  {
    id: "project-pitch-deck",
    kind: "slides",
    title: m(msg("Project Pitch Deck")),
    description: m(msg("Structured 6-slide narrative for product updates and proposals.")),
    language: "slides",
    accentClassName: "from-amber-500/20 via-orange-500/10 to-transparent",
    body: `# Local-First Workspace
### Fast, private, and built for deep focus

---

## The Problem
- Everyday drafts, spreadsheets, and prototypes are scattered across tabs
- Sensitive notes should stay on your own machine by default
- Switching context between chat and tools slows down iteration

---

## Our Approach
- **Unified Space**: Pages, slides, sheets, sites, and games live together
- **Live Split-Pane**: Edit and preview artifacts right beside your chat
- **Version History**: Every iteration is preserved with one-click rollback

---

## Key Milestones
1. **Phase 1**: Core Space workspace, sandboxed previews, and sketch pad
2. **Phase 2**: Smart search, templates, and cross-artifact workflows
3. **Phase 3**: Offline packs and one-click export bundles

---

## Success Metrics
- Time from idea to working prototype under **2 minutes**
- Zero external network calls required for local previews
- 100% keyboard-navigable presenter and editor flows

---

## Next Steps
- Pick one pilot workflow for this week
- Gather feedback on templates and live previews
- Ship refinements directly from Space
`,
  },
  {
    id: "personal-finance-tracker",
    kind: "sheet",
    title: m(msg("Personal Finance Tracker")),
    description: m(msg("Monthly income, expenses, and savings targets in a sortable table.")),
    language: "csv",
    accentClassName: "from-sky-500/20 via-blue-500/10 to-transparent",
    body: `Category,Item,Planned,Actual,Difference,Status
Housing,Rent & Utilities,1850,1850,0,On Track
Food,Groceries,550,512,38,Under Budget
Food,Dining & Coffee,220,248,-28,Over Budget
Transport,Transit & Fuel,180,145,35,Under Budget
Health,Gym & Wellness,95,95,0,On Track
Subscriptions,Software & Media,75,68,7,Under Budget
Savings,Emergency Fund,600,600,0,Completed
Savings,Index Investing,750,800,-50,Exceeded Goal`,
  },
  {
    id: "interactive-portfolio",
    kind: "site",
    title: m(msg("Interactive Portfolio")),
    description: m(msg("Clean single-file personal site with interactive project filter.")),
    language: "html",
    accentClassName: "from-violet-500/20 via-purple-500/10 to-transparent",
    body: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alex Rivera - Product & Systems</title>
  <style>
    :root {
      --bg: #0c0e14;
      --surface: #151926;
      --border: #252c40;
      --text: #f3f5fa;
      --muted: #98a2bd;
      --accent: #7c8cff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: radial-gradient(circle at top right, #1b2240, var(--bg) 55%);
      color: var(--text);
      min-height: 100vh;
      padding: 40px 24px 64px;
    }
    .wrap { max-width: 860px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; flex-wrap: wrap; }
    .badge {
      display: inline-block; padding: 4px 10px; border-radius: 999px;
      background: rgba(124, 140, 255, 0.14); color: #b7c0ff; font-size: 12px; font-weight: 600;
    }
    h1 { margin: 12px 0 8px; font-size: clamp(28px, 4vw, 44px); letter-spacing: -0.02em; }
    p.lead { margin: 0; max-width: 540px; color: var(--muted); line-height: 1.6; }
    .filters { display: flex; gap: 8px; margin: 32px 0 20px; flex-wrap: wrap; }
    .filters button {
      border: 1px solid var(--border); background: var(--surface); color: var(--muted);
      padding: 7px 14px; border-radius: 999px; cursor: pointer; font-size: 13px; font-weight: 500;
    }
    .filters button.active { background: var(--accent); border-color: var(--accent); color: #090b12; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
    .card {
      background: rgba(21, 25, 38, 0.9); border: 1px solid var(--border);
      border-radius: 16px; padding: 20px; transition: transform 0.16s ease, border-color 0.16s ease;
    }
    .card:hover { transform: translateY(-2px); border-color: var(--accent); }
    .tag { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); }
    .card h3 { margin: 8px 0 6px; font-size: 18px; }
    .card p { margin: 0; font-size: 14px; color: var(--muted); line-height: 1.5; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <span class="badge">Available for selective projects</span>
        <h1>Alex Rivera</h1>
        <p class="lead">Designing and engineering calm, local-first software tools, visual interfaces, and fast interactive prototypes.</p>
      </div>
    </header>
    <div class="filters" id="filters">
      <button class="active" data-cat="all">All Work</button>
      <button data-cat="product">Product</button>
      <button data-cat="systems">Systems</button>
      <button data-cat="experiments">Experiments</button>
    </div>
    <div class="grid" id="grid"></div>
  </div>
  <script>
    const projects = [
      { title: "Pulse Canvas", cat: "product", desc: "Real-time vector whiteboard with offline-first CRDT sync and 120fps pan/zoom." },
      { title: "Chronicle Engine", cat: "systems", desc: "Embedded SQLite full-text indexer handling 1M+ local notes in under 12ms." },
      { title: "Synth Grid", cat: "experiments", desc: "WebAudio polyrhythmic step sequencer built in 200 lines of zero-dependency JS." },
      { title: "Atlas Docs", cat: "product", desc: "Split-pane markdown studio with instant slide presenter and live sandbox frames." }
    ];
    const grid = document.getElementById("grid");
    const filters = document.getElementById("filters");
    function render(cat) {
      grid.innerHTML = "";
      projects
        .filter((p) => cat === "all" || p.cat === cat)
        .forEach((p) => {
          const el = document.createElement("article");
          el.className = "card";
          el.innerHTML = '<div class="tag">' + p.cat + '</div><h3>' + p.title + '</h3><p>' + p.desc + '</p>';
          grid.appendChild(el);
        });
    }
    filters.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      filters.querySelectorAll("button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      render(btn.dataset.cat);
    });
    render("all");
  </script>
</body>
</html>`,
  },
  {
    id: "retro-snake",
    kind: "game",
    title: m(msg("Retro Snake")),
    description: m(
      msg("Playable HTML5 Canvas arcade Snake with keyboard controls and high score."),
    ),
    language: "html",
    accentClassName: "from-rose-500/20 via-fuchsia-500/10 to-transparent",
    body: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Retro Snake</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 14px;
      background: #090d16;
      color: #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      user-select: none;
    }
    .hud {
      width: 360px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
    }
    .hud strong { color: #34d399; font-size: 16px; }
    canvas {
      border-radius: 12px;
      border: 2px solid #1e293b;
      background: #0f172a;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }
    .controls { display: flex; gap: 10px; align-items: center; font-size: 12px; color: #94a3b8; }
    button {
      background: #10b981; color: #052e16; border: none; border-radius: 8px;
      padding: 6px 14px; font-weight: 700; cursor: pointer; font-family: inherit;
    }
    button:hover { background: #34d399; }
  </style>
</head>
<body>
  <div class="hud">
    <span>SCORE <strong id="score">0</strong></span>
    <span>BEST <strong id="best">0</strong></span>
  </div>
  <canvas id="board" width="360" height="360"></canvas>
  <div class="controls">
    <button id="restart" type="button">Restart</button>
    <span>Arrow keys / WASD to steer &bull; Space to pause</span>
  </div>
  <script>
    const canvas = document.getElementById("board");
    const ctx = canvas.getContext("2d");
    const scoreEl = document.getElementById("score");
    const bestEl = document.getElementById("best");
    const GRID = 18;
    const CELL = canvas.width / GRID;
    let snake, dir, nextDir, food, score, best = 0, alive = true, paused = false;

    function spawnFood() {
      let spot;
      do {
        spot = { x: Math.floor(Math.random() * GRID), y: Math.floor(Math.random() * GRID) };
      } while (snake.some((s) => s.x === spot.x && s.y === spot.y));
      return spot;
    }

    function reset() {
      snake = [{ x: 9, y: 9 }, { x: 8, y: 9 }, { x: 7, y: 9 }];
      dir = { x: 1, y: 0 };
      nextDir = { x: 1, y: 0 };
      score = 0;
      alive = true;
      paused = false;
      food = spawnFood();
      scoreEl.textContent = "0";
      draw();
    }

    function tick() {
      if (!alive || paused) return;
      dir = nextDir;
      const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
      if (
        head.x < 0 || head.x >= GRID || head.y < 0 || head.y >= GRID ||
        snake.some((seg) => seg.x === head.x && seg.y === head.y)
      ) {
        alive = false;
        draw();
        return;
      }
      snake.unshift(head);
      if (head.x === food.x && head.y === food.y) {
        score += 10;
        if (score > best) best = score;
        scoreEl.textContent = String(score);
        bestEl.textContent = String(best);
        food = spawnFood();
      } else {
        snake.pop();
      }
      draw();
    }

    function draw() {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.strokeStyle = "rgba(148, 163, 184, 0.06)";
      for (let i = 1; i < GRID; i++) {
        ctx.beginPath(); ctx.moveTo(i * CELL, 0); ctx.lineTo(i * CELL, canvas.height); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i * CELL); ctx.lineTo(canvas.width, i * CELL); ctx.stroke();
      }

      ctx.fillStyle = "#f43f5e";
      ctx.beginPath();
      ctx.arc(food.x * CELL + CELL / 2, food.y * CELL + CELL / 2, CELL * 0.36, 0, Math.PI * 2);
      ctx.fill();

      snake.forEach((seg, idx) => {
        ctx.fillStyle = idx === 0 ? "#34d399" : "#10b981";
        ctx.fillRect(seg.x * CELL + 2, seg.y * CELL + 2, CELL - 4, CELL - 4);
      });

      if (!alive || paused) {
        ctx.fillStyle = "rgba(9, 13, 22, 0.72)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.font = "bold 20px monospace";
        ctx.fillText(alive ? "PAUSED" : "GAME OVER", canvas.width / 2, canvas.height / 2 - 6);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "13px monospace";
        ctx.fillText(alive ? "Press Space to resume" : "Press Restart or Space", canvas.width / 2, canvas.height / 2 + 18);
      }
    }

    window.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === " ") {
        e.preventDefault();
        if (!alive) reset();
        else { paused = !paused; draw(); }
        return;
      }
      if ((k === "arrowup" || k === "w") && dir.y !== 1) nextDir = { x: 0, y: -1 };
      else if ((k === "arrowdown" || k === "s") && dir.y !== -1) nextDir = { x: 0, y: 1 };
      else if ((k === "arrowleft" || k === "a") && dir.x !== 1) nextDir = { x: -1, y: 0 };
      else if ((k === "arrowright" || k === "d") && dir.x !== -1) nextDir = { x: 1, y: 0 };
    });

    document.getElementById("restart").addEventListener("click", reset);
    reset();
    setInterval(tick, 115);
  </script>
</body>
</html>`,
  },
];

export const SPACE_TEMPLATES: ReadonlyArray<SpaceTemplate> = [
  ...BASE_TEMPLATES,
  ...GAME_STUDIO_TEMPLATES,
];
