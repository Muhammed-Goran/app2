import {
  BBox,
  NestingResult,
  PackingOptions,
  PlacedPart,
  Point,
  RemnantRect,
  RotationMode,
  ShapeItem,
  SlabConfig,
  StrategyCandidate,
  SubContour,
} from '../types/nesting';
import {
  computeBBox,
  computeUsableRemnants,
  pointInPolygon,
  pointToSegmentDistSq,
  polygonCentroid,
  polygonsCollideOffset,
  rotatePoints,
  translatePoints,
} from './geometry';

function finalizeStrategyMetrics(
  slab: SlabConfig,
  placed: PlacedPart[],
  rem: {
    largest: RemnantRect | null;
    secondary: RemnantRect[];
    totalRemnantAreaMm2: number;
    usedWidthMm: number;
    usedHeightMm: number;
  }
) {
  const slabAreaMm2 = slab.widthMm * slab.heightMm;
  const partsAreaMm2 = placed.reduce((acc, p) => acc + p.areaMm2, 0);
  const totalRemnantAreaMm2 = rem.totalRemnantAreaMm2;
  const totalUnusableAreaMm2 = Math.max(0, slabAreaMm2 - partsAreaMm2 - totalRemnantAreaMm2);
  return {
    partsAreaMm2,
    largestRemnant: rem.largest,
    secondaryRemnants: rem.secondary,
    totalRemnantAreaMm2,
    totalUnusableAreaMm2,
    usedWidthMm: rem.usedWidthMm,
    usedHeightMm: rem.usedHeightMm,
  };
}

// --- Deterministic Polygon Simplification (Ramer-Douglas-Peucker) for Fast Collision Proxy ---
function simplifyPolygonRDP(points: Point[], epsilon: number): Point[] {
  if (points.length <= 16) return points;
  const rdp = (pts: Point[], eps: number): Point[] => {
    if (pts.length <= 2) return pts;
    const first = pts[0];
    const last = pts[pts.length - 1];
    let maxDistSq = 0;
    let index = 0;
    const epsSq = eps * eps;
    for (let i = 1; i < pts.length - 1; i++) {
      const dSq = pointToSegmentDistSq(pts[i].x, pts[i].y, first.x, first.y, last.x, last.y);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        index = i;
      }
    }
    if (maxDistSq > epsSq) {
      const left = rdp(pts.slice(0, index + 1), eps);
      const right = rdp(pts.slice(index), eps);
      return [...left.slice(0, -1), ...right];
    }
    return [first, last];
  };

  const closed = [...points, points[0]];
  const simplified = rdp(closed, epsilon);
  if (simplified.length > 3) simplified.pop();
  return simplified.length >= 3 ? simplified : points;
}

function buildCollisionProxy(vertices: Point[], bbox: BBox): Point[] {
  let eps = Math.max(0.35, Math.min(1.0, Math.max(bbox.width, bbox.height) * 0.002));
  let proxy = simplifyPolygonRDP(vertices, eps);
  if (proxy.length > 28) {
    const maxEps = Math.max(2.0, Math.max(bbox.width, bbox.height) * 0.015);
    while (proxy.length > 28 && eps < maxEps) {
      eps *= 1.6;
      proxy = simplifyPolygonRDP(vertices, eps);
    }
  }
  return proxy;
}

function getAllowedAngles(mode: RotationMode, allowRotation: boolean, coarsenFine = false): number[] {
  if (!allowRotation || mode === 'none') return [0];
  if (mode === '90') return [0, 90, 180, 270];
  if (mode === '180') return [0, 180];
  if (mode === '30' || (mode === '15' && coarsenFine)) {
    const arr: number[] = [];
    for (let a = 0; a < 360; a += 30) arr.push(a);
    return arr;
  }
  if (mode === '15') {
    const arr: number[] = [];
    for (let a = 0; a < 360; a += 15) arr.push(a);
    return arr;
  }
  return [0, 90, 180, 270];
}

function makeCirclePlaced(
  shape: ShapeItem,
  cx: number,
  cy: number,
  r: number,
  sequence: number
): PlacedPart {
  const x = cx - r;
  const y = cy - r;
  return {
    instanceId: `${shape.id}-${sequence}`,
    shapeId: shape.id,
    name: shape.name,
    kind: shape.kind,
    color: shape.color,
    sequence,
    x,
    y,
    angleDeg: 0,
    vertices: [],
    center: { x: cx, y: cy },
    circleRadiusMm: r,
    bbox: { minX: x, minY: y, maxX: x + 2 * r, maxY: y + 2 * r, width: 2 * r, height: 2 * r },
    areaMm2: shape.areaMm2,
  };
}

function rotatePointRaw(p: Point, angleDeg: number): Point {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

function rotateShapeRigid(
  shape: ShapeItem,
  angleDeg: number
): { vertices: Point[]; holes?: Point[][]; subContours?: SubContour[]; bbox: BBox } {
  if (Math.abs(angleDeg % 360) < 1e-7) {
    return {
      vertices: shape.vertices,
      holes: shape.holes,
      subContours: shape.subContours,
      bbox: shape.bbox,
    };
  }
  const rotVertsRaw = shape.vertices.map((p) => rotatePointRaw(p, angleDeg));
  const rotSubRaw = shape.subContours?.map((sc) => ({
    ...sc,
    vertices: sc.vertices.map((p) => rotatePointRaw(p, angleDeg)),
    holes: sc.holes?.map((h) => h.map((p) => rotatePointRaw(p, angleDeg))),
    circleCenter: sc.circleCenter ? rotatePointRaw(sc.circleCenter, angleDeg) : undefined,
  }));

  const allRawPts = rotSubRaw ? rotSubRaw.flatMap((sc) => sc.vertices) : rotVertsRaw;
  const rawBox = computeBBox(allRawPts);

  const vertices = translatePoints(rotVertsRaw, -rawBox.minX, -rawBox.minY);
  const holes = shape.holes?.map((h) =>
    translatePoints(
      h.map((p) => rotatePointRaw(p, angleDeg)),
      -rawBox.minX,
      -rawBox.minY
    )
  );
  const subContours = rotSubRaw?.map((sc) => ({
    ...sc,
    vertices: translatePoints(sc.vertices, -rawBox.minX, -rawBox.minY),
    holes: sc.holes?.map((h) => translatePoints(h, -rawBox.minX, -rawBox.minY)),
    circleCenter: sc.circleCenter
      ? { x: sc.circleCenter.x - rawBox.minX, y: sc.circleCenter.y - rawBox.minY }
      : undefined,
  }));

  return {
    vertices,
    holes,
    subContours,
    bbox: {
      minX: 0,
      minY: 0,
      maxX: rawBox.width,
      maxY: rawBox.height,
      width: rawBox.width,
      height: rawBox.height,
    },
  };
}

function makePolyPlaced(
  shape: ShapeItem,
  baseRotatedVertices: Point[],
  baseRotatedHoles: Point[][] | undefined,
  baseRotatedSubContours: SubContour[] | undefined,
  baseBBox: BBox,
  tx: number,
  ty: number,
  angleDeg: number,
  sequence: number
): PlacedPart {
  const vertices = translatePoints(baseRotatedVertices, tx, ty);
  const holes = baseRotatedHoles?.map((h) => translatePoints(h, tx, ty));
  const subContours = baseRotatedSubContours?.map((sc) => ({
    ...sc,
    vertices: translatePoints(sc.vertices, tx, ty),
    holes: sc.holes?.map((h) => translatePoints(h, tx, ty)),
    circleCenter: sc.circleCenter
      ? { x: sc.circleCenter.x + tx, y: sc.circleCenter.y + ty }
      : undefined,
  }));
  const bbox: BBox = {
    minX: tx,
    minY: ty,
    maxX: tx + baseBBox.width,
    maxY: ty + baseBBox.height,
    width: baseBBox.width,
    height: baseBBox.height,
  };
  const center = polygonCentroid(vertices);
  return {
    instanceId: `${shape.id}-${sequence}`,
    shapeId: shape.id,
    name: shape.name,
    kind: shape.kind,
    color: shape.color,
    sequence,
    x: tx,
    y: ty,
    angleDeg,
    vertices,
    holes,
    subContours,
    center,
    circleRadiusMm: shape.circleRadiusMm,
    bbox,
    areaMm2: shape.areaMm2,
  };
}

// ============================================================================
// 1. DETERMINISTIC ANALYTICAL CIRCLE PACKING (WITH TWO-TANGENT FILLER & CORNER BLOCKS)
// ============================================================================

function packCirclesAnalytical(
  shape: ShapeItem,
  slab: SlabConfig,
  options: PackingOptions
): StrategyCandidate[] {
  const r = shape.circleRadiusMm!;
  const d = 2 * r;
  const kerf = slab.kerfMm;
  const margin = slab.marginMm;
  const uMinX = margin;
  const uMinY = margin;
  const uMaxX = slab.widthMm - margin;
  const uMaxY = slab.heightMm - margin;
  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;

  const targetCount = shape.fillMax ? 4000 : Math.min(5000, Math.max(0, shape.quantity));
  const strategies: StrategyCandidate[] = [];

  if (uW < d || uH < d || targetCount === 0) {
    const emptyRem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, []);
    return [
      {
        id: 'circle-empty',
        label: 'No Fit',
        description: 'Circle diameter exceeds usable slab width or height.',
        placed: [],
        unplacedCount: shape.fillMax ? 0 : shape.quantity,
        totalRequested: shape.fillMax ? 0 : shape.quantity,
        ...finalizeStrategyMetrics(slab, [], emptyRem),
        computeTimeMs: 0,
      },
    ];
  }

  const pitch = d + kerf;
  const hexStep = pitch * (Math.sqrt(3) / 2);

  // Fast O(1) spatial-hash circle gap & two-tangent pocket filler
  const fillLeftoverCircles = (placed: PlacedPart[]) => {
    if (placed.length >= targetCount || placed.length >= 2500) return;

    const minCx = uMinX + r;
    const maxCx = uMaxX - r;
    const minCy = uMinY + r;
    const maxCy = uMaxY - r;
    const cellSize = Math.max(1, pitch);
    const grid = new Map<number, number[]>();
    const cellKey = (gx: number, gy: number) => ((gx + 2048) << 12) | (gy + 2048);

    const addToGrid = (idx: number, cx: number, cy: number) => {
      const gx = Math.floor((cx - uMinX) / cellSize);
      const gy = Math.floor((cy - uMinY) / cellSize);
      const k = cellKey(gx, gy);
      const bucket = grid.get(k);
      if (bucket) bucket.push(idx);
      else grid.set(k, [idx]);
    };

    for (let i = 0; i < placed.length; i++) {
      addToGrid(i, placed[i].center.x, placed[i].center.y);
    }

    const minDistSq = (pitch - 1e-4) * (pitch - 1e-4);
    const fitsCircle = (cx: number, cy: number): boolean => {
      if (cx < minCx - 1e-4 || cy < minCy - 1e-4 || cx > maxCx + 1e-4 || cy > maxCy + 1e-4) {
        return false;
      }
      const gx = Math.floor((cx - uMinX) / cellSize);
      const gy = Math.floor((cy - uMinY) / cellSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const bucket = grid.get(cellKey(gx + ox, gy + oy));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const c = placed[bucket[b]].center;
            const dx = cx - c.x;
            const dy = cy - c.y;
            if (dx * dx + dy * dy < minDistSq) return false;
          }
        }
      }
      return true;
    };

    const tryPush = (cx: number, cy: number): boolean => {
      if (placed.length >= targetCount) return false;
      if (!fitsCircle(cx, cy)) return false;
      const idx = placed.length;
      placed.push(makeCirclePlaced(shape, cx, cy, r, idx + 1));
      addToGrid(idx, cx, cy);
      return true;
    };

    // Pass 1: Exact Two-Tangent solver (Circle+Wall & Circle+Circle tangent intersections)
    const wallXs = [minCx, maxCx];
    const wallYs = [minCy, maxCy];
    const maxTouchDist = 2 * pitch - 1e-3;
    const maxTouchSq = maxTouchDist * maxTouchDist;

    let seedIdx = 0;
    const maxTangentSeeds = Math.min(2500, targetCount + 200);
    while (seedIdx < placed.length && placed.length < targetCount && placed.length < maxTangentSeeds) {
      const c1 = placed[seedIdx++].center;

      // Circle + vertical wall tangents
      for (const wx of wallXs) {
        const dx = wx - c1.x;
        if (Math.abs(dx) <= pitch + 1e-4) {
          const remSq = pitch * pitch - dx * dx;
          const dy = remSq > 0 ? Math.sqrt(remSq) : 0;
          tryPush(wx, c1.y + dy);
          if (dy > 1e-3) tryPush(wx, c1.y - dy);
        }
      }

      // Circle + horizontal wall tangents
      for (const wy of wallYs) {
        const dy = wy - c1.y;
        if (Math.abs(dy) <= pitch + 1e-4) {
          const remSq = pitch * pitch - dy * dy;
          const dx = remSq > 0 ? Math.sqrt(remSq) : 0;
          tryPush(c1.x + dx, wy);
          if (dx > 1e-3) tryPush(c1.x - dx, wy);
        }
      }

      // Circle + Circle exact two-tangent intersections using 5x5 spatial neighborhood
      const gx = Math.floor((c1.x - uMinX) / cellSize);
      const gy = Math.floor((c1.y - uMinY) / cellSize);
      for (let ox = -2; ox <= 2 && placed.length < targetCount; ox++) {
        for (let oy = -2; oy <= 2 && placed.length < targetCount; oy++) {
          const bucket = grid.get(cellKey(gx + ox, gy + oy));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length && placed.length < targetCount; b++) {
            const j = bucket[b];
            if (j === seedIdx - 1) continue;
            const c2 = placed[j].center;
            const dx = c2.x - c1.x;
            const dy = c2.y - c1.y;
            const dSq = dx * dx + dy * dy;
            if (dSq < 1e-6 || dSq > maxTouchSq) continue;
            const dist = Math.sqrt(dSq);
            const hSq = pitch * pitch - (dSq * 0.25);
            if (hSq < -1e-4) continue;
            const h = hSq > 0 ? Math.sqrt(hSq) : 0;
            const mx = (c1.x + c2.x) * 0.5;
            const my = (c1.y + c2.y) * 0.5;
            const ux = -dy / dist;
            const uy = dx / dist;
            tryPush(mx + ux * h, my + uy * h);
            if (h > 1e-3) tryPush(mx - ux * h, my - uy * h);
          }
        }
      }
    }

    // Pass 2: Orthogonal/Tail sweep in remaining right and bottom strips & edge margins
    if (placed.length < targetCount && placed.length < 2500) {
      let maxEdgeX = minCx;
      let maxEdgeY = minCy;
      for (const p of placed) {
        if (p.center.x > maxEdgeX) maxEdgeX = p.center.x;
        if (p.center.y > maxEdgeY) maxEdgeY = p.center.y;
      }
      const tailStep = Math.max(4, Math.min(pitch * 0.25, Math.hypot(uW, uH) / 180));
      // Check right strip near right boundary & bottom strip near bottom boundary first
      for (let cx = Math.max(minCx, maxEdgeX - pitch); cx <= maxCx + 1e-4 && placed.length < targetCount; cx += tailStep) {
        for (let cy = minCy; cy <= maxCy + 1e-4 && placed.length < targetCount; cy += tailStep) {
          tryPush(Math.min(maxCx, cx), cy);
        }
      }
      for (let cy = Math.max(minCy, maxEdgeY - pitch); cy <= maxCy + 1e-4 && placed.length < targetCount; cy += tailStep) {
        for (let cx = minCx; cx <= maxCx + 1e-4 && placed.length < targetCount; cx += tailStep) {
          tryPush(cx, Math.min(maxCy, cy));
        }
      }
    }
  };

  // Strategy 1: Hexagonal Column-Staggered (Left-Block -> Maximizes Right Contiguous Remnant)
  for (const shiftOdd of [true, false]) {
    const t0 = performance.now();
    const placed: PlacedPart[] = [];
    const maxCols = 1 + Math.floor((uW - d) / hexStep);

    for (let c = 0; c < maxCols && placed.length < targetCount; c++) {
      const cx = uMinX + r + c * hexStep;
      const isShifted = shiftOdd ? c % 2 === 1 : c % 2 === 0;
      const yOffset = isShifted ? pitch / 2 : 0;
      const availH = uH - yOffset;
      if (availH < d) continue;
      const rowsInCol = 1 + Math.floor((availH - d) / pitch);
      for (let row = 0; row < rowsInCol && placed.length < targetCount; row++) {
        const cy = uMinY + r + yOffset + row * pitch;
        if (cx + r <= uMaxX + 1e-6 && cy + r <= uMaxY + 1e-6) {
          placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
        }
      }
    }
    if (placed.length < targetCount) {
      fillLeftoverCircles(placed);
    }

    const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
    strategies.push({
      id: shiftOdd ? 'circle-hex-col' : 'circle-hex-col-alt',
      label: shiftOdd ? 'Hex Staggered (Left Block)' : 'Hex Staggered Alt (Left Block)',
      description:
        '60° hexagonal staggered columns with two-tangent pocket filling to maximize part count first, then preserve a clean right remnant.',
      placed,
      unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - placed.length),
      totalRequested: shape.fillMax ? placed.length : targetCount,
      ...finalizeStrategyMetrics(slab, placed, rem),
      computeTimeMs: Math.max(0.1, performance.now() - t0),
    });
  }

  // Strategy 2: Hexagonal Row-Staggered (Top-Block -> Maximizes Bottom Contiguous Remnant)
  for (const shiftOdd of [true, false]) {
    const t0 = performance.now();
    const placed: PlacedPart[] = [];
    const maxRows = 1 + Math.floor((uH - d) / hexStep);

    for (let row = 0; row < maxRows && placed.length < targetCount; row++) {
      const cy = uMinY + r + row * hexStep;
      const isShifted = shiftOdd ? row % 2 === 1 : row % 2 === 0;
      const xOffset = isShifted ? pitch / 2 : 0;
      const availW = uW - xOffset;
      if (availW < d) continue;
      const colsInRow = 1 + Math.floor((availW - d) / pitch);
      for (let c = 0; c < colsInRow && placed.length < targetCount; c++) {
        const cx = uMinX + r + xOffset + c * pitch;
        if (cx + r <= uMaxX + 1e-6 && cy + r <= uMaxY + 1e-6) {
          placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
        }
      }
    }
    if (placed.length < targetCount) {
      fillLeftoverCircles(placed);
    }

    const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
    strategies.push({
      id: shiftOdd ? 'circle-hex-row' : 'circle-hex-row-alt',
      label: shiftOdd ? 'Hex Staggered (Top Strip)' : 'Hex Staggered Alt (Top Strip)',
      description:
        '60° hexagonal staggered rows with two-tangent pocket filling along the top edge to maximize count and bottom remnant.',
      placed,
      unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - placed.length),
      totalRequested: shape.fillMax ? placed.length : targetCount,
      ...finalizeStrategyMetrics(slab, placed, rem),
      computeTimeMs: Math.max(0.1, performance.now() - t0),
    });
  }

  // Strategy 3: Rectangular Grid (Straight Bridge-Saw / Waterjet Matrix)
  {
    const t0 = performance.now();
    const placed: PlacedPart[] = [];
    const maxCols = 1 + Math.floor((uW - d) / pitch);
    const maxRows = 1 + Math.floor((uH - d) / pitch);

    const colsNeeded = Math.min(maxCols, Math.ceil(targetCount / Math.max(1, maxRows)));
    const rowsNeeded = Math.min(maxRows, Math.ceil(targetCount / Math.max(1, maxCols)));
    const rightRemArea = (uW - (d + (colsNeeded - 1) * pitch + kerf)) * uH;
    const bottomRemArea = uW * (uH - (d + (rowsNeeded - 1) * pitch + kerf));
    const fillColsFirst =
      options.preferDirection === 'left-block' ||
      (options.preferDirection === 'auto' && rightRemArea >= bottomRemArea);

    if (fillColsFirst) {
      for (let c = 0; c < maxCols && placed.length < targetCount; c++) {
        const cx = uMinX + r + c * pitch;
        for (let row = 0; row < maxRows && placed.length < targetCount; row++) {
          const cy = uMinY + r + row * pitch;
          placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
        }
      }
    } else {
      for (let row = 0; row < maxRows && placed.length < targetCount; row++) {
        const cy = uMinY + r + row * pitch;
        for (let c = 0; c < maxCols && placed.length < targetCount; c++) {
          const cx = uMinX + r + c * pitch;
          placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
        }
      }
    }

    const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
    strategies.push({
      id: 'circle-square-grid',
      label: 'Orthogonal Grid (Straight Cuts)',
      description: 'Aligned orthogonal rows and columns for straight-axis CNC or bridge-saw indexing.',
      placed,
      unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - placed.length),
      totalRequested: shape.fillMax ? placed.length : targetCount,
      ...finalizeStrategyMetrics(slab, placed, rem),
      computeTimeMs: Math.max(0.1, performance.now() - t0),
    });
  }

  // Strategy 4: Compact Corner Blocks (Col-Hex, Row-Hex, & Ortho Sub-Block) for finite targetCount
  if (!shape.fillMax && targetCount > 1 && targetCount <= 3500) {
    // 4A. Compact Hex-Column Sub-Rectangle
    {
      const t0 = performance.now();
      const maxCols = 1 + Math.floor((uW - d) / hexStep);
      const maxRows = 1 + Math.floor((uH - d) / pitch);
      const maxEvenR = uH >= d ? 1 + Math.floor((uH - d) / pitch) : 0;
      const maxOddR = uH - pitch / 2 >= d ? 1 + Math.floor((uH - pitch / 2 - d) / pitch) : 0;
      let bestSub: { cols: number; rows: number; remArea: number } | null = null;

      for (let cols = 1; cols <= maxCols; cols++) {
        const evenCols = Math.ceil(cols / 2);
        const oddCols = Math.floor(cols / 2);
        const cap = evenCols * maxEvenR + oddCols * maxOddR;
        if (cap < targetCount) continue;

        for (let rows = 1; rows <= maxRows; rows++) {
          const usedEven = Math.min(rows, maxEvenR);
          const usedOdd = Math.min(rows, maxOddR);
          const countAtRows = evenCols * usedEven + oddCols * usedOdd;
          if (countAtRows >= targetCount) {
            const maxBottom = Math.max(
              usedEven > 0 ? d + (usedEven - 1) * pitch : 0,
              oddCols > 0 && usedOdd > 0 ? pitch / 2 + d + (usedOdd - 1) * pitch : 0
            );
            const blockW = d + (cols - 1) * hexStep;
            const rightRem = Math.max(0, uW - blockW - kerf) * uH;
            const bottomRem = uW * Math.max(0, uH - maxBottom - kerf);
            const remArea = Math.max(rightRem, bottomRem);
            if (!bestSub || remArea > bestSub.remArea) {
              bestSub = { cols, rows, remArea };
            }
            break;
          }
        }
      }

      if (bestSub) {
        const placed: PlacedPart[] = [];
        for (let c = 0; c < bestSub.cols && placed.length < targetCount; c++) {
          const cx = uMinX + r + c * hexStep;
          const yOffset = c % 2 === 1 ? pitch / 2 : 0;
          for (let row = 0; row < bestSub.rows && placed.length < targetCount; row++) {
            const cy = uMinY + r + yOffset + row * pitch;
            if (cx + r <= uMaxX + 1e-6 && cy + r <= uMaxY + 1e-6) {
              placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
            }
          }
        }
        const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
        strategies.push({
          id: 'circle-compact-col',
          label: 'Compact Corner Block (Vert)',
          description: 'Fits all requested circles in a balanced vertical cluster to maximize the clean usable slab remnant.',
          placed,
          unplacedCount: Math.max(0, targetCount - placed.length),
          totalRequested: targetCount,
          ...finalizeStrategyMetrics(slab, placed, rem),
          computeTimeMs: Math.max(0.1, performance.now() - t0),
        });
      }
    }

    // 4B. Compact Hex-Row Sub-Rectangle
    {
      const t0 = performance.now();
      const maxRows = 1 + Math.floor((uH - d) / hexStep);
      const maxCols = 1 + Math.floor((uW - d) / pitch);
      const maxEvenC = uW >= d ? 1 + Math.floor((uW - d) / pitch) : 0;
      const maxOddC = uW - pitch / 2 >= d ? 1 + Math.floor((uW - pitch / 2 - d) / pitch) : 0;
      let bestSub: { cols: number; rows: number; remArea: number } | null = null;

      for (let rows = 1; rows <= maxRows; rows++) {
        const evenRows = Math.ceil(rows / 2);
        const oddRows = Math.floor(rows / 2);
        const cap = evenRows * maxEvenC + oddRows * maxOddC;
        if (cap < targetCount) continue;

        for (let cols = 1; cols <= maxCols; cols++) {
          const usedEven = Math.min(cols, maxEvenC);
          const usedOdd = Math.min(cols, maxOddC);
          const countAtCols = evenRows * usedEven + oddRows * usedOdd;
          if (countAtCols >= targetCount) {
            const maxRight = Math.max(
              usedEven > 0 ? d + (usedEven - 1) * pitch : 0,
              oddRows > 0 && usedOdd > 0 ? pitch / 2 + d + (usedOdd - 1) * pitch : 0
            );
            const blockH = d + (rows - 1) * hexStep;
            const rightRem = Math.max(0, uW - maxRight - kerf) * uH;
            const bottomRem = uW * Math.max(0, uH - blockH - kerf);
            const remArea = Math.max(rightRem, bottomRem);
            if (!bestSub || remArea > bestSub.remArea) {
              bestSub = { cols, rows, remArea };
            }
            break;
          }
        }
      }

      if (bestSub) {
        const placed: PlacedPart[] = [];
        for (let row = 0; row < bestSub.rows && placed.length < targetCount; row++) {
          const cy = uMinY + r + row * hexStep;
          const xOffset = row % 2 === 1 ? pitch / 2 : 0;
          for (let c = 0; c < bestSub.cols && placed.length < targetCount; c++) {
            const cx = uMinX + r + xOffset + c * pitch;
            if (cx + r <= uMaxX + 1e-6 && cy + r <= uMaxY + 1e-6) {
              placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
            }
          }
        }
        const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
        strategies.push({
          id: 'circle-compact-row',
          label: 'Compact Corner Block (Horiz)',
          description: 'Fits all requested circles in a balanced horizontal cluster to maximize bottom usable slab.',
          placed,
          unplacedCount: Math.max(0, targetCount - placed.length),
          totalRequested: targetCount,
          ...finalizeStrategyMetrics(slab, placed, rem),
          computeTimeMs: Math.max(0.1, performance.now() - t0),
        });
      }
    }

    // 4C. Compact Orthogonal Corner Block (minimizes bounding box for straight bridge-saw remnant)
    {
      const t0 = performance.now();
      const maxCols = 1 + Math.floor((uW - d) / pitch);
      const maxRows = 1 + Math.floor((uH - d) / pitch);
      if (maxCols * maxRows >= targetCount) {
        let bestOrtho: { cols: number; rows: number; remArea: number } | null = null;
        for (let cols = 1; cols <= maxCols; cols++) {
          const rows = Math.ceil(targetCount / cols);
          if (rows > maxRows) continue;
          const bw = d + (cols - 1) * pitch;
          const bh = d + (rows - 1) * pitch;
          const rightRem = Math.max(0, uW - bw - kerf) * uH;
          const bottomRem = uW * Math.max(0, uH - bh - kerf);
          const remArea = Math.max(rightRem, bottomRem);
          if (!bestOrtho || remArea > bestOrtho.remArea) {
            bestOrtho = { cols, rows, remArea };
          }
        }
        if (bestOrtho) {
          const placed: PlacedPart[] = [];
          const preferCols = (uW - (d + (bestOrtho.cols - 1) * pitch) - kerf) * uH >= uW * (uH - (d + (bestOrtho.rows - 1) * pitch) - kerf);
          if (preferCols) {
            for (let c = 0; c < bestOrtho.cols && placed.length < targetCount; c++) {
              const cx = uMinX + r + c * pitch;
              for (let row = 0; row < bestOrtho.rows && placed.length < targetCount; row++) {
                const cy = uMinY + r + row * pitch;
                placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
              }
            }
          } else {
            for (let row = 0; row < bestOrtho.rows && placed.length < targetCount; row++) {
              const cy = uMinY + r + row * pitch;
              for (let c = 0; c < bestOrtho.cols && placed.length < targetCount; c++) {
                const cx = uMinX + r + c * pitch;
                placed.push(makeCirclePlaced(shape, cx, cy, r, placed.length + 1));
              }
            }
          }
          const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
          strategies.push({
            id: 'circle-compact-ortho',
            label: 'Compact Straight Block',
            description: 'Packs set circles in an aligned straight-cut rectangle leaving the widest single bridge-saw offcut.',
            placed,
            unplacedCount: Math.max(0, targetCount - placed.length),
            totalRequested: targetCount,
            ...finalizeStrategyMetrics(slab, placed, rem),
            computeTimeMs: Math.max(0.1, performance.now() - t0),
          });
        }
      }
    }
  }

  return strategies;
}

// ============================================================================
// 2. DETERMINISTIC RECTANGLE MAXRECTS + HYBRID GUILLOTINE ENGINE
// ============================================================================

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function packRectanglesMaxRects(
  instances: { shape: ShapeItem; w: number; h: number; allowRot: boolean }[],
  slab: SlabConfig,
  heuristic: 'bssf' | 'blsf' | 'baf' | 'bl-x' | 'bl-y' | 'min-area' | 'cp',
  label: string,
  description: string,
  id: string
): StrategyCandidate {
  const t0 = performance.now();
  const margin = slab.marginMm;
  const kerf = slab.kerfMm;
  const uW = Math.max(0, slab.widthMm - 2 * margin);
  const uH = Math.max(0, slab.heightMm - 2 * margin);

  let freeRects: FreeRect[] = uW > 0 && uH > 0 ? [{ x: margin, y: margin, w: uW, h: uH }] : [];
  const placed: PlacedPart[] = [];
  let unplacedCount = 0;
  let currentMaxX = margin;
  let currentMaxY = margin;

  const minInstSide = instances.reduce(
    (m, inst) => Math.min(m, inst.allowRot ? Math.min(inst.w, inst.h) : inst.w, inst.allowRot ? Math.min(inst.w, inst.h) : inst.h),
    Infinity
  );

  for (const inst of instances) {
    let bestRect: { x: number; y: number; w: number; h: number; rotated: boolean } | null = null;
    let bestScore1 = Infinity;
    let bestScore2 = Infinity;

    const orientations: { w: number; h: number; rotated: boolean }[] = [{ w: inst.w, h: inst.h, rotated: false }];
    if (inst.allowRot && Math.abs(inst.w - inst.h) > 0.1) {
      orientations.push({ w: inst.h, h: inst.w, rotated: true });
    }

    for (const fr of freeRects) {
      for (const ori of orientations) {
        if (ori.w <= fr.w + 1e-6 && ori.h <= fr.h + 1e-6) {
          let s1 = 0;
          let s2 = 0;
          if (heuristic === 'bssf') {
            const remW = fr.w - ori.w;
            const remH = fr.h - ori.h;
            s1 = Math.min(remW, remH);
            s2 = Math.max(remW, remH);
          } else if (heuristic === 'blsf') {
            const remW = fr.w - ori.w;
            const remH = fr.h - ori.h;
            s1 = Math.max(remW, remH);
            s2 = Math.min(remW, remH);
          } else if (heuristic === 'baf') {
            s1 = fr.w * fr.h - ori.w * ori.h;
            s2 = Math.min(fr.w - ori.w, fr.h - ori.h);
          } else if (heuristic === 'bl-x') {
            s1 = Math.max(currentMaxX, fr.x + ori.w);
            s2 = fr.x + ori.w + fr.y * 0.01;
          } else if (heuristic === 'bl-y') {
            s1 = Math.max(currentMaxY, fr.y + ori.h);
            s2 = fr.y + ori.h + fr.x * 0.01;
          } else if (heuristic === 'min-area') {
            const nx = Math.max(currentMaxX, fr.x + ori.w) - margin;
            const ny = Math.max(currentMaxY, fr.y + ori.h) - margin;
            s1 = nx * ny;
            s2 = Math.min(fr.w - ori.w, fr.h - ori.h);
          } else {
            s1 = fr.y + fr.x;
            s2 = Math.min(fr.w - ori.w, fr.h - ori.h);
          }

          if (s1 < bestScore1 - 1e-6 || (Math.abs(s1 - bestScore1) < 1e-6 && s2 < bestScore2)) {
            bestScore1 = s1;
            bestScore2 = s2;
            bestRect = { x: fr.x, y: fr.y, w: ori.w, h: ori.h, rotated: ori.rotated };
          }
        }
      }
    }

    if (!bestRect) {
      unplacedCount++;
      continue;
    }

    const angle = bestRect.rotated ? 90 : 0;
    const rot =
      angle === 0 ? { vertices: inst.shape.vertices, bbox: inst.shape.bbox } : rotatePoints(inst.shape.vertices, angle);
    const rotHoles =
      angle === 0 ? inst.shape.holes : inst.shape.holes?.map((h) => rotatePoints(h, angle).vertices);

    placed.push(
      makePolyPlaced(
        inst.shape,
        rot.vertices,
        rotHoles,
        undefined,
        rot.bbox,
        bestRect.x,
        bestRect.y,
        angle,
        placed.length + 1
      )
    );
    if (bestRect.x + bestRect.w > currentMaxX) currentMaxX = bestRect.x + bestRect.w;
    if (bestRect.y + bestRect.h > currentMaxY) currentMaxY = bestRect.y + bestRect.h;

    const px1 = bestRect.x;
    const py1 = bestRect.y;
    const px2 = bestRect.x + bestRect.w + kerf;
    const py2 = bestRect.y + bestRect.h + kerf;

    const nextFree: FreeRect[] = [];
    for (const fr of freeRects) {
      const fx1 = fr.x;
      const fy1 = fr.y;
      const fx2 = fr.x + fr.w;
      const fy2 = fr.y + fr.h;

      if (px1 >= fx2 - 1e-6 || px2 <= fx1 + 1e-6 || py1 >= fy2 - 1e-6 || py2 <= fy1 + 1e-6) {
        nextFree.push(fr);
        continue;
      }

      if (px1 > fx1 + 1e-4) {
        const w = px1 - fx1;
        if (w >= minInstSide - 1e-4 && fr.h >= minInstSide - 1e-4) nextFree.push({ x: fx1, y: fy1, w, h: fr.h });
      }
      if (px2 < fx2 - 1e-4) {
        const w = fx2 - px2;
        if (w >= minInstSide - 1e-4 && fr.h >= minInstSide - 1e-4) nextFree.push({ x: px2, y: fy1, w, h: fr.h });
      }
      if (py1 > fy1 + 1e-4) {
        const h = py1 - fy1;
        if (fr.w >= minInstSide - 1e-4 && h >= minInstSide - 1e-4) nextFree.push({ x: fx1, y: fy1, w: fr.w, h });
      }
      if (py2 < fy2 - 1e-4) {
        const h = fy2 - py2;
        if (fr.w >= minInstSide - 1e-4 && h >= minInstSide - 1e-4) nextFree.push({ x: fx1, y: py2, w: fr.w, h });
      }
    }

    // Sort largest area first so containment check only compares against strictly larger rects (j < i)
    nextFree.sort((a, b) => b.w * b.h - a.w * a.h);
    const maxKept = 180;
    freeRects = [];
    for (let i = 0; i < nextFree.length && freeRects.length < maxKept; i++) {
      const a = nextFree[i];
      if (a.w < 1 || a.h < 1) continue;
      let contained = false;
      for (let j = 0; j < freeRects.length; j++) {
        const b = freeRects[j];
        if (
          a.x >= b.x - 1e-5 &&
          a.y >= b.y - 1e-5 &&
          a.x + a.w <= b.x + b.w + 1e-5 &&
          a.y + a.h <= b.y + b.h + 1e-5
        ) {
          contained = true;
          break;
        }
      }
      if (!contained) freeRects.push(a);
    }
  }

  const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);

  return {
    id,
    label,
    description,
    placed,
    unplacedCount,
    totalRequested: instances.length,
    ...finalizeStrategyMetrics(slab, placed, rem),
    computeTimeMs: Math.max(0.1, performance.now() - t0),
  };
}

/**
 * Deterministic 2-zone, 3-zone, 4-block Pinwheel, & Compact Sub-Grid guillotine packer
 * for homogeneous rectangles: evaluates both 0°+90° and 90°+0° orientations plus pinwheel splits.
 */
function packHomogeneousRectHybrid(
  shape: ShapeItem,
  slab: SlabConfig,
  allowRot: boolean
): StrategyCandidate[] {
  const t0 = performance.now();
  const margin = slab.marginMm;
  const kerf = slab.kerfMm;
  const uW = Math.max(0, slab.widthMm - 2 * margin);
  const uH = Math.max(0, slab.heightMm - 2 * margin);
  const w0 = shape.bbox.width;
  const h0 = shape.bbox.height;
  const targetCount = shape.fillMax ? 1500 : Math.min(4000, Math.max(0, shape.quantity));
  if (uW <= 0 || uH <= 0 || targetCount === 0) return [];

  const rot90 = rotatePoints(shape.vertices, 90);
  const rot90Holes = shape.holes?.map((h) => rotatePoints(h, 90).vertices);
  const w90 = rot90.bbox.width;
  const h90 = rot90.bbox.height;
  const canRotate = allowRot && Math.abs(w0 - h0) > 0.1;

  const stepW0 = w0 + kerf;
  const stepH0 = h0 + kerf;
  const stepW90 = w90 + kerf;
  const stepH90 = h90 + kerf;

  const fillRectBest = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    cap: number,
    out: PlacedPart[]
  ) => {
    if (out.length >= cap || rw <= 0 || rh <= 0) return;
    const f0 = rw >= w0 - 1e-4 && rh >= h0 - 1e-4
      ? (1 + Math.floor((rw - w0 + 1e-4) / stepW0)) * (1 + Math.floor((rh - h0 + 1e-4) / stepH0))
      : 0;
    const f90 = canRotate && rw >= w90 - 1e-4 && rh >= h90 - 1e-4
      ? (1 + Math.floor((rw - w90 + 1e-4) / stepW90)) * (1 + Math.floor((rh - h90 + 1e-4) / stepH90))
      : 0;
    if (f0 === 0 && f90 === 0) return;
    const use90 = f90 > f0;
    const pw = use90 ? w90 : w0;
    const ph = use90 ? h90 : h0;
    const sw = use90 ? stepW90 : stepW0;
    const sh = use90 ? stepH90 : stepH0;
    const verts = use90 ? rot90.vertices : shape.vertices;
    const holes = use90 ? rot90Holes : shape.holes;
    const bbox = use90 ? rot90.bbox : shape.bbox;
    const ang = use90 ? 90 : 0;
    const cols = 1 + Math.floor((rw - pw + 1e-4) / sw);
    const rows = 1 + Math.floor((rh - ph + 1e-4) / sh);
    for (let c = 0; c < cols && out.length < cap; c++) {
      for (let r = 0; r < rows && out.length < cap; r++) {
        out.push(makePolyPlaced(shape, verts, holes, undefined, bbox, rx + c * sw, ry + r * sh, ang, out.length + 1));
      }
    }
  };

  const out: StrategyCandidate[] = [];
  const orients: { wA: number; hA: number; swA: number; shA: number; angA: number; vA: Point[]; holesA?: Point[][]; boxA: BBox; wB: number; hB: number; swB: number; shB: number; angB: number; vB: Point[]; holesB?: Point[][]; boxB: BBox; tag: string }[] = [
    {
      wA: w0, hA: h0, swA: stepW0, shA: stepH0, angA: 0, vA: shape.vertices, holesA: shape.holes, boxA: shape.bbox,
      wB: w90, hB: h90, swB: stepW90, shB: stepH90, angB: 90, vB: rot90.vertices, holesB: rot90Holes, boxB: rot90.bbox,
      tag: '0-90',
    },
  ];
  if (canRotate) {
    orients.push({
      wA: w90, hA: h90, swA: stepW90, shA: stepH90, angA: 90, vA: rot90.vertices, holesA: rot90Holes, boxA: rot90.bbox,
      wB: w0, hB: h0, swB: stepW0, shB: stepH0, angB: 0, vB: shape.vertices, holesB: shape.holes, boxB: shape.bbox,
      tag: '90-0',
    });
  }

  for (const cfg of orients) {
    const maxColsA = cfg.wA <= uW && cfg.hA <= uH ? 1 + Math.floor((uW - cfg.wA) / cfg.swA) : 0;
    const maxRowsA = cfg.wA <= uW && cfg.hA <= uH ? 1 + Math.floor((uH - cfg.hA) / cfg.shA) : 0;

    interface GridPlan {
      mode: 'vsplit' | 'hsplit';
      n1A: number;
      n2A: number;
      n1B: number;
      n2B: number;
      cap: number;
      remEst: number;
    }

    let bestV: GridPlan | null = null;
    let bestH: GridPlan | null = null;

    for (let c0 = 0; c0 <= maxColsA; c0++) {
      const usedW0 = c0 === 0 ? 0 : c0 * cfg.swA;
      const cap0 = c0 * maxRowsA;
      let cB = 0;
      let rB = 0;
      if (canRotate) {
        const remW = uW - usedW0;
        if (remW >= cfg.wB && uH >= cfg.hB) {
          cB = 1 + Math.floor((remW - cfg.wB) / cfg.swB);
          rB = 1 + Math.floor((uH - cfg.hB) / cfg.shB);
        }
      }
      const totalCap = cap0 + cB * rB;
      const totalUsedW = cB > 0 ? usedW0 + cB * cfg.wB + (cB - 1) * kerf : c0 > 0 ? c0 * cfg.wA + (c0 - 1) * kerf : 0;
      const remEst = Math.max(0, uW - totalUsedW - (totalUsedW > 0 ? kerf : 0)) * uH;
      const effCap = Math.min(targetCount, totalCap);
      if (
        !bestV ||
        effCap > Math.min(targetCount, bestV.cap) ||
        (effCap === Math.min(targetCount, bestV.cap) && remEst > bestV.remEst)
      ) {
        bestV = { mode: 'vsplit', n1A: c0, n2A: maxRowsA, n1B: cB, n2B: rB, cap: totalCap, remEst };
      }
    }

    for (let r0 = 0; r0 <= maxRowsA; r0++) {
      const usedH0 = r0 === 0 ? 0 : r0 * cfg.shA;
      const cap0 = maxColsA * r0;
      let cB = 0;
      let rB = 0;
      if (canRotate) {
        const remH = uH - usedH0;
        if (uW >= cfg.wB && remH >= cfg.hB) {
          cB = 1 + Math.floor((uW - cfg.wB) / cfg.swB);
          rB = 1 + Math.floor((remH - cfg.hB) / cfg.shB);
        }
      }
      const totalCap = cap0 + cB * rB;
      const totalUsedH = rB > 0 ? usedH0 + rB * cfg.hB + (rB - 1) * kerf : r0 > 0 ? r0 * cfg.hA + (r0 - 1) * kerf : 0;
      const remEst = uW * Math.max(0, uH - totalUsedH - (totalUsedH > 0 ? kerf : 0));
      const effCap = Math.min(targetCount, totalCap);
      if (
        !bestH ||
        effCap > Math.min(targetCount, bestH.cap) ||
        (effCap === Math.min(targetCount, bestH.cap) && remEst > bestH.remEst)
      ) {
        bestH = { mode: 'hsplit', n1A: maxColsA, n2A: r0, n1B: cB, n2B: rB, cap: totalCap, remEst };
      }
    }

    for (const plan of [bestV, bestH]) {
      if (!plan || plan.cap === 0) continue;
      const placed: PlacedPart[] = [];

      if (plan.mode === 'vsplit') {
        for (let c = 0; c < plan.n1A && placed.length < targetCount; c++) {
          for (let r = 0; r < plan.n2A && placed.length < targetCount; r++) {
            placed.push(
              makePolyPlaced(shape, cfg.vA, cfg.holesA, undefined, cfg.boxA, margin + c * cfg.swA, margin + r * cfg.shA, cfg.angA, placed.length + 1)
            );
          }
        }
        const startX = margin + plan.n1A * cfg.swA;
        for (let c = 0; c < plan.n1B && placed.length < targetCount; c++) {
          for (let r = 0; r < plan.n2B && placed.length < targetCount; r++) {
            placed.push(
              makePolyPlaced(shape, cfg.vB, cfg.holesB, undefined, cfg.boxB, startX + c * cfg.swB, margin + r * cfg.shB, cfg.angB, placed.length + 1)
            );
          }
        }
      } else {
        for (let r = 0; r < plan.n2A && placed.length < targetCount; r++) {
          for (let c = 0; c < plan.n1A && placed.length < targetCount; c++) {
            placed.push(
              makePolyPlaced(shape, cfg.vA, cfg.holesA, undefined, cfg.boxA, margin + c * cfg.swA, margin + r * cfg.shA, cfg.angA, placed.length + 1)
            );
          }
        }
        const startY = margin + plan.n2A * cfg.shA;
        for (let r = 0; r < plan.n2B && placed.length < targetCount; r++) {
          for (let c = 0; c < plan.n1B && placed.length < targetCount; c++) {
            placed.push(
              makePolyPlaced(shape, cfg.vB, cfg.holesB, undefined, cfg.boxB, margin + c * cfg.swB, startY + r * cfg.shB, cfg.angB, placed.length + 1)
            );
          }
        }
      }

      const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);
      out.push({
        id: `rect-hybrid-${cfg.tag}-${plan.mode}`,
        label: plan.mode === 'vsplit' ? `2-Zone Bridge Saw (${cfg.tag} V)` : `2-Zone Bridge Saw (${cfg.tag} H)`,
        description:
          'Deterministic 2-zone straight guillotine split combining 0° and 90° strips to maximize fit count and straight-cut remnants.',
        placed,
        unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - placed.length),
        totalRequested: shape.fillMax ? placed.length : targetCount,
        ...finalizeStrategyMetrics(slab, placed, rem),
        computeTimeMs: Math.max(0.1, performance.now() - t0),
      });

      // Multi-zone residual strip filling (bottom under Zone A & B, plus far right/bottom residual)
      if (placed.length < targetCount && canRotate) {
        const extraPlaced = [...placed];
        const residualRegions: FreeRect[] = [];
        if (plan.mode === 'vsplit') {
          const zoneAW = plan.n1A * cfg.swA;
          const zoneAH = plan.n2A * cfg.shA;
          const zoneBW = plan.n1B * cfg.swB;
          const zoneBH = plan.n2B * cfg.shB;
          if (plan.n1A > 0 && uH - zoneAH >= Math.min(h0, h90)) {
            residualRegions.push({ x: margin, y: margin + zoneAH, w: Math.max(0, zoneAW - kerf), h: uH - zoneAH });
          }
          if (plan.n1B > 0 && uH - zoneBH >= Math.min(h0, h90)) {
            residualRegions.push({ x: margin + zoneAW, y: margin + zoneBH, w: Math.max(0, uW - zoneAW), h: uH - zoneBH });
          }
          if (uW - (zoneAW + zoneBW) >= Math.min(w0, w90)) {
            residualRegions.push({ x: margin + zoneAW + zoneBW, y: margin, w: uW - zoneAW - zoneBW, h: uH });
          }
        } else {
          const zoneAW = plan.n1A * cfg.swA;
          const zoneAH = plan.n2A * cfg.shA;
          const zoneBW = plan.n1B * cfg.swB;
          const zoneBH = plan.n2B * cfg.shB;
          if (plan.n2A > 0 && uW - zoneAW >= Math.min(w0, w90)) {
            residualRegions.push({ x: margin + zoneAW, y: margin, w: uW - zoneAW, h: Math.max(0, zoneAH - kerf) });
          }
          if (plan.n2B > 0 && uW - zoneBW >= Math.min(w0, w90)) {
            residualRegions.push({ x: margin + zoneBW, y: margin + zoneAH, w: uW - zoneBW, h: Math.max(0, uH - zoneAH) });
          }
          if (uH - (zoneAH + zoneBH) >= Math.min(h0, h90)) {
            residualRegions.push({ x: margin, y: margin + zoneAH + zoneBH, w: uW, h: uH - zoneAH - zoneBH });
          }
        }

        for (const reg of residualRegions) {
          fillRectBest(reg.x, reg.y, reg.w, reg.h, targetCount, extraPlaced);
        }

        if (extraPlaced.length > placed.length) {
          const extraRem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, extraPlaced);
          out.push({
            id: `rect-hybrid3-${cfg.tag}-${plan.mode}`,
            label: plan.mode === 'vsplit' ? `3-Zone Max Hybrid (${cfg.tag} V)` : `3-Zone Max Hybrid (${cfg.tag} H)`,
            description:
              'Combines 0°/90° guillotine zones plus residual edge-strip packing to maximize total piece count.',
            placed: extraPlaced,
            unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - extraPlaced.length),
            totalRequested: shape.fillMax ? extraPlaced.length : targetCount,
            ...finalizeStrategyMetrics(slab, extraPlaced, extraRem),
            computeTimeMs: Math.max(0.1, performance.now() - t0),
          });
        }
      }
    }
  }

  // 4-Quadrant Guillotine Pinwheel Solver (cuts slab into 4 independent optimal rectangles around (sx, sy))
  if (canRotate) {
    const tPin = performance.now();
    const xCands = new Set<number>();
    const yCands = new Set<number>();
    for (let k = 1; k <= 12; k++) {
      if (k * stepW0 < uW) xCands.add(k * stepW0);
      if (k * stepW90 < uW) xCands.add(k * stepW90);
      if (k * stepH0 < uH) yCands.add(k * stepH0);
      if (k * stepH90 < uH) yCands.add(k * stepH90);
    }

    const bestCapInRect = (rw: number, rh: number) => {
      if (rw <= 0 || rh <= 0) return 0;
      const f0 = rw >= w0 - 1e-4 && rh >= h0 - 1e-4
        ? (1 + Math.floor((rw - w0 + 1e-4) / stepW0)) * (1 + Math.floor((rh - h0 + 1e-4) / stepH0))
        : 0;
      const f90 = rw >= w90 - 1e-4 && rh >= h90 - 1e-4
        ? (1 + Math.floor((rw - w90 + 1e-4) / stepW90)) * (1 + Math.floor((rh - h90 + 1e-4) / stepH90))
        : 0;
      return Math.max(f0, f90);
    };

    let bestQuad: { sx: number; sy: number; cap: number } | null = null;
    for (const sx of xCands) {
      for (const sy of yCands) {
        const cap =
          bestCapInRect(sx - kerf, sy - kerf) +
          bestCapInRect(uW - sx, sy - kerf) +
          bestCapInRect(sx - kerf, uH - sy) +
          bestCapInRect(uW - sx, uH - sy);
        if (!bestQuad || cap > bestQuad.cap) {
          bestQuad = { sx, sy, cap };
        }
      }
    }

    if (bestQuad && bestQuad.cap > 0) {
      const qPlaced: PlacedPart[] = [];
      const { sx, sy } = bestQuad;
      fillRectBest(margin, margin, sx - kerf, sy - kerf, targetCount, qPlaced);
      fillRectBest(margin + sx, margin, uW - sx, sy - kerf, targetCount, qPlaced);
      fillRectBest(margin, margin + sy, sx - kerf, uH - sy, targetCount, qPlaced);
      fillRectBest(margin + sx, margin + sy, uW - sx, uH - sy, targetCount, qPlaced);
      const qRem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, qPlaced);
      out.push({
        id: 'rect-hybrid-4quad',
        label: '4-Block Quadrant Matrix',
        description: 'Partitions the slab into 4 straight-cut quadrants, orienting each quadrant for maximum capacity.',
        placed: qPlaced,
        unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - qPlaced.length),
        totalRequested: shape.fillMax ? qPlaced.length : targetCount,
        ...finalizeStrategyMetrics(slab, qPlaced, qRem),
        computeTimeMs: Math.max(0.1, performance.now() - tPin),
      });
    }
  }

  // Exact Compact Sub-Grid Block for finite quantities (maximizes single clean offcut remnant)
  if (!shape.fillMax && targetCount >= 2 && targetCount <= 2500) {
    const tComp = performance.now();
    let bestBlock: {
      cols: number;
      rows: number;
      ang: number;
      pw: number;
      ph: number;
      sw: number;
      sh: number;
      verts: Point[];
      holes?: Point[][];
      box: BBox;
      remArea: number;
      preferCols: boolean;
    } | null = null;

    const testOrients = [
      { ang: 0, pw: w0, ph: h0, sw: stepW0, sh: stepH0, verts: shape.vertices, holes: shape.holes, box: shape.bbox },
      ...(canRotate
        ? [{ ang: 90, pw: w90, ph: h90, sw: stepW90, sh: stepH90, verts: rot90.vertices, holes: rot90Holes, box: rot90.bbox }]
        : []),
    ];

    for (const o of testOrients) {
      if (o.pw > uW + 1e-4 || o.ph > uH + 1e-4) continue;
      const mC = 1 + Math.floor((uW - o.pw + 1e-4) / o.sw);
      const mR = 1 + Math.floor((uH - o.ph + 1e-4) / o.sh);
      if (mC * mR < targetCount) continue;

      for (let cols = 1; cols <= mC; cols++) {
        const rows = Math.ceil(targetCount / cols);
        if (rows > mR) continue;
        const bw = o.pw + (cols - 1) * o.sw;
        const bh = o.ph + (rows - 1) * o.sh;
        const rightRem = Math.max(0, uW - bw - kerf) * uH;
        const bottomRem = uW * Math.max(0, uH - bh - kerf);
        const remArea = Math.max(rightRem, bottomRem);
        if (!bestBlock || remArea > bestBlock.remArea) {
          bestBlock = {
            cols,
            rows,
            ...o,
            remArea,
            preferCols: rightRem >= bottomRem,
          };
        }
      }
    }

    if (bestBlock) {
      const cPlaced: PlacedPart[] = [];
      if (bestBlock.preferCols) {
        for (let c = 0; c < bestBlock.cols && cPlaced.length < targetCount; c++) {
          for (let r = 0; r < bestBlock.rows && cPlaced.length < targetCount; r++) {
            cPlaced.push(
              makePolyPlaced(
                shape,
                bestBlock.verts,
                bestBlock.holes,
                undefined,
                bestBlock.box,
                margin + c * bestBlock.sw,
                margin + r * bestBlock.sh,
                bestBlock.ang,
                cPlaced.length + 1
              )
            );
          }
        }
      } else {
        for (let r = 0; r < bestBlock.rows && cPlaced.length < targetCount; r++) {
          for (let c = 0; c < bestBlock.cols && cPlaced.length < targetCount; c++) {
            cPlaced.push(
              makePolyPlaced(
                shape,
                bestBlock.verts,
                bestBlock.holes,
                undefined,
                bestBlock.box,
                margin + c * bestBlock.sw,
                margin + r * bestBlock.sh,
                bestBlock.ang,
                cPlaced.length + 1
              )
            );
          }
        }
      }
      const cRem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, cPlaced);
      out.push({
        id: 'rect-compact-cluster',
        label: 'Compact Corner Block',
        description: `Fits all ${targetCount} panels into the tightest ${bestBlock.cols}×${bestBlock.rows} straight-cut block to maximize remnant size.`,
        placed: cPlaced,
        unplacedCount: Math.max(0, targetCount - cPlaced.length),
        totalRequested: targetCount,
        ...finalizeStrategyMetrics(slab, cPlaced, cRem),
        computeTimeMs: Math.max(0.1, performance.now() - tComp),
      });
    }
  }

  return out;
}

// ============================================================================
// 3. ENHANCED INTERLOCKING PAIR & TILING SOLVER + REMAINDER GAP FILLER
// ============================================================================

function findInterlockingPairAndTile(
  shape: ShapeItem,
  slab: SlabConfig,
  options: PackingOptions
): StrategyCandidate[] {
  const targetCount = shape.fillMax ? 1500 : Math.max(0, shape.quantity);
  if (targetCount === 0) return [];

  const margin = slab.marginMm;
  const kerf = slab.kerfMm;
  const uMinX = margin;
  const uMinY = margin;
  const uMaxX = slab.widthMm - margin;
  const uMaxY = slab.heightMm - margin;
  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;

  const allowed = getAllowedAngles(options.rotationMode, shape.allowRotation);
  const testAngles = shape.allowRotation
    ? Array.from(new Set([...allowed, 0, 90, 180, 270])).slice(0, 24)
    : [0];

  const baseSimple = buildCollisionProxy(shape.vertices, shape.bbox);

  interface PairConfig {
    a1: number;
    a2: number;
    dx: number;
    dy: number;
    pairW: number;
    pairH: number;
    density: number;
    estCap: number;
  }

  const bestPairs: {
    overall: PairConfig | null;
    horiz: PairConfig | null;
    vert: PairConfig | null;
    horizCap: PairConfig | null;
    vertCap: PairConfig | null;
  } = {
    overall: null,
    horiz: null,
    vert: null,
    horizCap: null,
    vertCap: null,
  };

  const primaryAngles = shape.allowRotation
    ? Array.from(
        new Set([0, 90, 180, 270, 15, 30, 45, 60, 75, 120, 135, 150].filter((a) => testAngles.includes(a) || a === 0))
      ).slice(0, 8)
    : [0];

  const tryOffsets = [-0.3, -0.15, 0, 0.15, 0.3, 0.45, 0.5, 0.6, 0.75, 0.9, 1.05];

  const estimateSlabCap = (pairW: number, pairH: number) => {
    if (pairW > uW + 1e-4 || pairH > uH + 1e-4) return 0;
    const cols = 1 + Math.floor((uW - pairW) / Math.max(15, pairW * 0.78 + kerf));
    const rows = 1 + Math.floor((uH - pairH) / Math.max(15, pairH * 0.78 + kerf));
    return cols * rows * 2;
  };

  const considerPair = (cand: PairConfig) => {
    if (!bestPairs.overall || cand.density > bestPairs.overall.density + 1e-4) {
      bestPairs.overall = cand;
    }
    if (cand.a1 === 0 || cand.a1 === 180) {
      if (!bestPairs.horiz || cand.density > bestPairs.horiz.density + 1e-4) {
        bestPairs.horiz = cand;
      }
      if (
        !bestPairs.horizCap ||
        cand.estCap > bestPairs.horizCap.estCap ||
        (cand.estCap === bestPairs.horizCap.estCap && cand.density > bestPairs.horizCap.density)
      ) {
        bestPairs.horizCap = cand;
      }
    }
    if (cand.a1 === 90 || cand.a1 === 270) {
      if (!bestPairs.vert || cand.density > bestPairs.vert.density + 1e-4) {
        bestPairs.vert = cand;
      }
      if (
        !bestPairs.vertCap ||
        cand.estCap > bestPairs.vertCap.estCap ||
        (cand.estCap === bestPairs.vertCap.estCap && cand.density > bestPairs.vertCap.density)
      ) {
        bestPairs.vertCap = cand;
      }
    }
  };

  for (const a1 of primaryAngles) {
    const r1 = rotatePoints(baseSimple, a1);
    for (const a2 of testAngles) {
      const r2 = rotatePoints(baseSimple, a2);

      for (const frac of tryOffsets) {
        // A. Horizontal mate: offset Y, binary search tightest X
        {
          const ty = frac * r1.bbox.height - r2.bbox.height * 0.25;
          let lo = -r2.bbox.width;
          let hi = r1.bbox.width + kerf + 2;
          for (let iter = 0; iter < 15; iter++) {
            const mid = (lo + hi) / 2;
            const p2Box: BBox = {
              minX: mid,
              minY: ty,
              maxX: mid + r2.bbox.width,
              maxY: ty + r2.bbox.height,
              width: r2.bbox.width,
              height: r2.bbox.height,
            };
            if (polygonsCollideOffset(r2.vertices, mid, ty, p2Box, r1.vertices, r1.bbox, kerf)) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          const minX1 = Math.min(0, hi);
          const minY1 = Math.min(0, ty);
          const maxX1 = Math.max(r1.bbox.width, hi + r2.bbox.width);
          const maxY1 = Math.max(r1.bbox.height, ty + r2.bbox.height);
          const pairW = maxX1 - minX1;
          const pairH = maxY1 - minY1;
          const density = (2 * shape.areaMm2) / (pairW * pairH);
          const estCap = estimateSlabCap(pairW, pairH);
          considerPair({ a1, a2, dx: hi, dy: ty, pairW, pairH, density, estCap });
        }

        // B. Vertical mate: offset X, binary search tightest Y
        {
          const tx = frac * r1.bbox.width - r2.bbox.width * 0.25;
          let lo = -r2.bbox.height;
          let hi = r1.bbox.height + kerf + 2;
          for (let iter = 0; iter < 15; iter++) {
            const mid = (lo + hi) / 2;
            const p2Box: BBox = {
              minX: tx,
              minY: mid,
              maxX: tx + r2.bbox.width,
              maxY: mid + r2.bbox.height,
              width: r2.bbox.width,
              height: r2.bbox.height,
            };
            if (polygonsCollideOffset(r2.vertices, tx, mid, p2Box, r1.vertices, r1.bbox, kerf)) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          const minX1 = Math.min(0, tx);
          const minY1 = Math.min(0, hi);
          const maxX1 = Math.max(r1.bbox.width, tx + r2.bbox.width);
          const maxY1 = Math.max(r1.bbox.height, hi + r2.bbox.height);
          const pairW = maxX1 - minX1;
          const pairH = maxY1 - minY1;
          const density = (2 * shape.areaMm2) / (pairW * pairH);
          const estCap = estimateSlabCap(pairW, pairH);
          considerPair({ a1, a2, dx: tx, dy: hi, pairW, pairH, density, estCap });
        }
      }
    }
  }

  const rawPairPool: PairConfig[] = [];
  const seenSig = new Set<string>();
  for (const p of [bestPairs.overall, bestPairs.horiz, bestPairs.vert, bestPairs.horizCap, bestPairs.vertCap]) {
    if (!p) continue;
    const sig = `${p.a1}:${p.a2}:${Math.round(p.pairW)}x${Math.round(p.pairH)}`;
    if (!seenSig.has(sig)) {
      seenSig.add(sig);
      rawPairPool.push(p);
    }
  }

  if (rawPairPool.length === 0) return [];

  // 2D local coordinate refinement on selected candidate pairs so concave teeth lock even tighter
  const pairPool: PairConfig[] = rawPairPool.map((pair) => {
    const r1 = rotatePoints(baseSimple, pair.a1);
    const r2 = rotatePoints(baseSimple, pair.a2);
    let best = pair;

    const evalAtY = (ty: number) => {
      let lo = -r2.bbox.width;
      let hi = r1.bbox.width + kerf + 2;
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) / 2;
        const p2Box: BBox = {
          minX: mid,
          minY: ty,
          maxX: mid + r2.bbox.width,
          maxY: ty + r2.bbox.height,
          width: r2.bbox.width,
          height: r2.bbox.height,
        };
        if (polygonsCollideOffset(r2.vertices, mid, ty, p2Box, r1.vertices, r1.bbox, kerf)) lo = mid;
        else hi = mid;
      }
      const pairW = Math.max(r1.bbox.width, hi + r2.bbox.width) - Math.min(0, hi);
      const pairH = Math.max(r1.bbox.height, ty + r2.bbox.height) - Math.min(0, ty);
      const density = (2 * shape.areaMm2) / (pairW * pairH);
      return { a1: pair.a1, a2: pair.a2, dx: hi, dy: ty, pairW, pairH, density, estCap: estimateSlabCap(pairW, pairH) };
    };

    const evalAtX = (tx: number) => {
      let lo = -r2.bbox.height;
      let hi = r1.bbox.height + kerf + 2;
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) / 2;
        const p2Box: BBox = {
          minX: tx,
          minY: mid,
          maxX: tx + r2.bbox.width,
          maxY: mid + r2.bbox.height,
          width: r2.bbox.width,
          height: r2.bbox.height,
        };
        if (polygonsCollideOffset(r2.vertices, tx, mid, p2Box, r1.vertices, r1.bbox, kerf)) lo = mid;
        else hi = mid;
      }
      const pairW = Math.max(r1.bbox.width, tx + r2.bbox.width) - Math.min(0, tx);
      const pairH = Math.max(r1.bbox.height, hi + r2.bbox.height) - Math.min(0, hi);
      const density = (2 * shape.areaMm2) / (pairW * pairH);
      return { a1: pair.a1, a2: pair.a2, dx: tx, dy: hi, pairW, pairH, density, estCap: estimateSlabCap(pairW, pairH) };
    };

    for (const stepFrac of [0.08, 0.03, 0.01]) {
      const sy = r1.bbox.height * stepFrac;
      const sx = r1.bbox.width * stepFrac;
      for (const cand of [evalAtY(best.dy - sy), evalAtY(best.dy + sy), evalAtX(best.dx - sx), evalAtX(best.dx + sx)]) {
        if (cand.density > best.density + 1e-4) {
          best = cand;
        }
      }
    }
    return best;
  });

  interface ResolvedPair {
    pair: PairConfig;
    shiftX: number;
    shiftY: number;
    finalStepX: number;
    finalStepY: number;
    fullRigid1: ReturnType<typeof rotateShapeRigid>;
    fullRigid2: ReturnType<typeof rotateShapeRigid>;
  }

  interface RawInterlockCandidate {
    id: string;
    label: string;
    description: string;
    placed: PlacedPart[];
    t0: number;
    remObj: 'left-block' | 'top-block' | 'tight-area';
    allowRemFill: boolean;
    maxRemFill: number;
    isSplit?: boolean;
  }

  const resolvedPairs: ResolvedPair[] = [];
  const rawCandidates: RawInterlockCandidate[] = [];

  pairPool.forEach((pair, pIdx) => {
    const sR1 = rotatePoints(baseSimple, pair.a1);
    const sR2 = rotatePoints(baseSimple, pair.a2);
    const shiftX = Math.max(0, -pair.dx);
    const shiftY = Math.max(0, -pair.dy);
    const p1Local = translatePoints(sR1.vertices, shiftX, shiftY);
    const p2Local = translatePoints(sR2.vertices, pair.dx + shiftX, pair.dy + shiftY);
    const p1Box = computeBBox(p1Local);
    const p2Box = computeBBox(p2Local);

    const collidesOffset = (sx: number, sy: number): boolean => {
      const q1b: BBox = {
        minX: p1Box.minX + sx,
        minY: p1Box.minY + sy,
        maxX: p1Box.maxX + sx,
        maxY: p1Box.maxY + sy,
        width: p1Box.width,
        height: p1Box.height,
      };
      const q2b: BBox = {
        minX: p2Box.minX + sx,
        minY: p2Box.minY + sy,
        maxX: p2Box.maxX + sx,
        maxY: p2Box.maxY + sy,
        width: p2Box.width,
        height: p2Box.height,
      };
      return (
        polygonsCollideOffset(p1Local, sx, sy, q1b, p1Local, p1Box, kerf) ||
        polygonsCollideOffset(p2Local, sx, sy, q2b, p1Local, p1Box, kerf) ||
        polygonsCollideOffset(p1Local, sx, sy, q1b, p2Local, p2Box, kerf) ||
        polygonsCollideOffset(p2Local, sx, sy, q2b, p2Local, p2Box, kerf)
      );
    };

    let loX = Math.max(p1Box.width, p2Box.width) * 0.35;
    let hiX = pair.pairW + kerf + 1;
    for (let iter = 0; iter < 14; iter++) {
      const mid = (loX + hiX) / 2;
      if (collidesOffset(mid, 0)) loX = mid;
      else hiX = mid;
    }
    const tightStepX = hiX + 0.05;

    let loY = Math.max(p1Box.height, p2Box.height) * 0.35;
    let hiY = pair.pairH + kerf + 1;
    for (let iter = 0; iter < 14; iter++) {
      const mid = (loY + hiY) / 2;
      if (collidesOffset(0, mid)) loY = mid;
      else hiY = mid;
    }
    const tightStepY = hiY + 0.05;

    const diagHit = collidesOffset(-tightStepX, tightStepY) || collidesOffset(tightStepX, tightStepY);

    let finalStepX = tightStepX;
    let finalStepY = tightStepY;

    if (diagHit) {
      // Option 1: Keep tightStepY, find minimal clearing X
      let lx = tightStepX;
      let hx = pair.pairW + kerf + 1;
      for (let it = 0; it < 12; it++) {
        const m = (lx + hx) / 2;
        if (collidesOffset(-m, tightStepY) || collidesOffset(m, tightStepY)) lx = m;
        else hx = m;
      }
      const stepXWithTightY = hx + 0.05;

      // Option 2: Keep tightStepX, find minimal clearing Y
      let ly = tightStepY;
      let hy = pair.pairH + kerf + 1;
      for (let it = 0; it < 12; it++) {
        const m = (ly + hy) / 2;
        if (collidesOffset(-tightStepX, m) || collidesOffset(tightStepX, m)) ly = m;
        else hy = m;
      }
      const stepYWithTightX = hy + 0.05;

      const capOpt1 =
        (uW >= pair.pairW ? 1 + Math.floor((uW - pair.pairW) / stepXWithTightY) : 0) *
        (uH >= pair.pairH ? 1 + Math.floor((uH - pair.pairH) / tightStepY) : 0);
      const capOpt2 =
        (uW >= pair.pairW ? 1 + Math.floor((uW - pair.pairW) / tightStepX) : 0) *
        (uH >= pair.pairH ? 1 + Math.floor((uH - pair.pairH) / stepYWithTightX) : 0);

      if (capOpt1 > capOpt2 || (capOpt1 === capOpt2 && stepXWithTightY * tightStepY <= tightStepX * stepYWithTightX)) {
        finalStepX = stepXWithTightY;
        finalStepY = tightStepY;
      } else {
        finalStepX = tightStepX;
        finalStepY = stepYWithTightX;
      }
    }

    const fullRigid1 = rotateShapeRigid(shape, pair.a1);
    const fullRigid2 = rotateShapeRigid(shape, pair.a2);

    resolvedPairs.push({
      pair,
      shiftX,
      shiftY,
      finalStepX,
      finalStepY,
      fullRigid1,
      fullRigid2,
    });

    const emitPairInBounds = (
      placed: PlacedPart[],
      ox: number,
      oy: number,
      zMinX: number,
      zMinY: number,
      zMaxX: number,
      zMaxY: number,
      cap: number
    ) => {
      const x1 = ox + shiftX;
      const y1 = oy + shiftY;
      if (
        x1 >= zMinX - 1e-4 &&
        y1 >= zMinY - 1e-4 &&
        x1 + fullRigid1.bbox.width <= zMaxX + 1e-4 &&
        y1 + fullRigid1.bbox.height <= zMaxY + 1e-4 &&
        placed.length < cap
      ) {
        placed.push(
          makePolyPlaced(
            shape,
            fullRigid1.vertices,
            fullRigid1.holes,
            fullRigid1.subContours,
            fullRigid1.bbox,
            x1,
            y1,
            pair.a1,
            placed.length + 1
          )
        );
      }

      const x2 = ox + pair.dx + shiftX;
      const y2 = oy + pair.dy + shiftY;
      if (
        x2 >= zMinX - 1e-4 &&
        y2 >= zMinY - 1e-4 &&
        x2 + fullRigid2.bbox.width <= zMaxX + 1e-4 &&
        y2 + fullRigid2.bbox.height <= zMaxY + 1e-4 &&
        placed.length < cap
      ) {
        placed.push(
          makePolyPlaced(
            shape,
            fullRigid2.vertices,
            fullRigid2.holes,
            fullRigid2.subContours,
            fullRigid2.bbox,
            x2,
            y2,
            pair.a2,
            placed.length + 1
          )
        );
      }
    };

    for (const mode of ['col-first', 'row-first'] as const) {
      const t0 = performance.now();
      const placed: PlacedPart[] = [];
      const maxCols = Math.max(0, 1 + Math.floor((uW - pair.pairW) / finalStepX));
      const maxRows = Math.max(0, 1 + Math.floor((uH - pair.pairH) / finalStepY));

      if (mode === 'col-first') {
        for (let c = 0; c <= maxCols + 1 && placed.length < targetCount; c++) {
          const ox = uMinX + c * finalStepX;
          if (ox + Math.min(fullRigid1.bbox.width, fullRigid2.bbox.width) > uMaxX + 1e-4) break;
          for (let r = 0; r <= maxRows + 1 && placed.length < targetCount; r++) {
            const oy = uMinY + r * finalStepY;
            if (oy + Math.min(fullRigid1.bbox.height, fullRigid2.bbox.height) > uMaxY + 1e-4) break;
            emitPairInBounds(placed, ox, oy, uMinX, uMinY, uMaxX, uMaxY, targetCount);
          }
        }
      } else {
        for (let r = 0; r <= maxRows + 1 && placed.length < targetCount; r++) {
          const oy = uMinY + r * finalStepY;
          if (oy + Math.min(fullRigid1.bbox.height, fullRigid2.bbox.height) > uMaxY + 1e-4) break;
          for (let c = 0; c <= maxCols + 1 && placed.length < targetCount; c++) {
            const ox = uMinX + c * finalStepX;
            if (ox + Math.min(fullRigid1.bbox.width, fullRigid2.bbox.width) > uMaxX + 1e-4) break;
            emitPairInBounds(placed, ox, oy, uMinX, uMinY, uMaxX, uMaxY, targetCount);
          }
        }
      }

      const remObj = shape.fillMax ? 'tight-area' : mode === 'col-first' ? 'left-block' : 'top-block';
      rawCandidates.push({
        id: `interlock-${pIdx}-${mode}`,
        label:
          mode === 'col-first'
            ? `Interlocking ${pair.a1}°/${pair.a2}° (Left Block)`
            : `Interlocking ${pair.a1}°/${pair.a2}° (Top Strip)`,
        description: `Deterministic ${pair.a1}°/${pair.a2}° nested pair tiling (${(pair.density * 100).toFixed(1)}% pair density) prioritizing maximum fit count.`,
        placed,
        t0,
        remObj,
        allowRemFill: placed.length < targetCount && placed.length < 600,
        maxRemFill: 120,
      });
    }

    // For finite quantity smaller than slab capacity, test compact sub-grid block to maximize single clean remnant
    if (!shape.fillMax && targetCount >= 2 && targetCount <= 600) {
      const maxCols = Math.max(0, 1 + Math.floor((uW - pair.pairW) / finalStepX)) + 1;
      const maxRows = Math.max(0, 1 + Math.floor((uH - pair.pairH) / finalStepY)) + 1;
      let bestSub: { cLim: number; rLim: number; remEst: number } | null = null;

      const countSubBounds = (cLim: number, rLim: number, subMaxX: number, subMaxY: number): number => {
        let count = 0;
        const w1 = fullRigid1.bbox.width;
        const h1 = fullRigid1.bbox.height;
        const w2 = fullRigid2.bbox.width;
        const h2 = fullRigid2.bbox.height;
        for (let c = 0; c < cLim && count < targetCount; c++) {
          const ox = uMinX + c * finalStepX;
          for (let r = 0; r < rLim && count < targetCount; r++) {
            const oy = uMinY + r * finalStepY;
            const x1 = ox + shiftX;
            const y1 = oy + shiftY;
            if (x1 >= uMinX - 1e-4 && y1 >= uMinY - 1e-4 && x1 + w1 <= subMaxX + 1e-4 && y1 + h1 <= subMaxY + 1e-4) {
              count++;
              if (count >= targetCount) return count;
            }
            const x2 = ox + pair.dx + shiftX;
            const y2 = oy + pair.dy + shiftY;
            if (x2 >= uMinX - 1e-4 && y2 >= uMinY - 1e-4 && x2 + w2 <= subMaxX + 1e-4 && y2 + h2 <= subMaxY + 1e-4) {
              count++;
              if (count >= targetCount) return count;
            }
          }
        }
        return count;
      };

      for (let cLim = 1; cLim <= Math.min(maxCols, 36); cLim++) {
        for (let rLim = 1; rLim <= Math.min(maxRows, 36); rLim++) {
          if (cLim * rLim * 2 < targetCount) continue;
          const subMaxX = Math.min(uMaxX, uMinX + (cLim - 1) * finalStepX + pair.pairW);
          const subMaxY = Math.min(uMaxY, uMinY + (rLim - 1) * finalStepY + pair.pairH);
          const rightRem = Math.max(0, uMaxX - subMaxX - kerf) * uH;
          const bottomRem = uW * Math.max(0, uMaxY - subMaxY - kerf);
          const remEst = Math.max(rightRem, bottomRem);
          if (bestSub && remEst <= bestSub.remEst) continue;

          if (countSubBounds(cLim, rLim, subMaxX, subMaxY) >= targetCount) {
            bestSub = { cLim, rLim, remEst };
          }
        }
      }

      if (bestSub) {
        const t0 = performance.now();
        const placed: PlacedPart[] = [];
        const subMaxX = Math.min(uMaxX, uMinX + (bestSub.cLim - 1) * finalStepX + pair.pairW);
        const subMaxY = Math.min(uMaxY, uMinY + (bestSub.rLim - 1) * finalStepY + pair.pairH);
        for (let c = 0; c < bestSub.cLim && placed.length < targetCount; c++) {
          const ox = uMinX + c * finalStepX;
          for (let r = 0; r < bestSub.rLim && placed.length < targetCount; r++) {
            const oy = uMinY + r * finalStepY;
            emitPairInBounds(placed, ox, oy, uMinX, uMinY, subMaxX, subMaxY, targetCount);
          }
        }
        rawCandidates.push({
          id: `interlock-${pIdx}-compact`,
          label: `Compact Corner ${pair.a1}°/${pair.a2}°`,
          description: `Clusters ${targetCount} requested pieces into the tightest ${bestSub.cLim}×${bestSub.rLim} interlocking block to maximize the usable slab remnant.`,
          placed,
          t0,
          remObj: 'tight-area',
          allowRemFill: false,
          maxRemFill: 0,
        });
      }
    }
  });

  // 2-Zone Hybrid Orthogonal Split for Polygons (e.g. 0°/180° columns + 90°/270° right/bottom zone)
  if (shape.allowRotation && resolvedPairs.length >= 2 && (shape.fillMax || targetCount > 2)) {
    const hRes = resolvedPairs.find((r) => r.pair.a1 === 0 || r.pair.a1 === 180) ?? resolvedPairs[0];
    const vRes =
      resolvedPairs.find((r) => r !== hRes && (r.pair.a1 === 90 || r.pair.a1 === 270)) ??
      resolvedPairs.find((r) => r !== hRes);

    if (hRes && vRes) {
      const tileZone = (
        res: ResolvedPair,
        zMinX: number,
        zMinY: number,
        zMaxX: number,
        zMaxY: number,
        cap: number,
        startSeq: number
      ): PlacedPart[] => {
        const out: PlacedPart[] = [];
        const zW = zMaxX - zMinX;
        const zH = zMaxY - zMinY;
        const mCols = Math.max(0, 1 + Math.floor((zW - res.pair.pairW) / res.finalStepX));
        const mRows = Math.max(0, 1 + Math.floor((zH - res.pair.pairH) / res.finalStepY));
        for (let c = 0; c <= mCols + 1 && out.length < cap; c++) {
          const ox = zMinX + c * res.finalStepX;
          if (ox + Math.min(res.fullRigid1.bbox.width, res.fullRigid2.bbox.width) > zMaxX + 1e-4) break;
          for (let r = 0; r <= mRows + 1 && out.length < cap; r++) {
            const oy = zMinY + r * res.finalStepY;
            if (oy + Math.min(res.fullRigid1.bbox.height, res.fullRigid2.bbox.height) > zMaxY + 1e-4) break;
            const x1 = ox + res.shiftX;
            const y1 = oy + res.shiftY;
            if (
              x1 >= zMinX - 1e-4 &&
              y1 >= zMinY - 1e-4 &&
              x1 + res.fullRigid1.bbox.width <= zMaxX + 1e-4 &&
              y1 + res.fullRigid1.bbox.height <= zMaxY + 1e-4 &&
              out.length < cap
            ) {
              out.push(
                makePolyPlaced(
                  shape,
                  res.fullRigid1.vertices,
                  res.fullRigid1.holes,
                  res.fullRigid1.subContours,
                  res.fullRigid1.bbox,
                  x1,
                  y1,
                  res.pair.a1,
                  startSeq + out.length
                )
              );
            }
            const x2 = ox + res.pair.dx + res.shiftX;
            const y2 = oy + res.pair.dy + res.shiftY;
            if (
              x2 >= zMinX - 1e-4 &&
              y2 >= zMinY - 1e-4 &&
              x2 + res.fullRigid2.bbox.width <= zMaxX + 1e-4 &&
              y2 + res.fullRigid2.bbox.height <= zMaxY + 1e-4 &&
              out.length < cap
            ) {
              out.push(
                makePolyPlaced(
                  shape,
                  res.fullRigid2.vertices,
                  res.fullRigid2.holes,
                  res.fullRigid2.subContours,
                  res.fullRigid2.bbox,
                  x2,
                  y2,
                  res.pair.a2,
                  startSeq + out.length
                )
              );
            }
          }
        }
        return out;
      };

      // Vertical split
      {
        const t0 = performance.now();
        const maxColsA = Math.min(36, 1 + Math.floor((uW - hRes.pair.pairW) / hRes.finalStepX));
        let bestSplitPlaced: PlacedPart[] | null = null;
        for (let c = 1; c <= maxColsA; c++) {
          const splitEnd = Math.min(uMaxX, uMinX + (c - 1) * hRes.finalStepX + hRes.pair.pairW);
          const partA = tileZone(hRes, uMinX, uMinY, splitEnd, uMaxY, targetCount, 1);
          if (partA.length === 0) continue;
          const actualMaxX = partA.reduce((mx, p) => Math.max(mx, p.bbox.maxX), uMinX);
          const partB = tileZone(vRes, actualMaxX + kerf, uMinY, uMaxX, uMaxY, targetCount - partA.length, partA.length + 1);
          if (partB.length === 0) continue;
          const combined = [...partA, ...partB];
          if (!bestSplitPlaced || combined.length > bestSplitPlaced.length) {
            bestSplitPlaced = combined;
          }
        }
        if (bestSplitPlaced) {
          rawCandidates.push({
            id: 'interlock-hybrid-vsplit',
            label: `2-Zone Hybrid ${hRes.pair.a1}°+${vRes.pair.a1}° (Vert)`,
            description: `Splits slab vertically between ${hRes.pair.a1}°/${hRes.pair.a2}° and ${vRes.pair.a1}°/${vRes.pair.a2}° interlocking zones to squeeze extra pieces.`,
            placed: bestSplitPlaced,
            t0,
            remObj: 'tight-area',
            allowRemFill: bestSplitPlaced.length < targetCount && bestSplitPlaced.length < 600,
            maxRemFill: 80,
            isSplit: true,
          });
        }
      }

      // Horizontal split
      {
        const t0 = performance.now();
        const maxRowsA = Math.min(36, 1 + Math.floor((uH - hRes.pair.pairH) / hRes.finalStepY));
        let bestSplitPlaced: PlacedPart[] | null = null;
        for (let r = 1; r <= maxRowsA; r++) {
          const splitEnd = Math.min(uMaxY, uMinY + (r - 1) * hRes.finalStepY + hRes.pair.pairH);
          const partA = tileZone(hRes, uMinX, uMinY, uMaxX, splitEnd, targetCount, 1);
          if (partA.length === 0) continue;
          const actualMaxY = partA.reduce((my, p) => Math.max(my, p.bbox.maxY), uMinY);
          const partB = tileZone(vRes, uMinX, actualMaxY + kerf, uMaxX, uMaxY, targetCount - partA.length, partA.length + 1);
          if (partB.length === 0) continue;
          const combined = [...partA, ...partB];
          if (!bestSplitPlaced || combined.length > bestSplitPlaced.length) {
            bestSplitPlaced = combined;
          }
        }
        if (bestSplitPlaced) {
          rawCandidates.push({
            id: 'interlock-hybrid-hsplit',
            label: `2-Zone Hybrid ${hRes.pair.a1}°+${vRes.pair.a1}° (Horiz)`,
            description: `Splits slab horizontally between ${hRes.pair.a1}°/${hRes.pair.a2}° and ${vRes.pair.a1}°/${vRes.pair.a2}° interlocking zones to maximize fit count.`,
            placed: bestSplitPlaced,
            t0,
            remObj: 'tight-area',
            allowRemFill: bestSplitPlaced.length < targetCount && bestSplitPlaced.length < 600,
            maxRemFill: 80,
            isSplit: true,
          });
        }
      }
    }
  }

  // Only run expensive BLF pocket gap-filling on the top 2 highest-count tilings (plus top split if tied/better)
  const fillable = rawCandidates.filter((r) => r.allowRemFill).sort((a, b) => b.placed.length - a.placed.length);
  const winnersToFill = new Set<RawInterlockCandidate>();
  for (const cand of fillable.filter((c) => !c.isSplit).slice(0, 2)) {
    winnersToFill.add(cand);
  }
  const bestNonSplitCount = fillable.find((c) => !c.isSplit)?.placed.length ?? 0;
  for (const cand of fillable.filter((c) => c.isSplit)) {
    if (cand.placed.length >= bestNonSplitCount || winnersToFill.size < 2) {
      winnersToFill.add(cand);
    }
  }

  const strategies: StrategyCandidate[] = [];
  for (const rc of rawCandidates) {
    if (winnersToFill.has(rc)) {
      const remainingQty = Math.min(targetCount - rc.placed.length, rc.maxRemFill);
      if (remainingQty > 0) {
        const extra = packPolygonsBLFRemaining(shape, remainingQty, slab, options, rc.remObj, rc.placed);
        rc.placed.push(...extra);
      }
    }
    const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, rc.placed);
    strategies.push({
      id: rc.id,
      label: rc.label,
      description: rc.description,
      placed: rc.placed,
      unplacedCount: shape.fillMax ? 0 : Math.max(0, targetCount - rc.placed.length),
      totalRequested: shape.fillMax ? rc.placed.length : targetCount,
      ...finalizeStrategyMetrics(slab, rc.placed, rem),
      computeTimeMs: Math.max(0.1, performance.now() - rc.t0),
    });
  }

  return strategies;
}

// ============================================================================
// 4. GENERAL TRUE-SHAPE BOTTOM-LEFT-FILL (BLF) + EXACT CIRCLE VOID SCANNER
// ============================================================================

interface CachedOrientation {
  angleDeg: number;
  fullVertices: Point[];
  fullHoles?: Point[][];
  fullSubContours?: SubContour[];
  proxyVertices: Point[];
  bbox: BBox;
}

interface PlacedProxy {
  proxyVerts: Point[];
  bbox: BBox;
  circleR?: number;
  center: Point;
}

function buildOrientations(
  shape: ShapeItem,
  options: PackingOptions,
  coarsenFineAngles = false
): CachedOrientation[] {
  const angles = getAllowedAngles(options.rotationMode, shape.allowRotation, coarsenFineAngles);
  const list: CachedOrientation[] = [];
  const seenDims = new Set<string>();

  for (const a of angles) {
    const rot = rotateShapeRigid(shape, a);
    const proxy = buildCollisionProxy(rot.vertices, rot.bbox);
    const sig = `${rot.bbox.width.toFixed(1)}x${rot.bbox.height.toFixed(1)}:${proxy
      .slice(0, 4)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join('|')}`;
    if (seenDims.has(sig)) continue;
    seenDims.add(sig);

    list.push({
      angleDeg: a,
      fullVertices: rot.vertices,
      fullHoles: rot.holes,
      fullSubContours: rot.subContours,
      proxyVertices: proxy,
      bbox: rot.bbox,
    });
  }
  return list;
}

function circleCollidesWithProxies(
  cx: number,
  cy: number,
  r: number,
  proxies: PlacedProxy[],
  uMinX: number,
  uMinY: number,
  uMaxX: number,
  uMaxY: number,
  kerf: number
): boolean {
  if (cx - r < uMinX - 1e-4 || cy - r < uMinY - 1e-4 || cx + r > uMaxX + 1e-4 || cy + r > uMaxY + 1e-4) {
    return true;
  }
  const pad = Math.max(0, kerf - 1e-4);
  const minDist = r + pad;
  const minDistSq = minDist * minDist;

  for (let i = proxies.length - 1; i >= 0; i--) {
    const other = proxies[i];
    if (other.circleR !== undefined) {
      const d = r + other.circleR + pad;
      const dx = cx - other.center.x;
      const dy = cy - other.center.y;
      if (dx * dx + dy * dy < d * d) return true;
      continue;
    }

    const ob = other.bbox;
    if (cx + minDist <= ob.minX || cx - minDist >= ob.maxX || cy + minDist <= ob.minY || cy - minDist >= ob.maxY) {
      continue;
    }

    const poly = other.proxyVerts;
    if (pointInPolygon(cx, cy, poly)) return true;

    const n = poly.length;
    for (let j = 0; j < n; j++) {
      const a = poly[j];
      const b = poly[(j + 1) % n];
      if (pointToSegmentDistSq(cx, cy, a.x, a.y, b.x, b.y) < minDistSq) {
        return true;
      }
    }
  }
  return false;
}

function tryPlaceCircleIntoProxies(
  shape: ShapeItem,
  proxies: PlacedProxy[],
  uMinX: number,
  uMinY: number,
  uMaxX: number,
  uMaxY: number,
  kerf: number,
  currentMaxX: number,
  currentMaxY: number,
  objective: 'left-block' | 'top-block' | 'tight-area',
  sequenceNumber: number
): { placedPart: PlacedPart; proxy: PlacedProxy } | null {
  const r = shape.circleRadiusMm!;
  const d = 2 * r;
  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;
  if (d > uW + 1e-4 || d > uH + 1e-4) return null;

  const minCx = uMinX + r;
  const maxCx = uMaxX - r;
  const minCy = uMinY + r;
  const maxCy = uMaxY - r;

  const slideCircle = (startCx: number, startCy: number, order: 'yx' | 'xy'): { cx: number; cy: number } => {
    let cx = startCx;
    let cy = startCy;

    const slideY = () => {
      if (!circleCollidesWithProxies(cx, minCy, r, proxies, uMinX, uMinY, uMaxX, uMaxY, kerf)) {
        cy = minCy;
        return;
      }
      let lo = minCy;
      let hi = cy;
      for (let it = 0; it < 14; it++) {
        const mid = (lo + hi) / 2;
        if (circleCollidesWithProxies(cx, mid, r, proxies, uMinX, uMinY, uMaxX, uMaxY, kerf)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      cy = hi;
    };

    const slideX = () => {
      if (!circleCollidesWithProxies(minCx, cy, r, proxies, uMinX, uMinY, uMaxX, uMaxY, kerf)) {
        cx = minCx;
        return;
      }
      let lo = minCx;
      let hi = cx;
      for (let it = 0; it < 14; it++) {
        const mid = (lo + hi) / 2;
        if (circleCollidesWithProxies(mid, cy, r, proxies, uMinX, uMinY, uMaxX, uMaxY, kerf)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      cx = hi;
    };

    if (order === 'yx') {
      slideY();
      slideX();
      if (cy > minCy + 0.5) slideY();
    } else {
      slideX();
      slideY();
      if (cx > minCx + 0.5) slideX();
    }
    return { cx, cy };
  };

  const cDiv = proxies.length < 30 ? 22 : 14;
  const stepX = Math.max(10, Math.min(r * 0.75, (maxCx - minCx) / cDiv || 18));
  const stepY = Math.max(10, Math.min(r * 0.75, (maxCy - minCy) / cDiv || 18));

  const xRaw: number[] = [minCx, maxCx];
  const yRaw: number[] = [minCy, maxCy];
  const flushCircleX = new Set<number>([minCx]);
  const flushCircleY = new Set<number>([minCy]);
  for (let gx = minCx; gx <= maxCx; gx += stepX) xRaw.push(gx);
  for (let gy = minCy; gy <= maxCy; gy += stepY) yRaw.push(gy);

  for (const pr of proxies) {
    const fx = Math.min(maxCx, Math.max(minCx, pr.bbox.maxX + kerf + r));
    const fy = Math.min(maxCy, Math.max(minCy, pr.bbox.maxY + kerf + r));
    xRaw.push(Math.min(maxCx, Math.max(minCx, pr.bbox.minX + r)));
    xRaw.push(fx);
    flushCircleX.add(fx);
    xRaw.push(Math.min(maxCx, Math.max(minCx, pr.bbox.minX - kerf - r)));
    yRaw.push(Math.min(maxCy, Math.max(minCy, pr.bbox.minY + r)));
    yRaw.push(fy);
    flushCircleY.add(fy);
    yRaw.push(Math.min(maxCy, Math.max(minCy, pr.bbox.minY - kerf - r)));
  }

  const bucketCircleCoords = (arr: number[], exact: Set<number>, tol: number) => {
    arr.sort((a, b) => a - b);
    const out: number[] = [];
    let last = -Infinity;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (i === 0 || i === arr.length - 1 || exact.has(v) || v - last >= tol) {
        if (out.length === 0 || Math.abs(v - out[out.length - 1]) > 0.05) {
          out.push(v);
          last = v;
        }
      }
    }
    return out;
  };

  const cTol = Math.max(6, r * 0.2);
  const xs = bucketCircleCoords(xRaw, flushCircleX, cTol);
  const ys = bucketCircleCoords(yRaw, flushCircleY, cTol);

  let best: { cx: number; cy: number; s1: number; s2: number; s3: number } | null = null;
  let bestOuterBound = Infinity;

  const outer = objective === 'left-block' ? xs : ys;
  const inner = objective === 'left-block' ? ys : xs;
  const padK = Math.max(0, kerf - 1e-4);

  for (const aVal of outer) {
    if (objective !== 'tight-area' && best && aVal > bestOuterBound + d) break;
    const band =
      objective === 'left-block'
        ? proxies.filter((pr) => aVal + r + padK > pr.bbox.minX && pr.bbox.maxX + padK > aVal - r)
        : proxies.filter((pr) => aVal + r + padK > pr.bbox.minY && pr.bbox.maxY + padK > aVal - r);

    let inOpenRun = false;
    for (const bVal of inner) {
      const cx0 = objective === 'left-block' ? aVal : bVal;
      const cy0 = objective === 'left-block' ? bVal : aVal;
      if (objective === 'tight-area' && best && cx0 - r > currentMaxX + kerf && cy0 - r > currentMaxY + kerf) {
        continue;
      }
      if (circleCollidesWithProxies(cx0, cy0, r, band, uMinX, uMinY, uMaxX, uMaxY, kerf)) {
        inOpenRun = false;
        continue;
      }
      if (inOpenRun) continue;
      inOpenRun = true;

      const sYX = slideCircle(cx0, cy0, 'yx');
      const picks =
        proxies.length < 60 && sYX.cx > minCx + 0.5 && sYX.cy > minCy + 0.5
          ? [sYX, slideCircle(cx0, cy0, 'xy')]
          : [sYX];
      for (const pick of picks) {
        const newMaxX = Math.max(currentMaxX, pick.cx + r);
        const newMaxY = Math.max(currentMaxY, pick.cy + r);
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        if (objective === 'left-block') {
          s1 = newMaxX;
          s2 = pick.cx + r;
          s3 = pick.cy;
        } else if (objective === 'top-block') {
          s1 = newMaxY;
          s2 = pick.cy + r;
          s3 = pick.cx;
        } else {
          s1 = (newMaxX - uMinX) * (newMaxY - uMinY);
          s2 = pick.cx + pick.cy;
          s3 = pick.cy;
        }

        if (
          !best ||
          s1 < best.s1 - 1e-4 ||
          (Math.abs(s1 - best.s1) <= 1e-4 &&
            (s2 < best.s2 - 1e-4 || (Math.abs(s2 - best.s2) <= 1e-4 && s3 < best.s3)))
        ) {
          best = { cx: pick.cx, cy: pick.cy, s1, s2, s3 };
        }
        const curOuter = objective === 'left-block' ? pick.cx : pick.cy;
        if (curOuter < bestOuterBound) bestOuterBound = curOuter;
      }
    }
  }

  if (!best) return null;

  const placedPart = makeCirclePlaced(shape, best.cx, best.cy, r, sequenceNumber);
  return {
    placedPart,
    proxy: {
      proxyVerts: placedPart.vertices,
      bbox: placedPart.bbox,
      circleR: r,
      center: { x: best.cx, y: best.cy },
    },
  };
}

function tryPlacePolygonIntoProxies(
  shape: ShapeItem,
  oris: CachedOrientation[],
  proxies: PlacedProxy[],
  uMinX: number,
  uMinY: number,
  uMaxX: number,
  uMaxY: number,
  kerf: number,
  currentMaxX: number,
  currentMaxY: number,
  objective: 'left-block' | 'top-block' | 'tight-area',
  sequenceNumber: number
): { placedPart: PlacedPart; proxy: PlacedProxy } | null {
  if (shape.circleRadiusMm !== undefined) {
    return tryPlaceCircleIntoProxies(
      shape,
      proxies,
      uMinX,
      uMinY,
      uMaxX,
      uMaxY,
      kerf,
      currentMaxX,
      currentMaxY,
      objective,
      sequenceNumber
    );
  }

  const uW = uMaxX - uMinX;
  const uH = uMaxY - uMinY;

  const collidesWithList = (ori: CachedOrientation, ox: number, oy: number, list: PlacedProxy[]): boolean => {
    const w = ori.bbox.width;
    const h = ori.bbox.height;
    if (
      ox < uMinX - 1e-4 ||
      oy < uMinY - 1e-4 ||
      ox + w > uMaxX + 1e-4 ||
      oy + h > uMaxY + 1e-4
    ) {
      return true;
    }
    const maxX = ox + w;
    const maxY = oy + h;
    const epsK = Math.max(0, kerf - 1e-4);
    const shiftedBox: BBox = { minX: ox, minY: oy, maxX, maxY, width: w, height: h };
    for (let i = list.length - 1; i >= 0; i--) {
      const other = list[i];
      const ob = other.bbox;
      if (maxX + epsK <= ob.minX || ob.maxX + epsK <= ox || maxY + epsK <= ob.minY || ob.maxY + epsK <= oy) {
        continue;
      }
      if (polygonsCollideOffset(ori.proxyVertices, ox, oy, shiftedBox, other.proxyVerts, ob, kerf)) {
        return true;
      }
    }
    return false;
  };

  const collidesAt = (ori: CachedOrientation, ox: number, oy: number): boolean =>
    collidesWithList(ori, ox, oy, proxies);

  const compactSlide = (
    ori: CachedOrientation,
    startX: number,
    startY: number,
    order: 'yx' | 'xy'
  ): { x: number; y: number } => {
    let fx = startX;
    let fy = startY;

    const slideY = () => {
      if (!collidesAt(ori, fx, uMinY)) {
        fy = uMinY;
        return;
      }
      let loY = uMinY;
      let hiY = fy;
      for (let it = 0; it < 14; it++) {
        const midY = (loY + hiY) / 2;
        if (collidesAt(ori, fx, midY)) {
          loY = midY;
        } else {
          hiY = midY;
        }
      }
      fy = hiY;
    };

    const slideX = () => {
      if (!collidesAt(ori, uMinX, fy)) {
        fx = uMinX;
        return;
      }
      let loX = uMinX;
      let hiX = fx;
      for (let it = 0; it < 14; it++) {
        const midX = (loX + hiX) / 2;
        if (collidesAt(ori, midX, fy)) {
          loX = midX;
        } else {
          hiX = midX;
        }
      }
      fx = hiX;
    };

    if (order === 'yx') {
      slideY();
      slideX();
      if (fy > uMinY + 0.5) slideY();
    } else {
      slideX();
      slideY();
      if (fx > uMinX + 0.5) slideX();
    }
    return { x: fx, y: fy };
  };

  let bestCandidate: {
    ori: CachedOrientation;
    x: number;
    y: number;
    score1: number;
    score2: number;
    score3: number;
  } | null = null;

  const xsSet = new Set<number>([uMinX]);
  const ysSet = new Set<number>([uMinY]);
  const flushXs = new Set<number>([uMinX]);
  const flushYs = new Set<number>([uMinY]);
  for (const pr of proxies) {
    xsSet.add(pr.bbox.minX);
    xsSet.add(pr.bbox.maxX + kerf);
    flushXs.add(pr.bbox.maxX + kerf);
    ysSet.add(pr.bbox.minY);
    ysSet.add(pr.bbox.maxY + kerf);
    flushYs.add(pr.bbox.maxY + kerf);
  }

  const xsBase = Array.from(xsSet);
  const ysBase = Array.from(ysSet);

  const bucketCoords = (raw: number[], minVal: number, maxStart: number, tol: number, exactSet: Set<number>): number[] => {
    const filtered = raw.filter((v) => v >= minVal - 1e-4 && v <= maxStart + 1e-4).sort((a, b) => a - b);
    const out: number[] = [];
    let lastKept = -Infinity;
    for (let i = 0; i < filtered.length; i++) {
      const v = filtered[i];
      if (i === 0 || i === filtered.length - 1 || exactSet.has(v) || v - lastKept >= tol) {
        if (out.length === 0 || Math.abs(v - out[out.length - 1]) > 0.05) {
          out.push(v);
          lastKept = v;
        }
      }
    }
    return out;
  };

  const epsK = Math.max(0, kerf - 1e-4);
  for (const ori of oris) {
    const w = ori.bbox.width;
    const h = ori.bbox.height;
    if (w > uW + 1e-4 || h > uH + 1e-4) continue;

    const scanLimitX = Math.min(uMaxX - w, currentMaxX + kerf + 1);
    const scanLimitY = Math.min(uMaxY - h, currentMaxY + kerf + 1);
    const div = proxies.length < 25 ? 14 : proxies.length < 60 ? 10 : 6;
    const probeStepX = Math.max(12, Math.min(w * 0.28, (scanLimitX - uMinX) / div || 24));
    const probeStepY = Math.max(12, Math.min(h * 0.28, (scanLimitY - uMinY) / div || 24));

    const xCands = [...xsBase, Math.max(uMinX, uMaxX - w)];
    const yCands = [...ysBase, Math.max(uMinY, uMaxY - h)];

    for (const pr of proxies) {
      if (pr.bbox.minX - w - kerf >= uMinX) xCands.push(pr.bbox.minX - w - kerf);
      if (pr.bbox.maxX - w >= uMinX) xCands.push(pr.bbox.maxX - w);
      if (pr.bbox.minY - h - kerf >= uMinY) yCands.push(pr.bbox.minY - h - kerf);
      if (pr.bbox.maxY - h >= uMinY) yCands.push(pr.bbox.maxY - h);
      if (proxies.length < 40) {
        xCands.push(pr.bbox.minX + pr.bbox.width * 0.5);
        yCands.push(pr.bbox.minY + pr.bbox.height * 0.5);
      }
    }

    for (let gx = uMinX; gx <= scanLimitX; gx += probeStepX) xCands.push(gx);
    for (let gy = uMinY; gy <= scanLimitY; gy += probeStepY) yCands.push(gy);

    const tolScale = proxies.length >= 50 ? 0.2 : proxies.length >= 25 ? 0.14 : 0.08;
    const tolX = Math.max(proxies.length >= 30 ? 8 : 5, Math.min(w, h) * tolScale);
    const sortedXs = bucketCoords(xCands, uMinX, uMaxX - w, tolX, flushXs);
    const sortedYs = bucketCoords(yCands, uMinY, uMaxY - h, tolX, flushYs);

    const outerList = objective === 'left-block' ? sortedXs : sortedYs;
    const innerList = objective === 'left-block' ? sortedYs : sortedXs;

    let bestOuterForOri = Infinity;
    for (const aVal of outerList) {
      if (objective === 'left-block' && aVal > bestOuterForOri + w * 0.5) break;
      if (objective === 'top-block' && aVal > bestOuterForOri + h * 0.5) break;

      const band =
        objective === 'left-block'
          ? proxies.filter((pr) => aVal + w + epsK > pr.bbox.minX && pr.bbox.maxX + epsK > aVal)
          : proxies.filter((pr) => aVal + h + epsK > pr.bbox.minY && pr.bbox.maxY + epsK > aVal);

      let inOpenRun = false;
      for (const bVal of innerList) {
        const cx = objective === 'left-block' ? aVal : bVal;
        const cy = objective === 'left-block' ? bVal : aVal;

        if (objective === 'tight-area' && bestCandidate && cx > currentMaxX + kerf && cy > currentMaxY + kerf) {
          continue;
        }

        if (collidesWithList(ori, cx, cy, band)) {
          inOpenRun = false;
          continue;
        }
        if (inOpenRun) continue;
        inOpenRun = true;

        const sYX = compactSlide(ori, cx, cy, 'yx');
        const picks =
          proxies.length < 50 && sYX.x > uMinX + 0.5 && sYX.y > uMinY + 0.5
            ? [sYX, compactSlide(ori, cx, cy, 'xy')]
            : [sYX];

        for (const pick of picks) {
          const finalX = pick.x;
          const finalY = pick.y;
          const newMaxX = Math.max(currentMaxX, finalX + w);
          const newMaxY = Math.max(currentMaxY, finalY + h);
          let s1 = 0;
          let s2 = 0;
          let s3 = 0;
          if (objective === 'left-block') {
            s1 = newMaxX;
            s2 = finalX + w;
            s3 = finalY;
          } else if (objective === 'top-block') {
            s1 = newMaxY;
            s2 = finalY + h;
            s3 = finalX;
          } else {
            s1 = (newMaxX - uMinX) * (newMaxY - uMinY);
            s2 = finalX + finalY;
            s3 = finalY;
          }

          if (
            !bestCandidate ||
            s1 < bestCandidate.score1 - 1e-4 ||
            (Math.abs(s1 - bestCandidate.score1) <= 1e-4 &&
              (s2 < bestCandidate.score2 - 1e-4 ||
                (Math.abs(s2 - bestCandidate.score2) <= 1e-4 && s3 < bestCandidate.score3)))
          ) {
            bestCandidate = { ori, x: finalX, y: finalY, score1: s1, score2: s2, score3: s3 };
          }
          const curOuter = objective === 'left-block' ? finalX : finalY;
          if (curOuter < bestOuterForOri) bestOuterForOri = curOuter;
        }
      }
    }
  }

  if (!bestCandidate) return null;

  const { ori, x, y } = bestCandidate;
  const placedPart = makePolyPlaced(
    shape,
    ori.fullVertices,
    ori.fullHoles,
    ori.fullSubContours,
    ori.bbox,
    x,
    y,
    ori.angleDeg,
    sequenceNumber
  );
  const finalProxyVerts = translatePoints(ori.proxyVertices, x, y);
  return {
    placedPart,
    proxy: {
      proxyVerts: finalProxyVerts,
      bbox: placedPart.bbox,
      circleR: shape.circleRadiusMm,
      center: { x: x + ori.bbox.width / 2, y: y + ori.bbox.height / 2 },
    },
  };
}

function packPolygonsBLFRemaining(
  shape: ShapeItem,
  count: number,
  slab: SlabConfig,
  options: PackingOptions,
  objective: 'left-block' | 'top-block' | 'tight-area',
  existingPlaced: PlacedPart[]
): PlacedPart[] {
  const margin = slab.marginMm;
  const kerf = slab.kerfMm;
  const uMinX = margin;
  const uMinY = margin;
  const uMaxX = slab.widthMm - margin;
  const uMaxY = slab.heightMm - margin;

  const oris = shape.circleRadiusMm !== undefined ? [] : buildOrientations(shape, options, count > 20);
  const proxies: PlacedProxy[] = existingPlaced.map((p) => ({
    proxyVerts: buildCollisionProxy(p.vertices, p.bbox),
    bbox: p.bbox,
    circleR: p.circleRadiusMm,
    center: p.center,
  }));

  let currentMaxX = uMinX;
  let currentMaxY = uMinY;
  for (const pr of proxies) {
    if (pr.bbox.maxX > currentMaxX) currentMaxX = pr.bbox.maxX;
    if (pr.bbox.maxY > currentMaxY) currentMaxY = pr.bbox.maxY;
  }

  const extras: PlacedPart[] = [];
  for (let i = 0; i < count; i++) {
    const res = tryPlacePolygonIntoProxies(
      shape,
      oris,
      proxies,
      uMinX,
      uMinY,
      uMaxX,
      uMaxY,
      kerf,
      currentMaxX,
      currentMaxY,
      objective,
      existingPlaced.length + extras.length + 1
    );
    if (!res) break;
    extras.push(res.placedPart);
    proxies.push(res.proxy);
    if (res.placedPart.bbox.maxX > currentMaxX) currentMaxX = res.placedPart.bbox.maxX;
    if (res.placedPart.bbox.maxY > currentMaxY) currentMaxY = res.placedPart.bbox.maxY;
  }
  return extras;
}

function computeStrategyCounts(activeShapes: ShapeItem[], placed: PlacedPart[]) {
  const countsByShape = new Map<string, number>();
  for (const p of placed) {
    countsByShape.set(p.shapeId, (countsByShape.get(p.shapeId) ?? 0) + 1);
  }
  let unplacedCount = 0;
  let totalRequested = 0;
  for (const s of activeShapes) {
    const got = countsByShape.get(s.id) ?? 0;
    if (s.fillMax) {
      totalRequested += got;
    } else {
      totalRequested += s.quantity;
      unplacedCount += Math.max(0, s.quantity - got);
    }
  }
  return { unplacedCount, totalRequested };
}

function packPolygonsBLF(
  shapes: ShapeItem[],
  slab: SlabConfig,
  options: PackingOptions,
  objective: 'left-block' | 'top-block' | 'tight-area',
  sortBy: 'area' | 'maxside' | 'bbox',
  queuePolicy: 'largest-first' | 'finite-first',
  id: string,
  label: string,
  description: string
): StrategyCandidate {
  const t0 = performance.now();
  const margin = slab.marginMm;
  const kerf = slab.kerfMm;
  const uMinX = margin;
  const uMinY = margin;
  const uMaxX = slab.widthMm - margin;
  const uMaxY = slab.heightMm - margin;
  const usableArea = Math.max(1, (uMaxX - uMinX) * (uMaxY - uMinY));

  const totalTargetCount = shapes.reduce(
    (sum, s) => sum + (s.fillMax ? 180 : s.quantity),
    0
  );
  const orientationCache = new Map<string, CachedOrientation[]>();
  for (const s of shapes) {
    orientationCache.set(s.id, s.circleRadiusMm !== undefined ? [] : buildOrientations(s, options, totalTargetCount > 20));
  }

  const sortedShapes = [...shapes].sort((a, b) => {
    if (sortBy === 'maxside') {
      return Math.max(b.bbox.width, b.bbox.height) - Math.max(a.bbox.width, a.bbox.height);
    }
    if (sortBy === 'bbox') {
      return b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height;
    }
    if (Math.abs(b.areaMm2 - a.areaMm2) > 1) return b.areaMm2 - a.areaMm2;
    return Math.max(b.bbox.width, b.bbox.height) - Math.max(a.bbox.width, a.bbox.height);
  });

  const placed: PlacedPart[] = [];
  const proxies: PlacedProxy[] = [];
  let currentMaxX = uMinX;
  let currentMaxY = uMinY;
  const maxBlfParts = 450;

  const placeCountForShape = (item: ShapeItem, count: number) => {
    const oris = orientationCache.get(item.id) ?? [];
    for (let k = 0; k < count && placed.length < maxBlfParts; k++) {
      const res = tryPlacePolygonIntoProxies(
        item,
        oris,
        proxies,
        uMinX,
        uMinY,
        uMaxX,
        uMaxY,
        kerf,
        currentMaxX,
        currentMaxY,
        objective,
        placed.length + 1
      );
      if (!res) break;
      placed.push(res.placedPart);
      proxies.push(res.proxy);
      if (res.placedPart.bbox.maxX > currentMaxX) currentMaxX = res.placedPart.bbox.maxX;
      if (res.placedPart.bbox.maxY > currentMaxY) currentMaxY = res.placedPart.bbox.maxY;
    }
  };

  if (queuePolicy === 'largest-first') {
    for (const s of sortedShapes) {
      const count = s.fillMax
        ? Math.min(180, Math.ceil((usableArea * 1.15) / Math.max(1, s.areaMm2)))
        : s.quantity;
      placeCountForShape(s, count);
    }
  } else {
    const finiteShapes = sortedShapes.filter((s) => !s.fillMax);
    const fillMaxShapes = sortedShapes.filter((s) => s.fillMax);
    for (const s of finiteShapes) {
      placeCountForShape(s, s.quantity);
    }
    for (const s of fillMaxShapes) {
      const count = Math.min(180, Math.ceil((usableArea * 1.15) / Math.max(1, s.areaMm2)));
      placeCountForShape(s, count);
    }
  }

  const counts = computeStrategyCounts(shapes, placed);
  const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, margin, kerf, placed);

  return {
    id,
    label,
    description,
    placed,
    unplacedCount: counts.unplacedCount,
    totalRequested: counts.totalRequested,
    ...finalizeStrategyMetrics(slab, placed, rem),
    computeTimeMs: Math.max(0.1, performance.now() - t0),
  };
}

// ============================================================================
// 5. MIXED-BATCH INTERLOCK + VOID/MARGIN REMAINDER SOLVER
// ============================================================================

function buildInterlockMixedCandidates(
  activeShapes: ShapeItem[],
  slab: SlabConfig,
  options: PackingOptions
): StrategyCandidate[] {
  const candidates: StrategyCandidate[] = [];

  const totalQty = activeShapes.reduce((sum, s) => sum + (s.fillMax ? 150 : s.quantity), 0);
  const isHeavyBatch = activeShapes.length >= 4 || totalQty >= 35;

  // Candidate dominant polygon shapes (non-circle polygons with >= 2 requested or fillMax, largest area first)
  const dominantPool = [...activeShapes]
    .filter((s) => s.circleRadiusMm === undefined && (s.fillMax || s.quantity >= 2))
    .sort((a, b) => b.areaMm2 - a.areaMm2)
    .slice(0, isHeavyBatch ? 1 : 2);

  if (dominantPool.length === 0) return [];

  for (const dom of dominantPool) {
    const domTilings = findInterlockingPairAndTile(dom, slab, options);
    domTilings.sort((a, b) => {
      if (b.placed.length !== a.placed.length) return b.placed.length - a.placed.length;
      return (b.largestRemnant?.areaMm2 ?? 0) - (a.largestRemnant?.areaMm2 ?? 0);
    });

    // Take top 1-2 distinct tilings depending on batch size
    const pickedTilings = domTilings.slice(0, isHeavyBatch ? 1 : 2);
    const otherShapes = [...activeShapes.filter((s) => s.id !== dom.id)].sort((a, b) => {
      if (a.fillMax !== b.fillMax) return a.fillMax ? 1 : -1;
      return b.areaMm2 - a.areaMm2;
    });

    const remObjectives: ('left-block' | 'tight-area')[] = isHeavyBatch ? ['left-block'] : ['left-block', 'tight-area'];

    for (const baseTiling of pickedTilings) {
      for (const remObjective of remObjectives) {
        const t0 = performance.now();
        let domPlaced = [...baseTiling.placed];

        const packOthersOnto = (seed: PlacedPart[]): PlacedPart[] => {
          const allPlaced = [...seed];
          for (const other of otherShapes) {
            const qty = other.fillMax
              ? Math.min(180, Math.ceil((slab.widthMm * slab.heightMm) / Math.max(1, other.areaMm2)))
              : other.quantity;
            const added = packPolygonsBLFRemaining(other, qty, slab, options, remObjective, allPlaced);
            allPlaced.push(...added);
          }
          return allPlaced;
        };

        let combined = packOthersOnto(domPlaced);
        let counts = computeStrategyCounts(activeShapes, combined);

        // If dominant shape was fillMax and blocked a finite required shape, trim minimal trailing
        // dominant pieces so ALL required finite parts fit (only on the top tiling).
        if (baseTiling === pickedTilings[0] && dom.fillMax && counts.unplacedCount > 0 && domPlaced.length > 1) {
          const maxTrim = Math.min(domPlaced.length - 1, isHeavyBatch ? 3 : 5);
          for (let trim = 1; trim <= maxTrim; trim++) {
            const trimmedDom = domPlaced.slice(0, domPlaced.length - trim);
            const retryCombined = packOthersOnto(trimmedDom);
            const retryCounts = computeStrategyCounts(activeShapes, retryCombined);
            if (
              retryCounts.unplacedCount < counts.unplacedCount ||
              (retryCounts.unplacedCount === counts.unplacedCount && retryCombined.length > combined.length)
            ) {
              domPlaced = trimmedDom;
              combined = retryCombined;
              counts = retryCounts;
              if (counts.unplacedCount === 0) break;
            }
          }
        }

        // Resequence cleanly 1..N
        const resequenced = combined.map((p, idx) => ({ ...p, sequence: idx + 1 }));
        const rem = computeUsableRemnants(slab.widthMm, slab.heightMm, slab.marginMm, slab.kerfMm, resequenced);
        candidates.push({
          id: `mixed-${dom.id}-${baseTiling.id}-${remObjective}`,
          label: `${baseTiling.label} + Void Fill`,
          description: `Tiles ${dom.name} via interlocking pairs first, then nests secondary parts into interior pockets and margins.`,
          placed: resequenced,
          unplacedCount: counts.unplacedCount,
          totalRequested: counts.totalRequested,
          ...finalizeStrategyMetrics(slab, resequenced, rem),
          computeTimeMs: Math.max(0.1, baseTiling.computeTimeMs + (performance.now() - t0)),
        });
      }
    }
  }

  return candidates;
}

// ============================================================================
// 6. MAIN DETERMINISTIC NESTING ORCHESTRATOR
//    RULE: PLACING SET AMOUNT OF PATTERNS ALWAYS BEATS REMNANT SIZE!
// ============================================================================

export function runDeterministicNesting(
  shapes: ShapeItem[],
  slab: SlabConfig,
  options: PackingOptions
): NestingResult {
  const slabAreaMm2 = slab.widthMm * slab.heightMm;
  const usableW = Math.max(0, slab.widthMm - 2 * slab.marginMm);
  const usableH = Math.max(0, slab.heightMm - 2 * slab.marginMm);
  const usableSlabAreaMm2 = usableW * usableH;

  const activeShapes = shapes.filter((s) => s.fillMax || s.quantity > 0);
  if (activeShapes.length === 0) {
    const emptyRem = computeUsableRemnants(slab.widthMm, slab.heightMm, slab.marginMm, slab.kerfMm, []);
    return {
      activeStrategyId: 'empty',
      strategies: [
        {
          id: 'empty',
          label: 'Empty Slab',
          description: 'Add a shape or import a CAD file to calculate the deterministic cutting layout.',
          placed: [],
          unplacedCount: 0,
          totalRequested: 0,
          ...finalizeStrategyMetrics(slab, [], emptyRem),
          computeTimeMs: 0,
        },
      ],
      slabAreaMm2,
      usableSlabAreaMm2,
    };
  }

  let candidates: StrategyCandidate[] = [];

  // 1. Single Pure Circle Shape -> Analytical Circle Packing Engine
  if (activeShapes.length === 1 && activeShapes[0].circleRadiusMm !== undefined) {
    candidates = packCirclesAnalytical(activeShapes[0], slab, options);
  }
  // 2. All-Rectangle Batch -> Hybrid Guillotine + MaxRects Engine across multiple sort orderings
  else if (
    activeShapes.every(
      (s) => s.kind === 'rectangle' && (!s.params?.cornerRadiusMm || s.params.cornerRadiusMm === 0)
    )
  ) {
    const buildInstances = (sortKind: 'maxside' | 'area' | 'width' | 'perimeter' | 'height') => {
      const list: { shape: ShapeItem; w: number; h: number; allowRot: boolean }[] = [];
      for (const s of activeShapes) {
        const qty = s.fillMax
          ? Math.min(900, Math.ceil((usableSlabAreaMm2 * 1.2) / Math.max(1, s.areaMm2)))
          : Math.min(2500, s.quantity);
        for (let i = 0; i < qty; i++) {
          list.push({
            shape: s,
            w: s.bbox.width,
            h: s.bbox.height,
            allowRot: s.allowRotation && options.rotationMode !== 'none',
          });
        }
      }
      if (sortKind === 'maxside') {
        list.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);
      } else if (sortKind === 'area') {
        list.sort((a, b) => b.w * b.h - a.w * a.h || Math.max(b.w, b.h) - Math.max(a.w, a.h));
      } else if (sortKind === 'perimeter') {
        list.sort((a, b) => b.w + b.h - (a.w + a.h) || b.w * b.h - a.w * a.h);
      } else if (sortKind === 'height') {
        list.sort((a, b) => b.h - a.h || b.w - a.w);
      } else {
        list.sort((a, b) => b.w - a.w || b.h - a.h);
      }
      return list;
    };

    const instMaxSide = buildInstances('maxside');
    const isLargeRectBatch = instMaxSide.length > 350;
    candidates = [
      packRectanglesMaxRects(
        instMaxSide,
        slab,
        'bl-x',
        'Left Block (Right Remnant)',
        'Packs rectangles tightly along the left edge to maximize count first, then preserve a clean right slab remnant.',
        'rect-left-block'
      ),
      packRectanglesMaxRects(
        instMaxSide,
        slab,
        'bl-y',
        'Top Strip (Bottom Remnant)',
        'Packs rectangles tightly along the top edge to maximize count first, then preserve a clean bottom slab remnant.',
        'rect-top-strip'
      ),
      packRectanglesMaxRects(
        instMaxSide,
        slab,
        'bssf',
        'MaxRects Short-Side Fit',
        'Minimizes leftover strip width in each free sub-rectangle for maximum fit count.',
        'rect-bssf'
      ),
    ];

    if (!isLargeRectBatch) {
      candidates.push(
        packRectanglesMaxRects(
          instMaxSide,
          slab,
          'blsf',
          'MaxRects Long-Side Fit',
          'Balances strip alignment across sub-rectangles to capture extra capacity on mixed panel sizes.',
          'rect-blsf'
        ),
        packRectanglesMaxRects(
          instMaxSide,
          slab,
          'min-area',
          'Rect Compact Cluster',
          'Minimizes occupied bounding envelope per placement to maximize clean slab remnant on set quantities.',
          'rect-min-area'
        ),
        packRectanglesMaxRects(
          instMaxSide,
          slab,
          'baf',
          'MaxRects Best-Area Fit',
          'Selects the smallest free sub-rectangle that fits each part to eliminate dead pockets.',
          'rect-baf'
        ),
        packRectanglesMaxRects(
          instMaxSide,
          slab,
          'cp',
          'MaxRects Contact Tight',
          'Hugs corner edges tightly to maximize part capacity across irregular mixed batches.',
          'rect-cp'
        )
      );
    }

    if (activeShapes.length === 1) {
      const hybrid = packHomogeneousRectHybrid(
        activeShapes[0],
        slab,
        activeShapes[0].allowRotation && options.rotationMode !== 'none'
      );
      candidates.push(...hybrid);
    } else {
      const instArea = buildInstances('area');
      candidates.push(
        packRectanglesMaxRects(
          instArea,
          slab,
          'bssf',
          'Area-First Short-Side Fit',
          'Sorts largest-area panels first to squeeze all requested items into multi-size batches.',
          'rect-area-bssf'
        )
      );

      if (!isLargeRectBatch) {
        const instPerim = buildInstances('perimeter');
        const instHeight = buildInstances('height');
        candidates.push(
          packRectanglesMaxRects(
            instPerim,
            slab,
            'bssf',
            'Perimeter-First Strip Fit',
            'Places longest-perimeter panels first to lock clean straight-cut corridors.',
            'rect-perim-bssf'
          ),
          packRectanglesMaxRects(
            instHeight,
            slab,
            'blsf',
            'Height-Ordered Strip Fit',
            'Groups matching-height bands cleanly to reduce leftover sliver strips.',
            'rect-height-blsf'
          )
        );
      }

      if (activeShapes.some((s) => s.fillMax)) {
        const instFiniteFirst = [
          ...instMaxSide.filter((i) => !i.shape.fillMax),
          ...instMaxSide.filter((i) => i.shape.fillMax),
        ];
        candidates.push(
          packRectanglesMaxRects(
            instFiniteFirst,
            slab,
            'bssf',
            'Required-First Max Fill',
            'Places all fixed-quantity rectangles first, then fills all remaining space with Max-Fit rectangles.',
            'rect-finite-first'
          )
        );
      }
    }

    if (activeShapes.some((s) => s.fillMax)) {
      candidates = candidates.map((c) => {
        const counts = computeStrategyCounts(activeShapes, c.placed);
        return {
          ...c,
          totalRequested: counts.totalRequested,
          unplacedCount: counts.unplacedCount,
        };
      });
    }
  }
  // 3. Single Non-Rectangle Polygon -> Interlocking Pair + Remainder BLF + Left/Top/Tight BLF
  else if (activeShapes.length === 1) {
    const single = activeShapes[0];
    const interlockStrategies = findInterlockingPairAndTile(single, slab, options);
    const maxInterlockCount = interlockStrategies.reduce((m, s) => Math.max(m, s.placed.length), 0);
    const skipExtraBlf =
      maxInterlockCount >= 25 || (!single.fillMax && single.quantity > 0 && maxInterlockCount >= single.quantity);
    const wantCompactBlf = !skipExtraBlf || (!single.fillMax && single.quantity <= 120);

    const blfLeft = packPolygonsBLF(
      activeShapes,
      slab,
      options,
      'left-block',
      'area',
      'largest-first',
      'blf-left',
      'True-Shape Left Block',
      'Compacts contours against the left edge using bidirectional sliding and exact polygon clearance.'
    );

    candidates = [...interlockStrategies, blfLeft];

    if (!skipExtraBlf) {
      candidates.push(
        packPolygonsBLF(
          activeShapes,
          slab,
          options,
          'top-block',
          'area',
          'largest-first',
          'blf-top',
          'True-Shape Top Strip',
          'Compacts contours along the top edge using bidirectional sliding and exact polygon clearance.'
        )
      );
    }

    if (wantCompactBlf) {
      candidates.push(
        packPolygonsBLF(
          activeShapes,
          slab,
          options,
          'tight-area',
          'area',
          'largest-first',
          'blf-tight',
          'True-Shape Compact Cluster',
          'Minimizes combined bounding area across concave contours to squeeze in extra parts or preserve corner remnant.'
        )
      );
    }
  }
  // 4. Mixed Batch -> Interlock Dominant + Void/Margin Fill + Multi-Order True-Shape BLF
  else {
    const hasFillMax = activeShapes.some((s) => s.fillMax);
    const totalMixedQty = activeShapes.reduce((sum, s) => sum + (s.fillMax ? 150 : s.quantity), 0);
    const isHeavyMixed = activeShapes.length >= 4 || totalMixedQty >= 35;
    const mixedInterlock = buildInterlockMixedCandidates(activeShapes, slab, options);

    const blfList: StrategyCandidate[] = [
      packPolygonsBLF(
        activeShapes,
        slab,
        options,
        'left-block',
        'area',
        'largest-first',
        'blf-left-area',
        'Largest-First Left Block',
        'Packs largest contours tightly first, then slots smaller pieces and circles into pockets and margins.'
      ),
      packPolygonsBLF(
        activeShapes,
        slab,
        options,
        'top-block',
        'area',
        'largest-first',
        'blf-top-area',
        'Largest-First Top Strip',
        'Packs largest contours along the top edge first, then nests secondary shapes into voids.'
      ),
    ];

    if (!isHeavyMixed) {
      blfList.push(
        packPolygonsBLF(
          activeShapes,
          slab,
          options,
          'tight-area',
          'maxside',
          'largest-first',
          'blf-cluster-side',
          'Compact Cluster (Max-Side First)',
          'Places longest components first to fit tighter mixed batches cleanly.'
        ),
        packPolygonsBLF(
          activeShapes,
          slab,
          options,
          'tight-area',
          'area',
          'largest-first',
          'blf-tight-area',
          'Compact Cluster (Area First)',
          'Minimizes occupied bounding box across mixed parts to maximize remnant.'
        )
      );
    }

    if (hasFillMax) {
      blfList.push(
        packPolygonsBLF(
          activeShapes,
          slab,
          options,
          'left-block',
          'area',
          'finite-first',
          'blf-finite-first',
          'Required-First Left Block',
          'Guarantees fixed-quantity parts are placed before filling remaining space with Max-Fit shapes.'
        )
      );
      if (!isHeavyMixed) {
        blfList.push(
          packPolygonsBLF(
            activeShapes,
            slab,
            options,
            'tight-area',
            'area',
            'finite-first',
            'blf-finite-tight',
            'Required-First Compact',
            'Places all fixed-quantity parts into the tightest corner block before filling remaining space.'
          )
        );
      }
    }

    candidates = [...mixedInterlock, ...blfList];
  }

  // STRICT LEXICOGRAPHIC RULE:
  // 1. Pieces fitting ALWAYS beats remnant size (fewest unplacedCount, then most total placed parts)!
  // 2. Once piece count is equal, maximize largest & total >=10x10cm usable remnant (or minimize waste)!
  candidates.sort((a, b) => {
    if (a.unplacedCount !== b.unplacedCount) {
      return a.unplacedCount - b.unplacedCount;
    }
    if (b.placed.length !== a.placed.length) {
      return b.placed.length - a.placed.length;
    }

    const remA = a.largestRemnant?.areaMm2 ?? 0;
    const remB = b.largestRemnant?.areaMm2 ?? 0;

    if (options.goal === 'max-remnant') {
      if (Math.abs(remB - remA) > 100) return remB - remA;
      if (Math.abs(b.totalRemnantAreaMm2 - a.totalRemnantAreaMm2) > 100) {
        return b.totalRemnantAreaMm2 - a.totalRemnantAreaMm2;
      }
      if (Math.abs(a.totalUnusableAreaMm2 - b.totalUnusableAreaMm2) > 500) {
        return a.totalUnusableAreaMm2 - b.totalUnusableAreaMm2;
      }
      const cleanA =
        a.largestRemnant?.kind === 'right-strip' || a.largestRemnant?.kind === 'bottom-strip' ? 1 : 0;
      const cleanB =
        b.largestRemnant?.kind === 'right-strip' || b.largestRemnant?.kind === 'bottom-strip' ? 1 : 0;
      return cleanB - cleanA;
    }

    if (options.goal === 'guillotine') {
      const straightA =
        a.id.includes('square') || a.id.includes('hybrid') || a.id.includes('left-block') || a.id.includes('top-strip')
          ? 1
          : 0;
      const straightB =
        b.id.includes('square') || b.id.includes('hybrid') || b.id.includes('left-block') || b.id.includes('top-strip')
          ? 1
          : 0;
      if (straightB !== straightA) return straightB - straightA;
      if (Math.abs(remB - remA) > 100) return remB - remA;
      return a.totalUnusableAreaMm2 - b.totalUnusableAreaMm2;
    }

    // max-density: lowest unusable waste -> highest occupied bbox density -> largest remnant
    if (Math.abs(a.totalUnusableAreaMm2 - b.totalUnusableAreaMm2) > 500) {
      return a.totalUnusableAreaMm2 - b.totalUnusableAreaMm2;
    }
    const densA = a.partsAreaMm2 / Math.max(1, a.usedWidthMm * a.usedHeightMm);
    const densB = b.partsAreaMm2 / Math.max(1, b.usedWidthMm * b.usedHeightMm);
    if (Math.abs(densB - densA) > 0.005) return densB - densA;
    return remB - remA;
  });

  return {
    activeStrategyId: candidates[0].id,
    strategies: candidates,
    slabAreaMm2,
    usableSlabAreaMm2,
  };
}
