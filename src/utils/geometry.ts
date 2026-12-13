import { BBox, Point, PlacedPart, RemnantRect, ShapeParams, SubContour, TriangleVariant } from '../types/nesting';

export const SHAPE_PALETTE = [
  '#0F4C81', // Classic architectural cobalt
  '#0D9488', // Deep teal
  '#B45309', // Warm bronze
  '#4338CA', // Indigo
  '#0369A1', // Cerulean
  '#15803D', // Forest
  '#7C2D12', // Sienna
  '#334155', // Slate
];

export function computeBBox(points: Point[]): BBox {
  if (points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function polygonSignedArea(points: Point[]): number {
  let area = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += points[i].x * points[j].y - points[j].x * points[i].y;
  }
  return area / 2;
}

export function polygonArea(points: Point[]): number {
  return Math.abs(polygonSignedArea(points));
}

export function ensureCCW(points: Point[]): Point[] {
  if (points.length < 3) return points;
  if (polygonSignedArea(points) < 0) {
    return [...points].reverse();
  }
  return points;
}

export function cleanPolygon(points: Point[], eps = 1e-4): Point[] {
  if (points.length === 0) return [];
  const deduped: Point[] = [];
  for (const p of points) {
    if (
      deduped.length === 0 ||
      Math.hypot(p.x - deduped[deduped.length - 1].x, p.y - deduped[deduped.length - 1].y) > eps
    ) {
      deduped.push({ x: p.x, y: p.y });
    }
  }
  if (
    deduped.length > 1 &&
    Math.hypot(deduped[0].x - deduped[deduped.length - 1].x, deduped[0].y - deduped[deduped.length - 1].y) <= eps
  ) {
    deduped.pop();
  }
  return ensureCCW(deduped);
}

export function normalizeToOrigin(points: Point[]): { vertices: Point[]; bbox: BBox } {
  const cleaned = cleanPolygon(points);
  const rawBox = computeBBox(cleaned);
  const vertices = cleaned.map((p) => ({
    x: p.x - rawBox.minX,
    y: p.y - rawBox.minY,
  }));
  return {
    vertices,
    bbox: computeBBox(vertices),
  };
}

export function rotatePoints(points: Point[], angleDeg: number): { vertices: Point[]; bbox: BBox } {
  if (Math.abs(angleDeg % 360) < 1e-7) {
    return normalizeToOrigin(points);
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotated = points.map((p) => ({
    x: p.x * cos - p.y * sin,
    y: p.x * sin + p.y * cos,
  }));
  return normalizeToOrigin(rotated);
}

export function translatePoints(points: Point[], dx: number, dy: number): Point[] {
  return points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

export function polygonCentroid(points: Point[]): Point {
  const n = points.length;
  if (n === 0) return { x: 0, y: 0 };
  let signedArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const a = p0.x * p1.y - p1.x * p0.y;
    signedArea += a;
    cx += (p0.x + p1.x) * a;
    cy += (p0.y + p1.y) * a;
  }
  signedArea *= 0.5;
  if (Math.abs(signedArea) < 1e-6) {
    const bbox = computeBBox(points);
    return { x: (bbox.minX + bbox.maxX) / 2, y: (bbox.minY + bbox.maxY) / 2 };
  }
  return {
    x: cx / (6 * signedArea),
    y: cy / (6 * signedArea),
  };
}

// --- Shape Generators (normalized in mm, minX=0, minY=0) ---

export function createCirclePolygon(diameterMm: number, segments = 48): Point[] {
  const r = diameterMm / 2;
  const pts: Point[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (2 * Math.PI * i) / segments;
    pts.push({
      x: r + r * Math.cos(theta),
      y: r + r * Math.sin(theta),
    });
  }
  return normalizeToOrigin(pts).vertices;
}

export function createRectanglePolygon(widthMm: number, heightMm: number, cornerRadiusMm = 0): Point[] {
  const r = Math.min(cornerRadiusMm, widthMm / 2, heightMm / 2);
  if (r <= 0.01) {
    return [
      { x: 0, y: 0 },
      { x: widthMm, y: 0 },
      { x: widthMm, y: heightMm },
      { x: 0, y: heightMm },
    ];
  }
  const pts: Point[] = [];
  const steps = 6;
  const corners = [
    { cx: widthMm - r, cy: r, start: -Math.PI / 2, end: 0 },
    { cx: widthMm - r, cy: heightMm - r, start: 0, end: Math.PI / 2 },
    { cx: r, cy: heightMm - r, start: Math.PI / 2, end: Math.PI },
    { cx: r, cy: r, start: Math.PI, end: (3 * Math.PI) / 2 },
  ];
  for (const c of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = c.start + ((c.end - c.start) * i) / steps;
      pts.push({ x: c.cx + r * Math.cos(a), y: c.cy + r * Math.sin(a) });
    }
  }
  return normalizeToOrigin(pts).vertices;
}

export function createTrianglePolygon(
  widthMm: number,
  heightMm: number,
  variant: TriangleVariant = 'equilateral'
): Point[] {
  if (variant === 'right') {
    return [
      { x: 0, y: 0 },
      { x: widthMm, y: 0 },
      { x: 0, y: heightMm },
    ];
  }
  if (variant === 'equilateral') {
    const h = (widthMm * Math.sqrt(3)) / 2;
    return [
      { x: 0, y: 0 },
      { x: widthMm, y: 0 },
      { x: widthMm / 2, y: h },
    ];
  }
  // isosceles
  return [
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm / 2, y: heightMm },
  ];
}

export function createStarPolygon(
  pointsCount: number,
  outerDiameterMm: number,
  innerDiameterMm: number
): Point[] {
  const n = Math.max(3, Math.min(24, Math.round(pointsCount)));
  const rOuter = outerDiameterMm / 2;
  const rInner = Math.min(rOuter * 0.95, Math.max(rOuter * 0.1, innerDiameterMm / 2));
  const pts: Point[] = [];
  const total = n * 2;
  // Start pointing straight up (-PI/2)
  for (let i = 0; i < total; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const angle = -Math.PI / 2 + (i * Math.PI) / n;
    pts.push({
      x: r * Math.cos(angle),
      y: r * Math.sin(angle),
    });
  }
  return normalizeToOrigin(pts).vertices;
}

export function createRegularPolygon(sides: number, diameterMm: number): Point[] {
  const n = Math.max(3, Math.min(36, Math.round(sides)));
  const r = diameterMm / 2;
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
    pts.push({
      x: r * Math.cos(angle),
      y: r * Math.sin(angle),
    });
  }
  return normalizeToOrigin(pts).vertices;
}

export function createLShapePolygon(
  widthMm: number,
  heightMm: number,
  legWidthMm: number,
  legHeightMm: number
): Point[] {
  const lw = Math.min(widthMm * 0.9, Math.max(1, legWidthMm));
  const lh = Math.min(heightMm * 0.9, Math.max(1, legHeightMm));
  return normalizeToOrigin([
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm, y: lh },
    { x: lw, y: lh },
    { x: lw, y: heightMm },
    { x: 0, y: heightMm },
  ]).vertices;
}

export function buildShapeGeometry(kind: string, params: ShapeParams): {
  vertices: Point[];
  areaMm2: number;
  bbox: BBox;
  circleRadiusMm?: number;
} {
  if (kind === 'circle') {
    const d = Math.max(1, params.diameterMm ?? 70);
    const r = d / 2;
    const vertices = createCirclePolygon(d, 48);
    return {
      vertices,
      areaMm2: Math.PI * r * r,
      bbox: { minX: 0, minY: 0, maxX: d, maxY: d, width: d, height: d },
      circleRadiusMm: r,
    };
  }
  if (kind === 'rectangle') {
    const w = Math.max(1, params.widthMm ?? 300);
    const h = Math.max(1, params.heightMm ?? 200);
    const cr = Math.max(0, params.cornerRadiusMm ?? 0);
    const vertices = createRectanglePolygon(w, h, cr);
    return {
      vertices,
      areaMm2: polygonArea(vertices),
      bbox: computeBBox(vertices),
    };
  }
  if (kind === 'triangle') {
    const w = Math.max(1, params.widthMm ?? 200);
    const h = Math.max(1, params.heightMm ?? 173.2);
    const variant = params.triangleVariant ?? 'equilateral';
    const vertices = createTrianglePolygon(w, h, variant);
    return {
      vertices,
      areaMm2: polygonArea(vertices),
      bbox: computeBBox(vertices),
    };
  }
  if (kind === 'star') {
    const pts = params.starPoints ?? 5;
    const od = Math.max(2, params.outerDiameterMm ?? 200);
    const id = Math.max(1, params.innerDiameterMm ?? od * 0.42);
    const vertices = createStarPolygon(pts, od, id);
    return {
      vertices,
      areaMm2: polygonArea(vertices),
      bbox: computeBBox(vertices),
    };
  }
  if (kind === 'polygon') {
    const sides = params.sides ?? 6;
    const od = Math.max(2, params.outerDiameterMm ?? 200);
    const vertices = createRegularPolygon(sides, od);
    return {
      vertices,
      areaMm2: polygonArea(vertices),
      bbox: computeBBox(vertices),
    };
  }
  if (kind === 'lshape') {
    const w = Math.max(10, params.widthMm ?? 600);
    const h = Math.max(10, params.heightMm ?? 500);
    const lw = Math.max(5, params.legWidthMm ?? 220);
    const lh = Math.max(5, params.legHeightMm ?? 220);
    const vertices = createLShapePolygon(w, h, lw, lh);
    return {
      vertices,
      areaMm2: polygonArea(vertices),
      bbox: computeBBox(vertices),
    };
  }
  const fallback = createRectanglePolygon(100, 100);
  return {
    vertices: fallback,
    areaMm2: 10000,
    bbox: computeBBox(fallback),
  };
}

// --- Exact 2D Polygon Collision & Kerf Clearance ---

export function pointInPolygon(px: number, py: number, poly: Point[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const val = (by - ay) * (cx - bx) - (bx - ax) * (cy - by);
  if (Math.abs(val) < 1e-9) return 0;
  return val > 0 ? 1 : 2;
}

function onSegment(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  return (
    bx <= Math.max(ax, cx) + 1e-9 &&
    bx >= Math.min(ax, cx) - 1e-9 &&
    by <= Math.max(ay, cy) + 1e-9 &&
    by >= Math.min(ay, cy) - 1e-9
  );
}

export function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(ax, ay, cx, cy, bx, by)) return true;
  if (o2 === 0 && onSegment(ax, ay, dx, dy, bx, by)) return true;
  if (o3 === 0 && onSegment(cx, cy, ax, ay, dx, dy)) return true;
  if (o4 === 0 && onSegment(cx, cy, bx, by, dx, dy)) return true;
  return false;
}

export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * vx;
  const projY = ay + t * vy;
  const dx = px - projX;
  const dy = py - projY;
  return dx * dx + dy * dy;
}

/**
 * Exact collision & kerf clearance check between two world-space polygons.
 * Returns TRUE if they overlap OR come strictly closer than `kerfMm`.
 */
export function polygonsCollideOrTooClose(
  polyA: Point[],
  bboxA: BBox,
  polyB: Point[],
  bboxB: BBox,
  kerfMm: number
): boolean {
  const epsKerf = Math.max(0, kerfMm - 1e-4);
  if (
    bboxA.maxX + epsKerf <= bboxB.minX ||
    bboxB.maxX + epsKerf <= bboxA.minX ||
    bboxA.maxY + epsKerf <= bboxB.minY ||
    bboxB.maxY + epsKerf <= bboxA.minY
  ) {
    return false;
  }

  // 1. Vertex inside opposite polygon
  for (let i = 0; i < polyA.length; i++) {
    if (pointInPolygon(polyA[i].x, polyA[i].y, polyB)) return true;
  }
  for (let i = 0; i < polyB.length; i++) {
    if (pointInPolygon(polyB[i].x, polyB[i].y, polyA)) return true;
  }

  const nA = polyA.length;
  const nB = polyB.length;

  // 2. Edge-edge intersections
  for (let i = 0; i < nA; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % nA];
    for (let j = 0; j < nB; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % nB];
      if (segmentsIntersect(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)) {
        return true;
      }
    }
  }

  // 3. Exact vertex-to-edge distance for kerf clearance
  if (epsKerf > 0) {
    const kerfSq = epsKerf * epsKerf;
    for (let i = 0; i < nA; i++) {
      const p = polyA[i];
      for (let j = 0; j < nB; j++) {
        const b1 = polyB[j];
        const b2 = polyB[(j + 1) % nB];
        if (pointToSegmentDistSq(p.x, p.y, b1.x, b1.y, b2.x, b2.y) < kerfSq) {
          return true;
        }
      }
    }
    for (let j = 0; j < nB; j++) {
      const p = polyB[j];
      for (let i = 0; i < nA; i++) {
        const a1 = polyA[i];
        const a2 = polyA[(i + 1) % nA];
        if (pointToSegmentDistSq(p.x, p.y, a1.x, a1.y, a2.x, a2.y) < kerfSq) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Zero-allocation collision & kerf check between a local-space polygon translated by (ox, oy)
 * and a world-space polygon polyB.
 */
export function polygonsCollideOffset(
  localPolyA: Point[],
  ox: number,
  oy: number,
  shiftedBoxA: BBox,
  polyB: Point[],
  bboxB: BBox,
  kerfMm: number
): boolean {
  const epsKerf = Math.max(0, kerfMm - 1e-4);
  if (
    shiftedBoxA.maxX + epsKerf <= bboxB.minX ||
    bboxB.maxX + epsKerf <= shiftedBoxA.minX ||
    shiftedBoxA.maxY + epsKerf <= bboxB.minY ||
    bboxB.maxY + epsKerf <= shiftedBoxA.minY
  ) {
    return false;
  }

  const nA = localPolyA.length;
  const nB = polyB.length;

  for (let i = 0; i < nA; i++) {
    if (pointInPolygon(localPolyA[i].x + ox, localPolyA[i].y + oy, polyB)) return true;
  }
  for (let i = 0; i < nB; i++) {
    if (pointInPolygon(polyB[i].x - ox, polyB[i].y - oy, localPolyA)) return true;
  }

  for (let i = 0; i < nA; i++) {
    const p1 = localPolyA[i];
    const p2 = localPolyA[(i + 1) % nA];
    const a1x = p1.x + ox;
    const a1y = p1.y + oy;
    const a2x = p2.x + ox;
    const a2y = p2.y + oy;
    for (let j = 0; j < nB; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % nB];
      if (segmentsIntersect(a1x, a1y, a2x, a2y, b1.x, b1.y, b2.x, b2.y)) {
        return true;
      }
    }
  }

  if (epsKerf > 0) {
    const kerfSq = epsKerf * epsKerf;
    for (let i = 0; i < nA; i++) {
      const px = localPolyA[i].x + ox;
      const py = localPolyA[i].y + oy;
      for (let j = 0; j < nB; j++) {
        const b1 = polyB[j];
        const b2 = polyB[(j + 1) % nB];
        if (pointToSegmentDistSq(px, py, b1.x, b1.y, b2.x, b2.y) < kerfSq) {
          return true;
        }
      }
    }
    for (let j = 0; j < nB; j++) {
      const px = polyB[j].x - ox;
      const py = polyB[j].y - oy;
      for (let i = 0; i < nA; i++) {
        const a1 = localPolyA[i];
        const a2 = localPolyA[(i + 1) % nA];
        if (pointToSegmentDistSq(px, py, a1.x, a1.y, a2.x, a2.y) < kerfSq) {
          return true;
        }
      }
    }
  }

  return false;
}

export const MIN_REMNANT_SIDE_MM = 100; // 10 cm × 10 cm minimum usable remnant

function pointToRectDistSq(px: number, py: number, rx1: number, ry1: number, rx2: number, ry2: number): number {
  const dx = px < rx1 ? rx1 - px : px > rx2 ? px - rx2 : 0;
  const dy = py < ry1 ? ry1 - py : py > ry2 ? py - ry2 : 0;
  return dx * dx + dy * dy;
}

function isAxisRectVerts(verts: Point[]): boolean {
  if (verts.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % 4];
    if (Math.abs(a.x - b.x) > 0.05 && Math.abs(a.y - b.y) > 0.05) return false;
  }
  return true;
}

function rectCollidesWithContour(
  rx1: number,
  ry1: number,
  rx2: number,
  ry2: number,
  verts: Point[],
  b: BBox,
  circleR: number | undefined,
  circleCenter: Point | undefined,
  kerfMm: number
): boolean {
  const pad = Math.max(0, kerfMm - 1e-4);
  if (rx2 + pad <= b.minX || b.maxX + pad <= rx1 || ry2 + pad <= b.minY || b.maxY + pad <= ry1) {
    return false;
  }

  if (circleR !== undefined && circleCenter) {
    const minDist = circleR + pad;
    return pointToRectDistSq(circleCenter.x, circleCenter.y, rx1, ry1, rx2, ry2) < minDist * minDist;
  }

  if (isAxisRectVerts(verts)) {
    return true;
  }

  // Vertex of polygon inside padded rect
  for (let i = 0; i < verts.length; i++) {
    const p = verts[i];
    if (p.x >= rx1 - pad && p.x <= rx2 + pad && p.y >= ry1 - pad && p.y <= ry2 + pad) {
      return true;
    }
  }

  // Corner of rect inside polygon
  if (
    pointInPolygon(rx1, ry1, verts) ||
    pointInPolygon(rx2, ry1, verts) ||
    pointInPolygon(rx2, ry2, verts) ||
    pointInPolygon(rx1, ry2, verts)
  ) {
    return true;
  }

  // Edge intersections & kerf distance between rect edges and polygon edges
  const rPts: Point[] = [
    { x: rx1, y: ry1 },
    { x: rx2, y: ry1 },
    { x: rx2, y: ry2 },
    { x: rx1, y: ry2 },
  ];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const c = verts[(i + 1) % n];
    for (let j = 0; j < 4; j++) {
      const r1 = rPts[j];
      const r2 = rPts[(j + 1) % 4];
      if (segmentsIntersect(a.x, a.y, c.x, c.y, r1.x, r1.y, r2.x, r2.y)) return true;
    }
  }

  if (pad > 0) {
    const padSq = pad * pad;
    for (let j = 0; j < 4; j++) {
      const rp = rPts[j];
      for (let i = 0; i < n; i++) {
        const a = verts[i];
        const c = verts[(i + 1) % n];
        if (pointToSegmentDistSq(rp.x, rp.y, a.x, a.y, c.x, c.y) < padSq) return true;
      }
    }
  }

  return false;
}

/**
 * Computes all non-overlapping contiguous usable rectangular remnants on the slab
 * (minimum 10 cm × 10 cm / 100 mm × 100 mm) after accounting for placed parts,
 * trim margins, and saw kerf, expanding extracted pockets to exact millimeter clearance.
 */
export function computeUsableRemnants(
  slabWidthMm: number,
  slabHeightMm: number,
  marginMm: number,
  kerfMm: number,
  placed: PlacedPart[]
): {
  largest: RemnantRect | null;
  secondary: RemnantRect[];
  totalRemnantAreaMm2: number;
  usedWidthMm: number;
  usedHeightMm: number;
} {
  const usableMinX = marginMm;
  const usableMinY = marginMm;
  const usableMaxX = Math.max(marginMm, slabWidthMm - marginMm);
  const usableMaxY = Math.max(marginMm, slabHeightMm - marginMm);
  const usableW = usableMaxX - usableMinX;
  const usableH = usableMaxY - usableMinY;

  if (usableW < MIN_REMNANT_SIDE_MM - 1e-4 || usableH < MIN_REMNANT_SIDE_MM - 1e-4) {
    let maxPartX = usableMinX;
    let maxPartY = usableMinY;
    for (const p of placed) {
      if (p.bbox.maxX > maxPartX) maxPartX = p.bbox.maxX;
      if (p.bbox.maxY > maxPartY) maxPartY = p.bbox.maxY;
    }
    return {
      largest: null,
      secondary: [],
      totalRemnantAreaMm2: 0,
      usedWidthMm: placed.length > 0 ? Math.max(0, maxPartX - usableMinX) : 0,
      usedHeightMm: placed.length > 0 ? Math.max(0, maxPartY - usableMinY) : 0,
    };
  }

  if (placed.length === 0) {
    const full: RemnantRect = {
      x: usableMinX,
      y: usableMinY,
      width: usableW,
      height: usableH,
      areaMm2: usableW * usableH,
      kind: 'free-rect',
    };
    return {
      largest: full,
      secondary: [],
      totalRemnantAreaMm2: full.areaMm2,
      usedWidthMm: 0,
      usedHeightMm: 0,
    };
  }

  let maxPartX = usableMinX;
  let maxPartY = usableMinY;
  for (const p of placed) {
    if (p.bbox.maxX > maxPartX) maxPartX = p.bbox.maxX;
    if (p.bbox.maxY > maxPartY) maxPartY = p.bbox.maxY;
  }

  const usedWidthMm = Math.max(0, maxPartX - usableMinX);
  const usedHeightMm = Math.max(0, maxPartY - usableMinY);

  // Flatten collision contours once for exact edge expansion & verification
  const contourEntries: {
    verts: Point[];
    b: BBox;
    circleR?: number;
    circleCenter?: Point;
  }[] = [];
  for (const part of placed) {
    if (part.subContours && part.subContours.length > 0) {
      for (const sc of part.subContours) {
        contourEntries.push({
          verts: sc.vertices,
          b: computeBBox(sc.vertices),
          circleR: sc.circleRadiusMm,
          circleCenter: sc.circleCenter,
        });
      }
    } else {
      contourEntries.push({
        verts: part.vertices,
        b: part.bbox,
        circleR: part.circleRadiusMm,
        circleCenter: part.center,
      });
    }
  }

  const stripCandidates: RemnantRect[] = [];

  // 1. Clean bridge-saw vertical guillotine remnant on the right (>= 10 cm × 10 cm)
  const rightStartX = maxPartX + kerfMm;
  if (usableMaxX - rightStartX >= MIN_REMNANT_SIDE_MM - 1e-4 && usableH >= MIN_REMNANT_SIDE_MM - 1e-4) {
    const w = usableMaxX - rightStartX;
    stripCandidates.push({
      x: rightStartX,
      y: usableMinY,
      width: w,
      height: usableH,
      areaMm2: w * usableH,
      kind: 'right-strip',
    });
  }

  // 2. Clean bridge-saw horizontal guillotine remnant on the bottom (>= 10 cm × 10 cm)
  const bottomStartY = maxPartY + kerfMm;
  if (usableMaxY - bottomStartY >= MIN_REMNANT_SIDE_MM - 1e-4 && usableW >= MIN_REMNANT_SIDE_MM - 1e-4) {
    const h = usableMaxY - bottomStartY;
    stripCandidates.push({
      x: usableMinX,
      y: bottomStartY,
      width: usableW,
      height: h,
      areaMm2: usableW * h,
      kind: 'bottom-strip',
    });
  }

  // 3. Exact Maximal Empty Rectangles via 144×92 occupancy grid + histogram peeling + mm-exact edge expansion
  const cols = 144;
  const rows = 92;
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const halfDiag = Math.hypot(cellW, cellH) * 0.5;
  const occupied = new Uint8Array(cols * rows);

  for (const ce of contourEntries) {
    const pad = kerfMm;
    const minC = Math.max(0, Math.floor((ce.b.minX - pad - usableMinX) / cellW));
    const maxC = Math.min(cols - 1, Math.floor((ce.b.maxX + pad - usableMinX) / cellW));
    const minR = Math.max(0, Math.floor((ce.b.minY - pad - usableMinY) / cellH));
    const maxR = Math.min(rows - 1, Math.floor((ce.b.maxY + pad - usableMinY) / cellH));

    if (ce.circleR === undefined && isAxisRectVerts(ce.verts)) {
      for (let r = minR; r <= maxR; r++) {
        const rowOff = r * cols;
        for (let c = minC; c <= maxC; c++) {
          occupied[rowOff + c] = 1;
        }
      }
      continue;
    }

    const rLimitSq = ce.circleR !== undefined ? (ce.circleR + pad + halfDiag) * (ce.circleR + pad + halfDiag) : 0;
    const nearDist = pad + Math.max(cellW, cellH) * 0.52;

    for (let r = minR; r <= maxR; r++) {
      const cy = usableMinY + (r + 0.5) * cellH;
      const rowOff = r * cols;
      for (let c = minC; c <= maxC; c++) {
        const idx = rowOff + c;
        if (occupied[idx]) continue;
        const cx = usableMinX + (c + 0.5) * cellW;
        if (ce.circleR !== undefined && ce.circleCenter) {
          const dx = cx - ce.circleCenter.x;
          const dy = cy - ce.circleCenter.y;
          if (dx * dx + dy * dy <= rLimitSq) {
            occupied[idx] = 1;
          }
        } else {
          if (
            pointInPolygon(cx, cy, ce.verts) ||
            (cx >= ce.b.minX - pad &&
              cx <= ce.b.maxX + pad &&
              cy >= ce.b.minY - pad &&
              cy <= ce.b.maxY + pad &&
              isPointNearPolygon(cx, cy, ce.verts, nearDist))
          ) {
            occupied[idx] = 1;
          }
        }
      }
    }
  }

  const claimed: RemnantRect[] = [];
  const rectClear = (rx1: number, ry1: number, rx2: number, ry2: number): boolean => {
    if (rx1 < usableMinX - 1e-4 || ry1 < usableMinY - 1e-4 || rx2 > usableMaxX + 1e-4 || ry2 > usableMaxY + 1e-4) {
      return false;
    }
    for (const cr of claimed) {
      if (rx1 < cr.x + cr.width - 1e-3 && rx2 > cr.x + 1e-3 && ry1 < cr.y + cr.height - 1e-3 && ry2 > cr.y + 1e-3) {
        return false;
      }
    }
    for (const ce of contourEntries) {
      if (rectCollidesWithContour(rx1, ry1, rx2, ry2, ce.verts, ce.b, ce.circleR, ce.circleCenter, kerfMm)) {
        return false;
      }
    }
    return true;
  };

  // Analytically expands each grid-found rectangle outward to exact millimeter clearance
  const expandExactRect = (rect: RemnantRect): RemnantRect => {
    let x1 = rect.x;
    let y1 = rect.y;
    let x2 = rect.x + rect.width;
    let y2 = rect.y + rect.height;

    const expandSide = (
      startGood: number,
      targetLimit: number,
      makeCoords: (val: number) => [number, number, number, number]
    ): number => {
      if (Math.abs(targetLimit - startGood) < 0.5) return startGood;
      const [tx1, ty1, tx2, ty2] = makeCoords(targetLimit);
      if (rectClear(tx1, ty1, tx2, ty2)) return targetLimit;
      let good = startGood;
      let bad = targetLimit;
      for (let it = 0; it < 10; it++) {
        const mid = (good + bad) / 2;
        const [mx1, my1, mx2, my2] = makeCoords(mid);
        if (rectClear(mx1, my1, mx2, my2)) good = mid;
        else bad = mid;
      }
      return good;
    };

    // Expand larger sides outward cleanly
    x2 = expandSide(x2, usableMaxX, (v) => [x1, y1, v, y2]);
    y2 = expandSide(y2, usableMaxY, (v) => [x1, y1, x2, v]);
    x1 = expandSide(x1, usableMinX, (v) => [v, y1, x2, y2]);
    y1 = expandSide(y1, usableMinY, (v) => [x1, v, x2, y2]);

    const w = x2 - x1;
    const h = y2 - y1;
    return {
      x: x1,
      y: y1,
      width: w,
      height: h,
      areaMm2: w * h,
      kind: rect.kind,
    };
  };

  const heights = new Int32Array(cols);
  const stack: number[] = [];

  const findMaxRectInGrid = (): { rect: RemnantRect; c1: number; r1: number; c2: number; r2: number } | null => {
    heights.fill(0);
    let bestStrictArea = 0;
    let bestStrictCells = { c1: 0, r1: 0, c2: 0, r2: 0 };
    let bestNearArea = 0;
    let bestNearCells = { c1: 0, r1: 0, c2: 0, r2: 0 };

    const nearPadW = Math.min(35, cellW * 1.15);
    const nearPadH = Math.min(35, cellH * 1.15);

    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        heights[c] = occupied[rowOff + c] === 0 ? heights[c] + 1 : 0;
      }
      stack.length = 0;
      for (let c = 0; c <= cols; c++) {
        const h = c === cols ? 0 : heights[c];
        while (stack.length > 0 && heights[stack[stack.length - 1]] > h) {
          const top = stack.pop()!;
          const rectH = heights[top];
          const left = stack.length === 0 ? 0 : stack[stack.length - 1] + 1;
          const rectW = c - left;
          const gw = rectW * cellW;
          const gh = rectH * cellH;
          if (gw >= MIN_REMNANT_SIDE_MM - 1e-4 && gh >= MIN_REMNANT_SIDE_MM - 1e-4) {
            const area = gw * gh;
            if (area > bestStrictArea) {
              bestStrictArea = area;
              bestStrictCells = { c1: left, r1: r - rectH + 1, c2: c, r2: r + 1 };
            }
          } else if (gw >= MIN_REMNANT_SIDE_MM - nearPadW && gh >= MIN_REMNANT_SIDE_MM - nearPadH) {
            const area = gw * gh;
            if (area > bestNearArea) {
              bestNearArea = area;
              bestNearCells = { c1: left, r1: r - rectH + 1, c2: c, r2: r + 1 };
            }
          }
        }
        stack.push(c);
      }
    }

    const tryCells = (cells: { c1: number; r1: number; c2: number; r2: number }) => {
      const gx = usableMinX + cells.c1 * cellW;
      const gy = usableMinY + cells.r1 * cellH;
      const gw = (cells.c2 - cells.c1) * cellW;
      const gh = (cells.r2 - cells.r1) * cellH;
      const expanded = expandExactRect({
        x: gx,
        y: gy,
        width: gw,
        height: gh,
        areaMm2: gw * gh,
        kind: 'free-rect',
      });
      if (expanded.width < MIN_REMNANT_SIDE_MM - 1e-4 || expanded.height < MIN_REMNANT_SIDE_MM - 1e-4) {
        return null;
      }
      return { rect: expanded, ...cells };
    };

    const strictRes = bestStrictArea > 0 ? tryCells(bestStrictCells) : null;
    const nearRes = bestNearArea > 0 ? tryCells(bestNearCells) : null;
    if (strictRes && nearRes) {
      return nearRes.rect.areaMm2 > strictRes.rect.areaMm2 ? nearRes : strictRes;
    }
    return strictRes ?? nearRes;
  };

  const firstGrid = findMaxRectInGrid();
  stripCandidates.sort((a, b) => b.areaMm2 - a.areaMm2);
  const bestStrip = stripCandidates[0] ?? null;

  let largest: RemnantRect | null = null;
  if (firstGrid && bestStrip) {
    largest = bestStrip.areaMm2 >= firstGrid.rect.areaMm2 * 0.94 ? bestStrip : firstGrid.rect;
  } else {
    largest = bestStrip ?? firstGrid?.rect ?? null;
  }

  if (!largest) {
    return { largest: null, secondary: [], totalRemnantAreaMm2: 0, usedWidthMm, usedHeightMm };
  }

  const markRectOccupied = (rect: RemnantRect) => {
    claimed.push(rect);
    const c1 = Math.max(0, Math.floor((rect.x - usableMinX) / cellW));
    const c2 = Math.min(cols - 1, Math.floor((rect.x + rect.width - usableMinX - 1e-4) / cellW));
    const r1 = Math.max(0, Math.floor((rect.y - usableMinY) / cellH));
    const r2 = Math.min(rows - 1, Math.floor((rect.y + rect.height - usableMinY - 1e-4) / cellH));
    for (let r = r1; r <= r2; r++) {
      const rowOff = r * cols;
      for (let c = c1; c <= c2; c++) {
        occupied[rowOff + c] = 1;
      }
    }
  };

  markRectOccupied(largest);

  // Iteratively peel non-overlapping usable secondary remnants >= 10 cm × 10 cm
  const secondary: RemnantRect[] = [];
  for (let iter = 0; iter < 24; iter++) {
    const next = findMaxRectInGrid();
    if (!next) {
      // Clear any sub-threshold cells so we don't infinite-loop
      break;
    }
    secondary.push(next.rect);
    markRectOccupied(next.rect);
  }

  const totalRemnantAreaMm2 =
    largest.areaMm2 + secondary.reduce((acc, r) => acc + r.areaMm2, 0);

  return { largest, secondary, totalRemnantAreaMm2, usedWidthMm, usedHeightMm };
}

function isPointNearPolygon(px: number, py: number, poly: Point[], maxDist: number): boolean {
  const maxDistSq = maxDist * maxDist;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (pointToSegmentDistSq(px, py, a.x, a.y, b.x, b.y) <= maxDistSq) {
      return true;
    }
  }
  return false;
}

export function convexHull(points: Point[]): Point[] {
  if (points.length <= 3) return cleanPolygon(points);
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return cleanPolygon([...lower, ...upper]);
}

export function buildCompoundGeometry(
  entries: {
    name?: string;
    vertices: Point[];
    holes?: Point[][];
    circleRadiusMm?: number;
    offsetX: number;
    offsetY: number;
  }[]
): {
  vertices: Point[];
  subContours: SubContour[];
  bbox: BBox;
  areaMm2: number;
} {
  const positioned = entries.map((e) => {
    const verts = translatePoints(e.vertices, e.offsetX, e.offsetY);
    const holes = e.holes?.map((h) => translatePoints(h, e.offsetX, e.offsetY));
    const b = computeBBox(verts);
    return {
      name: e.name,
      vertices: verts,
      holes,
      circleRadiusMm: e.circleRadiusMm,
      circleCenter: e.circleRadiusMm
        ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }
        : undefined,
    };
  });

  const allPts = positioned.flatMap((c) => c.vertices);
  const globalBox = computeBBox(allPts);

  const subContours: SubContour[] = positioned.map((c) => ({
    name: c.name,
    vertices: translatePoints(c.vertices, -globalBox.minX, -globalBox.minY),
    holes: c.holes?.map((h) => translatePoints(h, -globalBox.minX, -globalBox.minY)),
    circleRadiusMm: c.circleRadiusMm,
    circleCenter: c.circleCenter
      ? { x: c.circleCenter.x - globalBox.minX, y: c.circleCenter.y - globalBox.minY }
      : undefined,
  }));

  const normalizedAll = subContours.flatMap((c) => c.vertices);
  const hull = convexHull(normalizedAll);
  const bbox = computeBBox(normalizedAll);
  const areaMm2 = subContours.reduce((acc, c) => {
    const holeA = (c.holes ?? []).reduce((hAcc, h) => hAcc + polygonArea(h), 0);
    return acc + Math.max(1, polygonArea(c.vertices) - holeA);
  }, 0);

  return {
    vertices: hull,
    subContours,
    bbox,
    areaMm2,
  };
}

