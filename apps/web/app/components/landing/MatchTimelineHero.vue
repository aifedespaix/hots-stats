<script setup lang="ts">
import { LANDING_MATCH as M } from "~/data/landing-match";

// Geometry of the 1200x420 drawing.
const X0 = 150;
const X1 = 1176;
const LEVEL_TOP = 76;
const LEVEL_BOTTOM = 250;
const MAX_LEVEL = 20;
const T = M.durationSeconds;

const x = (t: number) => X0 + (t / T) * (X1 - X0);
const yLevel = (level: number) => LEVEL_BOTTOM - ((level - 1) / (MAX_LEVEL - 1)) * (LEVEL_BOTTOM - LEVEL_TOP);

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Step path: a level holds until the next change, then jumps. */
function stepPath(column: 1 | 2): string {
  const pts = M.levels;
  let d = `M${x(pts[0]![0]).toFixed(1)},${yLevel(pts[0]![column]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    d += `H${x(p[0]).toFixed(1)}V${yLevel(p[column]).toFixed(1)}`;
  }
  return `${d}H${X1}`;
}
const minePath = stepPath(1);
const theirsPath = stepPath(2);

/** The band between both curves, tinted by whoever leads over that interval. */
const gapBands = M.levels
  .map((p, i) => {
    const end = M.levels[i + 1]?.[0] ?? T;
    const [t, mine, theirs] = p;
    if (mine === theirs) return null;
    const top = yLevel(Math.max(mine, theirs));
    const bottom = yLevel(Math.min(mine, theirs));
    return { x: x(t), width: x(end) - x(t), y: top, height: bottom - top, lead: mine > theirs ? "mine" : "theirs" };
  })
  .filter((band): band is NonNullable<typeof band> => band !== null);

const LANES = [
  { key: "deathsTheirs", label: "Morts adverses", y: 292, tone: "danger", kind: "tick" },
  { key: "deathsMine", label: "Tes morts", y: 318, tone: "info", kind: "tick" },
  { key: "structuresTheirs", label: "Structures adverses", y: 346, tone: "danger", kind: "square" },
  { key: "structuresMine", label: "Tes structures", y: 372, tone: "info", kind: "square" },
] as const;

const axisTicks = Array.from({ length: Math.floor(T / 120) + 1 }, (_, i) => i * 120);
const levelGrid = [5, 10, 15, 20];

const swingBand = { x: x(M.swing.from), width: x(M.swing.to) - x(M.swing.from) };
const leadPoint = { x: x(M.swing.leadAt), y: yLevel(17) };
const corePoint = { x: x(M.coreFallSeconds), y: LANES[2].y };

// Scrubbing: the pointer (or the arrow keys) reads the game at any second.
const cursor = ref<number | null>(null);
const svg = ref<SVGSVGElement | null>(null);

function levelsAt(t: number) {
  let current: readonly [number, number, number] = M.levels[0]!;
  for (const p of M.levels) {
    if (p[0] <= t) current = p;
    else break;
  }
  return current;
}
const countUpTo = (list: readonly number[], t: number) => list.filter((s) => s <= t).length;

const readout = computed(() => {
  if (cursor.value === null) return null;
  const t = cursor.value;
  const [, mine, theirs] = levelsAt(t);
  return {
    clock: clock(t),
    mine: Math.floor(mine),
    theirs: Math.floor(theirs),
    deathsMine: countUpTo(M.deathsMine, t),
    deathsTheirs: countUpTo(M.deathsTheirs, t),
    structuresMine: countUpTo(M.structuresMine, t),
    structuresTheirs: countUpTo(M.structuresTheirs, t) + (t >= M.coreFallSeconds ? 1 : 0),
  };
});

function onPointerMove(event: PointerEvent) {
  const el = svg.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const px = ((event.clientX - rect.left) / rect.width) * 1200;
  cursor.value = Math.min(T, Math.max(0, ((px - X0) / (X1 - X0)) * T));
}
function onKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 60 : 15;
  if (event.key === "ArrowRight") cursor.value = Math.min(T, (cursor.value ?? 0) + step);
  else if (event.key === "ArrowLeft") cursor.value = Math.max(0, (cursor.value ?? 0) - step);
  else if (event.key === "Escape") cursor.value = null;
  else return;
  event.preventDefault();
}
</script>

<template>
  <figure class="timeline">
    <div class="timeline__scroll">
      <svg
        ref="svg"
        viewBox="0 0 1200 420"
        class="timeline__svg"
        tabindex="0"
        role="img"
        aria-label="Chronologie réelle d'une partie sur Braxis Holdout : niveau moyen des deux équipes, morts, structures détruites. À 12 min 24, l'équipe du joueur a 4 niveaux d'avance ; un combat perdu (4 morts en 27 secondes) laisse les adversaires remonter, puis l'équipe gagne en détruisant le noyau à 15 min 50."
        @pointermove="onPointerMove"
        @pointerleave="cursor = null"
        @keydown="onKey"
        @blur="cursor = null"
      >
        <!-- level grid -->
        <g class="stroke-border" stroke-width="1" stroke-dasharray="2 5">
          <line v-for="level in levelGrid" :key="level" :x1="X0" :x2="X1" :y1="yLevel(level)" :y2="yLevel(level)" />
        </g>
        <g class="tl-label fill-muted" font-size="12" text-anchor="end">
          <text v-for="level in levelGrid" :key="level" :x="X0 - 14" :y="yLevel(level) + 4">niv. {{ level }}</text>
        </g>

        <!-- turning point: a lost fight -->
        <rect :x="swingBand.x" :width="swingBand.width" y="64" height="324" class="fill-accent" opacity="0.14" />

        <!-- who leads, interval by interval -->
        <rect
          v-for="(band, i) in gapBands"
          :key="i"
          :x="band.x"
          :y="band.y"
          :width="band.width"
          :height="band.height"
          :class="band.lead === 'mine' ? 'fill-info' : 'fill-danger'"
          opacity="0.16"
        />

        <path :d="theirsPath" pathLength="1" class="timeline__line stroke-danger" fill="none" stroke-width="2.5" />
        <path :d="minePath" pathLength="1" class="timeline__line timeline__line--late stroke-info" fill="none" stroke-width="2.5" />

        <!-- annotations -->
        <circle :cx="leadPoint.x" :cy="leadPoint.y" r="5" class="fill-background stroke-info" stroke-width="2" />
        <text :x="leadPoint.x - 14" y="44" text-anchor="end" font-size="15" class="tl-label fill-foreground font-heading" font-weight="500">
          12:24 · 4 niveaux d'avance
        </text>
        <text :x="swingBand.x + swingBand.width + 12" y="44" font-size="15" class="tl-label fill-accent font-heading" font-weight="500">
          4 morts en 27 s, ils remontent
        </text>

        <!-- event lanes -->
        <g v-for="lane in LANES" :key="lane.key">
          <text :x="X0 - 14" :y="lane.y + 4" text-anchor="end" font-size="12" class="tl-label fill-muted">{{ lane.label }}</text>
          <line :x1="X0" :x2="X1" :y1="lane.y" :y2="lane.y" class="stroke-border" stroke-width="1" />
          <template v-if="lane.kind === 'tick'">
            <line
              v-for="(s, i) in M[lane.key]"
              :key="i"
              :x1="x(s)"
              :x2="x(s)"
              :y1="lane.y - 8"
              :y2="lane.y + 8"
              stroke-width="2.5"
              stroke-linecap="round"
              :class="lane.tone === 'info' ? 'stroke-info' : 'stroke-danger'"
            />
          </template>
          <template v-else>
            <rect
              v-for="(s, i) in M[lane.key]"
              :key="i"
              :x="x(s) - 4.5"
              :y="lane.y - 4.5"
              width="9"
              height="9"
              rx="1.5"
              :class="lane.tone === 'info' ? 'fill-info' : 'fill-danger'"
            />
          </template>
        </g>
        <!-- the core -->
        <rect :x="corePoint.x - 8" :y="corePoint.y - 8" width="16" height="16" rx="2.5" class="fill-accent stroke-background" stroke-width="2" />

        <!-- time axis -->
        <g class="tl-axis fill-muted" font-size="12" text-anchor="middle">
          <text v-for="tick in axisTicks" :key="tick" :x="x(tick)" y="408">{{ clock(tick) }}</text>
        </g>

        <!-- scrub cursor -->
        <g v-if="cursor !== null" pointer-events="none">
          <line :x1="x(cursor)" :x2="x(cursor)" y1="60" y2="392" class="stroke-foreground" stroke-width="1.5" />
          <circle :cx="x(cursor)" :cy="yLevel(levelsAt(cursor)[1])" r="4.5" class="fill-info stroke-background" stroke-width="2" />
          <circle :cx="x(cursor)" :cy="yLevel(levelsAt(cursor)[2])" r="4.5" class="fill-danger stroke-background" stroke-width="2" />
        </g>
      </svg>
    </div>

    <figcaption class="timeline__caption">
      <ul class="timeline__legend" aria-hidden="true">
        <li><i class="timeline__swatch bg-info" />Ton équipe</li>
        <li><i class="timeline__swatch bg-danger" />Équipe adverse</li>
        <li><i class="timeline__swatch bg-accent" />Noyau détruit</li>
      </ul>
      <p v-if="readout" class="timeline__readout" aria-live="polite">
        <strong class="font-heading">{{ readout.clock }}</strong>
        <span>niveau <b class="text-info">{{ readout.mine }}</b> contre <b class="text-danger">{{ readout.theirs }}</b></span>
        <span>morts <b class="text-info">{{ readout.deathsMine }}</b> – <b class="text-danger">{{ readout.deathsTheirs }}</b></span>
        <span>structures tombées <b class="text-info">{{ readout.structuresMine }}</b> – <b class="text-danger">{{ readout.structuresTheirs }}</b></span>
      </p>
      <p v-else class="timeline__readout text-muted">
        Une vraie partie sur {{ M.mapName }}, 16:27, gagnée. Survole la chronologie (ou glisse le doigt) pour la rejouer.
      </p>
    </figcaption>
  </figure>
</template>

<style scoped>
.timeline__scroll {
  overflow-x: auto;
  scrollbar-width: thin;
}
.timeline__svg {
  display: block;
  width: 100%;
  height: auto;
  cursor: crosshair;
  touch-action: pan-y;
  border-radius: var(--radius-md);
}
/* Narrow screens: the whole chart fits the width, so only the axis stays as text. */
@media (max-width: 720px) {
  .timeline__svg .tl-label {
    display: none;
  }
  .timeline__svg .tl-axis {
    font-size: 26px;
  }
}
.timeline__svg:focus-visible {
  outline: 2px solid var(--color-brand);
  outline-offset: 4px;
}
.timeline__line {
  stroke-dasharray: 1;
  stroke-dashoffset: 0;
  animation: draw 1.6s cubic-bezier(0.65, 0, 0.35, 1) both;
}
.timeline__line--late {
  animation-delay: 0.25s;
}
@keyframes draw {
  from {
    stroke-dashoffset: 1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .timeline__line {
    animation: none;
  }
}
.timeline__caption {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.75rem 2rem;
  margin-top: 1rem;
  font-size: 0.9rem;
}
.timeline__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 1.25rem;
  list-style: none;
  margin: 0;
  padding: 0;
  color: var(--color-muted);
}
.timeline__legend li {
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 0.45rem;
}
.timeline__swatch {
  display: inline-block;
  width: 0.7rem;
  height: 0.7rem;
  border-radius: 2px;
}
.timeline__readout {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.5rem;
  margin: 0;
  min-height: 1.5rem;
  font-variant-numeric: tabular-nums;
}
</style>
