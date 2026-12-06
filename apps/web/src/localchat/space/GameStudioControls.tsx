import { msg, plural, part, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  Gamepad2Icon,
  Maximize2Icon,
  Minimize2Icon,
  RotateCcwIcon,
  WrenchIcon,
} from "lucide-react";

import { Button } from "../../components/ui/button";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import type { SpaceTemplate } from "./templates";

const NEON_BRICK_BREAKER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Neon Brick Breaker</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: radial-gradient(circle at top, #131b36 0%, #070a14 68%);
      color: #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      overflow: hidden;
      user-select: none;
    }
    .shell {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 14px;
    }
    .hud {
      width: min(640px, 100%);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 13px;
      letter-spacing: 0.04em;
    }
    .hud-group { display: flex; gap: 16px; align-items: center; }
    .hud strong { color: #38bdf8; font-size: 15px; }
    .hud .lives strong { color: #fb7185; }
    canvas {
      width: min(640px, 100%);
      aspect-ratio: 16 / 10;
      border-radius: 14px;
      border: 1px solid rgba(56, 189, 248, 0.35);
      background: #090e1c;
      box-shadow: 0 22px 60px rgba(0, 0, 0, 0.65), inset 0 0 28px rgba(56, 189, 248, 0.08);
      touch-action: none;
    }
    .bar {
      width: min(640px, 100%);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      color: #94a3b8;
      gap: 10px;
      flex-wrap: wrap;
    }
    button {
      background: linear-gradient(135deg, #38bdf8, #818cf8);
      color: #060913;
      border: none;
      border-radius: 8px;
      padding: 6px 14px;
      font-weight: 700;
      font-family: inherit;
      cursor: pointer;
    }
    button:hover { filter: brightness(1.1); }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hud">
      <div class="hud-group">
        <span>SCORE <strong id="score">0</strong></span>
        <span>BEST <strong id="best">0</strong></span>
        <span>LVL <strong id="level">1</strong></span>
      </div>
      <span class="lives">LIVES <strong id="lives">3</strong></span>
    </div>
    <canvas id="game" width="640" height="400"></canvas>
    <div class="bar">
      <button id="restart" type="button">Restart</button>
      <span>Mouse or Arrow / A-D to move &bull; Space to pause / restart</span>
    </div>
  </div>
  <script>
    const canvas = document.getElementById("game");
    const ctx = canvas.getContext("2d");
    const scoreEl = document.getElementById("score");
    const bestEl = document.getElementById("best");
    const levelEl = document.getElementById("level");
    const livesEl = document.getElementById("lives");

    const W = canvas.width;
    const H = canvas.height;
    const ROW_COLORS = ["#f43f5e", "#fb923c", "#facc15", "#34d399", "#38bdf8"];

    let score = 0;
    let best = 0;
    let level = 1;
    let lives = 3;
    let paused = false;
    let gameOver = false;
    let bricks = [];
    let particles = [];
    const keys = { left: false, right: false };

    const paddle = { w: 104, h: 12, x: W / 2 - 52, y: H - 28, speed: 7 };
    const ball = { x: W / 2, y: H - 46, r: 7, vx: 3.6, vy: -4.2 };

    function buildBricks(lvl) {
      bricks = [];
      const cols = 10;
      const rows = Math.min(5, 3 + Math.floor((lvl - 1) / 1));
      const pad = 6;
      const offsetX = 22;
      const offsetY = 44;
      const bw = (W - offsetX * 2 - pad * (cols - 1)) / cols;
      const bh = 18;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const hp = r === 0 && lvl >= 2 ? 2 : 1;
          bricks.push({
            x: offsetX + c * (bw + pad),
            y: offsetY + r * (bh + pad),
            w: bw,
            h: bh,
            color: ROW_COLORS[r % ROW_COLORS.length],
            hp,
          });
        }
      }
    }

    function resetBall() {
      const speedBoost = 1 + (level - 1) * 0.1;
      const angle = (Math.random() * 0.6 - 0.3);
      ball.x = paddle.x + paddle.w / 2;
      ball.y = paddle.y - ball.r - 2;
      ball.vx = Math.sin(angle) * 5.2 * speedBoost;
      ball.vy = -Math.cos(angle) * 4.6 * speedBoost;
    }

    function syncHud() {
      scoreEl.textContent = String(score);
      bestEl.textContent = String(best);
      levelEl.textContent = String(level);
      livesEl.textContent = String(lives);
    }

    function resetGame() {
      score = 0;
      level = 1;
      lives = 3;
      paused = false;
      gameOver = false;
      particles = [];
      paddle.x = W / 2 - paddle.w / 2;
      buildBricks(level);
      resetBall();
      syncHud();
    }

    function spawnBurst(x, y, color) {
      for (let i = 0; i < 10; i++) {
        const a = (Math.PI * 2 * i) / 10 + Math.random() * 0.4;
        const sp = 1.4 + Math.random() * 2.8;
        particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 24, color });
      }
    }

    function update() {
      if (paused || gameOver) return;
      if (keys.left) paddle.x -= paddle.speed;
      if (keys.right) paddle.x += paddle.speed;
      paddle.x = Math.max(8, Math.min(W - paddle.w - 8, paddle.x));

      ball.x += ball.vx;
      ball.y += ball.vy;

      if (ball.x - ball.r < 0) { ball.x = ball.r; ball.vx = Math.abs(ball.vx); }
      if (ball.x + ball.r > W) { ball.x = W - ball.r; ball.vx = -Math.abs(ball.vx); }
      if (ball.y - ball.r < 0) { ball.y = ball.r; ball.vy = Math.abs(ball.vy); }

      if (
        ball.vy > 0 &&
        ball.y + ball.r >= paddle.y &&
        ball.y - ball.r <= paddle.y + paddle.h &&
        ball.x >= paddle.x - 4 &&
        ball.x <= paddle.x + paddle.w + 4
      ) {
        const hit = ((ball.x - paddle.x) / paddle.w) * 2 - 1;
        const speed = Math.min(8.5, Math.hypot(ball.vx, ball.vy) * 1.02);
        const angle = hit * 1.08;
        ball.vx = Math.sin(angle) * speed;
        ball.vy = -Math.max(2.6, Math.cos(angle) * speed);
        ball.y = paddle.y - ball.r - 1;
      }

      for (let i = bricks.length - 1; i >= 0; i--) {
        const b = bricks[i];
        if (
          ball.x + ball.r > b.x &&
          ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y &&
          ball.y - ball.r < b.y + b.h
        ) {
          const overlapX = Math.min(ball.x + ball.r - b.x, b.x + b.w - (ball.x - ball.r));
          const overlapY = Math.min(ball.y + ball.r - b.y, b.y + b.h - (ball.y - ball.r));
          if (overlapX < overlapY) ball.vx = -ball.vx;
          else ball.vy = -ball.vy;
          b.hp -= 1;
          score += b.hp <= 0 ? 25 : 10;
          if (score > best) best = score;
          spawnBurst(b.x + b.w / 2, b.y + b.h / 2, b.color);
          if (b.hp <= 0) bricks.splice(i, 1);
          syncHud();
          break;
        }
      }

      if (bricks.length === 0) {
        level += 1;
        buildBricks(level);
        resetBall();
        syncHud();
      }

      if (ball.y - ball.r > H) {
        lives -= 1;
        syncHud();
        if (lives <= 0) gameOver = true;
        else resetBall();
      }

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.life -= 1;
        if (p.life <= 0) particles.splice(i, 1);
      }
    }

    function draw() {
      ctx.fillStyle = "#090e1c";
      ctx.fillRect(0, 0, W, H);

      for (const b of bricks) {
        ctx.save();
        ctx.fillStyle = b.color;
        ctx.shadowColor = b.color;
        ctx.shadowBlur = 10;
        ctx.fillRect(b.x, b.y, b.w, b.h);
        if (b.hp > 1) {
          ctx.strokeStyle = "#f8fafc";
          ctx.lineWidth = 2;
          ctx.strokeRect(b.x + 2, b.y + 2, b.w - 4, b.h - 4);
        }
        ctx.restore();
      }

      for (const p of particles) {
        ctx.fillStyle = p.color;
        ctx.globalAlpha = Math.max(0, p.life / 24);
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;

      ctx.save();
      ctx.fillStyle = "#38bdf8";
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 14;
      ctx.fillRect(paddle.x, paddle.y, paddle.w, paddle.h);
      ctx.restore();

      ctx.save();
      ctx.fillStyle = "#f8fafc";
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (paused || gameOver) {
        ctx.fillStyle = "rgba(7, 10, 20, 0.72)";
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.font = "bold 24px monospace";
        ctx.fillText(gameOver ? "GAME OVER" : "PAUSED", W / 2, H / 2 - 8);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "13px monospace";
        ctx.fillText(
          gameOver ? "Press Space or Restart to play again" : "Press Space to resume",
          W / 2,
          H / 2 + 18,
        );
      }
    }

    function loop() {
      update();
      draw();
      requestAnimationFrame(loop);
    }

    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      paddle.x = Math.max(8, Math.min(W - paddle.w - 8, relX - paddle.w / 2));
    });

    window.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") keys.left = true;
      if (k === "arrowright" || k === "d") keys.right = true;
      if (k === " ") {
        e.preventDefault();
        if (gameOver) resetGame();
        else paused = !paused;
      }
    });
    window.addEventListener("keyup", (e) => {
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") keys.left = false;
      if (k === "arrowright" || k === "d") keys.right = false;
    });

    document.getElementById("restart").addEventListener("click", resetGame);
    resetGame();
    loop();
  </script>
</body>
</html>`;

const ORBIT_DODGE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Orbit Dodge</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: radial-gradient(circle at center, #18133a 0%, #070812 72%);
      color: #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      overflow: hidden;
      user-select: none;
    }
    .shell {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 14px;
    }
    .hud {
      width: min(460px, 100%);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
    }
    .hud strong { color: #22d3ee; font-size: 15px; }
    .hud .combo strong { color: #facc15; }
    canvas {
      width: min(460px, 100%);
      aspect-ratio: 1 / 1;
      border-radius: 16px;
      border: 1px solid rgba(139, 92, 246, 0.35);
      background: #080b18;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      cursor: pointer;
      touch-action: none;
    }
    .bar {
      width: min(460px, 100%);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      color: #94a3b8;
      flex-wrap: wrap;
    }
    button {
      background: linear-gradient(135deg, #22d3ee, #a855f7);
      color: #050814;
      border: none;
      border-radius: 8px;
      padding: 6px 14px;
      font-weight: 700;
      font-family: inherit;
      cursor: pointer;
    }
    button:hover { filter: brightness(1.1); }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hud">
      <span>SCORE <strong id="score">0</strong></span>
      <span class="combo">ORBS <strong id="orbs">0</strong></span>
      <span>BEST <strong id="best">0</strong></span>
    </div>
    <canvas id="arena" width="460" height="460"></canvas>
    <div class="bar">
      <button id="restart" type="button">Restart</button>
      <span>Click / Space: flip orbit &bull; Up/Down or W/S: switch ring</span>
    </div>
  </div>
  <script>
    const canvas = document.getElementById("arena");
    const ctx = canvas.getContext("2d");
    const scoreEl = document.getElementById("score");
    const orbsEl = document.getElementById("orbs");
    const bestEl = document.getElementById("best");

    const CX = canvas.width / 2;
    const CY = canvas.height / 2;
    const RINGS = [76, 128, 180];

    let ringIndex = 1;
    let radius = RINGS[1];
    let angle = 0;
    let dir = 1;
    let score = 0;
    let best = 0;
    let orbCount = 0;
    let alive = true;
    let tickCount = 0;
    let hazards = [];
    let collectibles = [];
    let trail = [];

    function spawnCollectible() {
      const rIdx = Math.floor(Math.random() * RINGS.length);
      collectibles.push({
        ring: rIdx,
        angle: Math.random() * Math.PI * 2,
        pulse: 0,
      });
    }

    function spawnHazard() {
      const rIdx = Math.floor(Math.random() * RINGS.length);
      const a = Math.random() * Math.PI * 2;
      hazards.push({
        ring: rIdx,
        angle: a,
        speed: (0.018 + Math.min(0.025, score * 0.00004)) * (Math.random() < 0.5 ? 1 : -1),
        size: 9,
      });
    }

    function syncHud() {
      scoreEl.textContent = String(Math.floor(score));
      orbsEl.textContent = String(orbCount);
      bestEl.textContent = String(Math.floor(best));
    }

    function reset() {
      ringIndex = 1;
      radius = RINGS[1];
      angle = -Math.PI / 2;
      dir = 1;
      score = 0;
      orbCount = 0;
      alive = true;
      tickCount = 0;
      hazards = [];
      collectibles = [];
      trail = [];
      spawnCollectible();
      spawnHazard();
      spawnHazard();
      syncHud();
    }

    function update() {
      if (!alive) return;
      tickCount += 1;
      score += 0.12;
      if (score > best) best = score;

      const targetRadius = RINGS[ringIndex];
      radius += (targetRadius - radius) * 0.22;
      angle += dir * (0.042 - ringIndex * 0.004);

      const px = CX + Math.cos(angle) * radius;
      const py = CY + Math.sin(angle) * radius;
      trail.push({ x: px, y: py });
      if (trail.length > 16) trail.shift();

      if (tickCount % 160 === 0 && hazards.length < 7) {
        spawnHazard();
      }

      for (const h of hazards) {
        h.angle += h.speed;
        const hx = CX + Math.cos(h.angle) * RINGS[h.ring];
        const hy = CY + Math.sin(h.angle) * RINGS[h.ring];
        if (Math.hypot(px - hx, py - hy) < 16) {
          alive = false;
        }
      }

      for (let i = collectibles.length - 1; i >= 0; i--) {
        const c = collectibles[i];
        c.pulse += 0.09;
        const cx = CX + Math.cos(c.angle) * RINGS[c.ring];
        const cy = CY + Math.sin(c.angle) * RINGS[c.ring];
        if (Math.hypot(px - cx, py - cy) < 20) {
          collectibles.splice(i, 1);
          orbCount += 1;
          score += 50;
          if (score > best) best = score;
          spawnCollectible();
        }
      }

      if (tickCount % 4 === 0) syncHud();
    }

    function draw() {
      ctx.fillStyle = "#080b18";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Core glow
      const grad = ctx.createRadialGradient(CX, CY, 4, CX, CY, 34);
      grad.addColorStop(0, "#c084fc");
      grad.addColorStop(1, "rgba(168, 85, 247, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(CX, CY, 34, 0, Math.PI * 2);
      ctx.fill();

      // Orbit rings
      RINGS.forEach((r, idx) => {
        ctx.strokeStyle =
          idx === ringIndex ? "rgba(34, 211, 238, 0.45)" : "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = idx === ringIndex ? 2 : 1;
        ctx.beginPath();
        ctx.arc(CX, CY, r, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Collectibles
      for (const c of collectibles) {
        const cx = CX + Math.cos(c.angle) * RINGS[c.ring];
        const cy = CY + Math.sin(c.angle) * RINGS[c.ring];
        const rad = 7 + Math.sin(c.pulse) * 2;
        ctx.save();
        ctx.fillStyle = "#facc15";
        ctx.shadowColor = "#facc15";
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Hazards
      for (const h of hazards) {
        const hx = CX + Math.cos(h.angle) * RINGS[h.ring];
        const hy = CY + Math.sin(h.angle) * RINGS[h.ring];
        ctx.save();
        ctx.fillStyle = "#f43f5e";
        ctx.shadowColor = "#f43f5e";
        ctx.shadowBlur = 14;
        ctx.translate(hx, hy);
        ctx.rotate(h.angle * 3);
        ctx.fillRect(-h.size, -h.size, h.size * 2, h.size * 2);
        ctx.restore();
      }

      // Player trail
      trail.forEach((pt, idx) => {
        ctx.fillStyle = "rgba(34, 211, 238," + (idx / trail.length) * 0.45 + ")";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4 + (idx / trail.length) * 4, 0, Math.PI * 2);
        ctx.fill();
      });

      const px = CX + Math.cos(angle) * radius;
      const py = CY + Math.sin(angle) * radius;
      ctx.save();
      ctx.fillStyle = "#22d3ee";
      ctx.shadowColor = "#22d3ee";
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (!alive) {
        ctx.fillStyle = "rgba(7, 8, 18, 0.74)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.font = "bold 24px monospace";
        ctx.fillText("ORBIT COLLISION", CX, CY - 8);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "13px monospace";
        ctx.fillText("Click or press Space to relaunch", CX, CY + 18);
      }
    }

    function loop() {
      update();
      draw();
      requestAnimationFrame(loop);
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (!alive) { reset(); return; }
      const rect = canvas.getBoundingClientRect();
      const dx = ((e.clientX - rect.left) / rect.width) * canvas.width - CX;
      const dy = ((e.clientY - rect.top) / rect.height) * canvas.height - CY;
      const dist = Math.hypot(dx, dy);
      let nearest = 0;
      let bestDiff = Infinity;
      RINGS.forEach((r, idx) => {
        const diff = Math.abs(dist - r);
        if (diff < bestDiff) { bestDiff = diff; nearest = idx; }
      });
      if (nearest === ringIndex) dir = -dir;
      else ringIndex = nearest;
    });

    window.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === " ") {
        e.preventDefault();
        if (!alive) reset();
        else dir = -dir;
      } else if (k === "arrowup" || k === "w") {
        e.preventDefault();
        ringIndex = Math.min(RINGS.length - 1, ringIndex + 1);
      } else if (k === "arrowdown" || k === "s") {
        e.preventDefault();
        ringIndex = Math.max(0, ringIndex - 1);
      } else if (k === "arrowleft" || k === "a") {
        dir = -1;
      } else if (k === "arrowright" || k === "d") {
        dir = 1;
      }
    });

    document.getElementById("restart").addEventListener("click", reset);
    reset();
    loop();
  </script>
</body>
</html>`;

const PUZZLE_2048_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>2048 Neon Puzzle</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: radial-gradient(circle at top, #1b1635 0%, #090b14 70%);
      color: #f8fafc;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      overflow: hidden;
      user-select: none;
    }
    .shell {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 14px;
    }
    .hud {
      width: min(400px, 100%);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
    }
    .hud strong { color: #f472b6; font-size: 16px; }
    canvas {
      width: min(400px, 100%);
      aspect-ratio: 1 / 1;
      border-radius: 16px;
      border: 1px solid rgba(244, 114, 182, 0.35);
      background: #11162a;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
      touch-action: none;
    }
    .bar {
      width: min(400px, 100%);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      color: #94a3b8;
      gap: 10px;
    }
    button {
      background: linear-gradient(135deg, #f472b6, #818cf8);
      color: #090b14;
      border: none;
      border-radius: 8px;
      padding: 6px 14px;
      font-weight: 700;
      font-family: inherit;
      cursor: pointer;
    }
    button:hover { filter: brightness(1.1); }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hud">
      <span>SCORE <strong id="score">0</strong></span>
      <span>BEST <strong id="best">0</strong></span>
    </div>
    <canvas id="grid" width="400" height="400"></canvas>
    <div class="bar">
      <button id="restart" type="button">New Game</button>
      <span>Arrow keys, WASD, or drag to slide</span>
    </div>
  </div>
  <script>
    const canvas = document.getElementById("grid");
    const ctx = canvas.getContext("2d");
    const scoreEl = document.getElementById("score");
    const bestEl = document.getElementById("best");
    const SIZE = 4;
    const GAP = 12;
    const TILE = (canvas.width - GAP * (SIZE + 1)) / SIZE;

    const COLORS = {
      0: ["#1a213d", "#475569"],
      2: ["#1e293b", "#e2e8f0"],
      4: ["#312e81", "#e0e7ff"],
      8: ["#0e7490", "#ecfeff"],
      16: ["#047857", "#ecfdf5"],
      32: ["#b45309", "#fffbeb"],
      64: ["#be123c", "#fff1f2"],
      128: ["#7e22ce", "#faf5ff"],
      256: ["#0284c7", "#f0f9ff"],
      512: ["#059669", "#ecfdf5"],
      1024: ["#d97706", "#fffbeb"],
      2048: ["#ec4899", "#ffffff"],
    };

    let board = [];
    let score = 0;
    let best = 0;
    let over = false;
    let won = false;
    let dragStart = null;

    function addRandomTile() {
      const empty = [];
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          if (board[r][c] === 0) empty.push([r, c]);
        }
      }
      if (empty.length === 0) return;
      const [r, c] = empty[Math.floor(Math.random() * empty.length)];
      board[r][c] = Math.random() < 0.9 ? 2 : 4;
    }

    function canMove() {
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          const v = board[r][c];
          if (v === 0) return true;
          if (c + 1 < SIZE && board[r][c + 1] === v) return true;
          if (r + 1 < SIZE && board[r + 1][c] === v) return true;
        }
      }
      return false;
    }

    function slideLine(line) {
      const compact = line.filter((v) => v !== 0);
      const out = [];
      for (let i = 0; i < compact.length; i++) {
        if (compact[i] === compact[i + 1]) {
          const merged = compact[i] * 2;
          out.push(merged);
          score += merged;
          if (score > best) best = score;
          if (merged === 2048) won = true;
          i += 1;
        } else {
          out.push(compact[i]);
        }
      }
      while (out.length < SIZE) out.push(0);
      return out;
    }

    function move(dir) {
      if (over) return;
      let changed = false;
      for (let i = 0; i < SIZE; i++) {
        let line = [];
        for (let j = 0; j < SIZE; j++) {
          if (dir === "left") line.push(board[i][j]);
          else if (dir === "right") line.push(board[i][SIZE - 1 - j]);
          else if (dir === "up") line.push(board[j][i]);
          else line.push(board[SIZE - 1 - j][i]);
        }
        const next = slideLine(line);
        for (let j = 0; j < SIZE; j++) {
          const r = dir === "left" || dir === "right" ? i : dir === "up" ? j : SIZE - 1 - j;
          const c = dir === "up" || dir === "down" ? i : dir === "left" ? j : SIZE - 1 - j;
          if (board[r][c] !== next[j]) {
            board[r][c] = next[j];
            changed = true;
          }
        }
      }
      if (changed) {
        addRandomTile();
        if (!canMove()) over = true;
        scoreEl.textContent = String(score);
        bestEl.textContent = String(best);
        draw();
      }
    }

    function drawRoundedRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function draw() {
      ctx.fillStyle = "#11162a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          const val = board[r][c];
          const [bg, fg] = COLORS[val] || ["#f43f5e", "#ffffff"];
          const x = GAP + c * (TILE + GAP);
          const y = GAP + r * (TILE + GAP);
          ctx.save();
          ctx.fillStyle = bg;
          if (val >= 128) {
            ctx.shadowColor = bg;
            ctx.shadowBlur = 14;
          }
          drawRoundedRect(x, y, TILE, TILE, 10);
          ctx.fill();
          ctx.restore();

          if (val !== 0) {
            ctx.fillStyle = fg;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = val >= 1000 ? "bold 24px monospace" : "bold 30px monospace";
            ctx.fillText(String(val), x + TILE / 2, y + TILE / 2 + 1);
          }
        }
      }

      if (over) {
        ctx.fillStyle = "rgba(9, 11, 20, 0.78)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "bold 24px monospace";
        ctx.fillText(won ? "2048 REACHED!" : "NO MOVES LEFT", canvas.width / 2, canvas.height / 2 - 12);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "13px monospace";
        ctx.fillText("Click New Game to play again", canvas.width / 2, canvas.height / 2 + 18);
      }
    }

    function reset() {
      board = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
      score = 0;
      over = false;
      won = false;
      addRandomTile();
      addRandomTile();
      scoreEl.textContent = "0";
      bestEl.textContent = String(best);
      draw();
    }

    window.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") { e.preventDefault(); move("left"); }
      else if (k === "arrowright" || k === "d") { e.preventDefault(); move("right"); }
      else if (k === "arrowup" || k === "w") { e.preventDefault(); move("up"); }
      else if (k === "arrowdown" || k === "s") { e.preventDefault(); move("down"); }
    });

    canvas.addEventListener("pointerdown", (e) => {
      dragStart = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener("pointerup", (e) => {
      if (!dragStart) return;
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      dragStart = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      if (Math.abs(dx) > Math.abs(dy)) move(dx > 0 ? "right" : "left");
      else move(dy > 0 ? "down" : "up");
    });

    document.getElementById("restart").addEventListener("click", reset);
    reset();
  </script>
</body>
</html>`;

export const GAME_STUDIO_TEMPLATES: ReadonlyArray<SpaceTemplate> = [
  {
    id: "neon-brick-breaker",
    kind: "game",
    title: m(msg("Neon Brick Breaker")),
    description: m(
      msg("Arcade brick breaker with glowing neon levels, particle bursts, and paddle physics."),
    ),
    language: "html",
    accentClassName: "from-sky-500/20 via-indigo-500/10 to-transparent",
    body: NEON_BRICK_BREAKER_HTML,
  },
  {
    id: "orbit-dodge",
    kind: "game",
    title: m(msg("Orbit Dodge")),
    description: m(
      msg("Switch orbital rings and flip direction to dodge hazards and collect glowing orbs."),
    ),
    language: "html",
    accentClassName: "from-cyan-500/20 via-purple-500/10 to-transparent",
    body: ORBIT_DODGE_HTML,
  },
  {
    id: "2048-sliding-puzzle",
    kind: "game",
    title: m(msg("2048 Sliding Puzzle")),
    description: m(msg("Dark neon 2048 tile puzzle with keyboard and pointer swipe controls.")),
    language: "html",
    accentClassName: "from-pink-500/20 via-violet-500/10 to-transparent",
    body: PUZZLE_2048_HTML,
  },
];

export interface GameStudioBarProps {
  readonly title: string;
  readonly onRestart: () => void;
  readonly onToggleFullscreen: () => void;
  readonly isFullscreen: boolean;
  readonly errorCount: number;
  readonly onFixErrors?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function GameStudioBar({
  title,
  onRestart,
  onToggleFullscreen,
  isFullscreen,
  errorCount,
  onFixErrors,
  className,
}: GameStudioBarProps) {
  const gt = useGT();

  return (
    <div
      role="toolbar"
      aria-label={gt`Game Studio controls`}
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-accent/40 px-3 py-1.5",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2.5 py-0.5 text-2xs font-semibold tracking-wide text-primary uppercase">
          <Gamepad2Icon className="size-3.5" />
          {gt`Game Studio`}
        </span>
        <span className="truncate text-xs font-medium text-foreground/90">{title}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {errorCount > 0 ? (
          <div className="inline-flex items-center gap-1.5">
            <span
              role="status"
              className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/12 px-2 py-0.5 text-2xs font-medium text-destructive"
            >
              <AlertTriangleIcon className="size-3" />
              {gt`${plural(
                { count: errorCount },
                {
                  one: part`${{ count: errorCount }} error`,
                  other: part`${{ count: errorCount }} errors`,
                },
              )}`}
            </span>
            {onFixErrors ? (
              <Button size="xs" variant="destructive-outline" onClick={onFixErrors}>
                <WrenchIcon className="size-3" />
                {gt`Fix error`}
              </Button>
            ) : null}
          </div>
        ) : null}

        <Button size="xs" variant="outline" onClick={onRestart}>
          <RotateCcwIcon className="size-3" />
          {gt`Restart game`}
        </Button>
        <Button size="xs" variant="outline" onClick={onToggleFullscreen}>
          {isFullscreen ? (
            <>
              <Minimize2Icon className="size-3" />
              {gt`Exit fullscreen`}
            </>
          ) : (
            <>
              <Maximize2Icon className="size-3" />
              {gt`Fullscreen`}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
