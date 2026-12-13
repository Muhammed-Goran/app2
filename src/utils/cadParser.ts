import { BBox, Point, ShapeKind, Unit } from '../types/nesting';
import {
  cleanPolygon,
  computeBBox,
  normalizeToOrigin,
  pointInPolygon,
  polygonArea,
} from './geometry';

export interface ParsedCadShape {
  name: string;
  kind: ShapeKind;
  vertices: Point[];
  holes?: Point[][];
  bbox: BBox;
  rawBBox: BBox; // Preserves original CAD coordinates for multi-piece rigid grouping
  areaMm2: number;
  circleRadiusMm?: number;
  detectedUnit: Unit;
}

export interface CadParseResult {
  format: 'svg' | 'dxf' | 'dwf' | 'dwg';
  detectedUnit: Unit;
  shapes: ParsedCadShape[];
  warnings: string[];
  convertedDxf?: string;
  convertedSvg?: string;
  error?: string;
}

// --- Matrix 2D for SVG transforms ---
type Mat2D = [number, number, number, number, number, number]; // [a, b, c, d, e, f]

const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m: Mat2D, p: Point): Point {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function parseTransformAttr(attr: string | null): Mat2D {
  if (!attr) return IDENTITY;
  let result: Mat2D = IDENTITY;
  const regex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attr)) !== null) {
    const fn = match[1];
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    let m: Mat2D = IDENTITY;
    if (fn === 'matrix' && args.length >= 6) {
      m = [args[0], args[1], args[2], args[3], args[4], args[5]];
    } else if (fn === 'translate') {
      m = [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0];
    } else if (fn === 'scale') {
      const sx = args[0] ?? 1;
      const sy = args[1] ?? sx;
      m = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'rotate') {
      const deg = args[0] ?? 0;
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      if (args.length >= 3) {
        const cx = args[1];
        const cy = args[2];
        m = mulMat(mulMat([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
      } else {
        m = [c, s, -s, c, 0, 0];
      }
    }
    result = mulMat(result, m);
  }
  return result;
}

// --- SVG Path Parser & Bezier/Arc Flattener ---

function tokenizePath(d: string): string[] {
  const tokens: string[] = [];
  const regex = /([a-zA-Z])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(d)) !== null) {
    tokens.push(m[0]);
  }
  return tokens;
}

function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
  };
}

function quadPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

function arcToPoints(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  fA: number,
  fS: number,
  x2: number,
  y2: number,
  segments = 16
): Point[] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-6 || ry < 1e-6) return [{ x: x2, y: y2 }];

  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const factor = den > 1e-12 ? Math.sqrt(num / den) * (fA === fS ? -1 : 1) : 0;

  const cxp = factor * ((rx * y1p) / ry);
  const cyp = factor * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angleVec = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = Math.max(-1, Math.min(1, dot / (len || 1)));
    let ang = Math.acos(ratio);
    if (ux * vy - uy * vx < 0) ang = -ang;
    return ang;
  };

  const theta1 = angleVec(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angleVec(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry
  );

  if (fS === 0 && dTheta > 0) dTheta -= 2 * Math.PI;
  if (fS === 1 && dTheta < 0) dTheta += 2 * Math.PI;

  const n = Math.max(4, Math.ceil((Math.abs(dTheta) / Math.PI) * segments));
  const pts: Point[] = [];
  for (let i = 1; i <= n; i++) {
    const t = theta1 + (dTheta * i) / n;
    const px = rx * Math.cos(t);
    const py = ry * Math.sin(t);
    pts.push({
      x: cosPhi * px - sinPhi * py + cx,
      y: sinPhi * px + cosPhi * py + cy,
    });
  }
  return pts;
}

function parseSvgPathData(d: string): { points: Point[]; closed: boolean }[] {
  const tokens = tokenizePath(d);
  const subpaths: { points: Point[]; closed: boolean }[] = [];
  let current: Point[] = [];
  let cur: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let lastCmd = '';
  let lastCubicCtrl: Point | null = null;
  let lastQuadCtrl: Point | null = null;

  let i = 0;
  const isCmd = (tok: string) => /^[a-zA-Z]$/.test(tok);
  const nextNum = () => {
    const v = parseFloat(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };

  let cmd = '';
  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
    } else if (cmd === 'M') {
      cmd = 'L';
    } else if (cmd === 'm') {
      cmd = 'l';
    }

    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();

    if (C === 'M') {
      if (current.length > 0) {
        subpaths.push({ points: current, closed: false });
      }
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      cur = { x, y };
      start = { x, y };
      current = [{ x, y }];
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') {
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      cur = { x, y };
      current.push(cur);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (C === 'H') {
      const x = nextNum() + (rel ? cur.x : 0);
      cur = { x, y: cur.y };
      current.push(cur);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (C === 'V') {
      const y = nextNum() + (rel ? cur.y : 0);
      cur = { x: cur.x, y };
      current.push(cur);
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (C === 'C') {
      const x1 = nextNum() + (rel ? cur.x : 0);
      const y1 = nextNum() + (rel ? cur.y : 0);
      const x2 = nextNum() + (rel ? cur.x : 0);
      const y2 = nextNum() + (rel ? cur.y : 0);
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      const p0 = cur;
      const p1 = { x: x1, y: y1 };
      const p2 = { x: x2, y: y2 };
      const p3 = { x, y };
      for (let s = 1; s <= 12; s++) {
        current.push(cubicPoint(p0, p1, p2, p3, s / 12));
      }
      lastCubicCtrl = p2;
      lastQuadCtrl = null;
      cur = p3;
    } else if (C === 'S') {
      const x2 = nextNum() + (rel ? cur.x : 0);
      const y2 = nextNum() + (rel ? cur.y : 0);
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      const p1 =
        (lastCmd === 'C' || lastCmd === 'S') && lastCubicCtrl
          ? { x: 2 * cur.x - lastCubicCtrl.x, y: 2 * cur.y - lastCubicCtrl.y }
          : cur;
      const p2 = { x: x2, y: y2 };
      const p3 = { x, y };
      for (let s = 1; s <= 12; s++) {
        current.push(cubicPoint(cur, p1, p2, p3, s / 12));
      }
      lastCubicCtrl = p2;
      lastQuadCtrl = null;
      cur = p3;
    } else if (C === 'Q') {
      const x1 = nextNum() + (rel ? cur.x : 0);
      const y1 = nextNum() + (rel ? cur.y : 0);
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      const p1 = { x: x1, y: y1 };
      const p2 = { x, y };
      for (let s = 1; s <= 10; s++) {
        current.push(quadPoint(cur, p1, p2, s / 10));
      }
      lastQuadCtrl = p1;
      lastCubicCtrl = null;
      cur = p2;
    } else if (C === 'T') {
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      const p1: Point =
        (lastCmd === 'Q' || lastCmd === 'T') && lastQuadCtrl
          ? { x: 2 * cur.x - lastQuadCtrl.x, y: 2 * cur.y - lastQuadCtrl.y }
          : cur;
      const p2 = { x, y };
      for (let s = 1; s <= 10; s++) {
        current.push(quadPoint(cur, p1, p2, s / 10));
      }
      lastQuadCtrl = p1;
      lastCubicCtrl = null;
      cur = p2;
    } else if (C === 'A') {
      const rx = nextNum();
      const ry = nextNum();
      const rot = nextNum();
      const large = nextNum();
      const sweep = nextNum();
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      const arcPts = arcToPoints(cur.x, cur.y, rx, ry, rot, large, sweep, x, y);
      current.push(...arcPts);
      cur = { x, y };
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (C === 'Z') {
      if (current.length > 0) {
        subpaths.push({ points: current, closed: true });
      }
      current = [];
      cur = { ...start };
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else {
      // Unknown command, skip safely
      i++;
    }
    lastCmd = C;
  }

  if (current.length > 0) {
    const first = current[0];
    const last = current[current.length - 1];
    const isClosed = Math.hypot(first.x - last.x, first.y - last.y) < 1e-2;
    subpaths.push({ points: current, closed: isClosed });
  }

  return subpaths;
}

function parseSvgLengthToMm(val: string | null): { mm: number; unit: Unit } | null {
  if (!val) return null;
  const m = val.trim().match(/^([-+]?(?:\d*\.\d+|\d+))\s*(mm|cm|m|in|pt|pc|px)?$/i);
  if (!m) return null;
  const num = parseFloat(m[1]);
  const unitRaw = (m[2] ?? 'px').toLowerCase();
  if (unitRaw === 'mm') return { mm: num, unit: 'mm' };
  if (unitRaw === 'cm') return { mm: num * 10, unit: 'cm' };
  if (unitRaw === 'm') return { mm: num * 1000, unit: 'm' };
  if (unitRaw === 'in') return { mm: num * 25.4, unit: 'in' };
  if (unitRaw === 'pt') return { mm: num * (25.4 / 72), unit: 'mm' };
  if (unitRaw === 'pc') return { mm: num * (25.4 / 6), unit: 'mm' };
  // Standard 96 DPI CSS px -> mm, or 1:1 mm if no physical units specified
  return { mm: num * (25.4 / 96), unit: 'mm' };
}

/**
 * Stitches open polylines / line segments into closed loops within `tol`.
 */
function stitchSegmentsIntoLoops(segments: Point[][], tol = 0.25): Point[][] {
  const closed: Point[][] = [];
  const open: Point[][] = [];

  for (const seg of segments) {
    if (seg.length < 2) continue;
    const first = seg[0];
    const last = seg[seg.length - 1];
    if (seg.length >= 3 && Math.hypot(first.x - last.x, first.y - last.y) <= tol) {
      closed.push(seg);
    } else {
      open.push([...seg]);
    }
  }

  let merged = true;
  while (merged && open.length > 0) {
    merged = false;
    for (let i = 0; i < open.length; i++) {
      const chain = open[i];
      if (!chain) continue;
      for (let j = i + 1; j < open.length; j++) {
        const other = open[j];
        if (!other) continue;
        const cStart = chain[0];
        const cEnd = chain[chain.length - 1];
        const oStart = other[0];
        const oEnd = other[other.length - 1];

        if (Math.hypot(cEnd.x - oStart.x, cEnd.y - oStart.y) <= tol) {
          chain.push(...other.slice(1));
          open.splice(j, 1);
          merged = true;
          break;
        } else if (Math.hypot(cEnd.x - oEnd.x, cEnd.y - oEnd.y) <= tol) {
          chain.push(...[...other].reverse().slice(1));
          open.splice(j, 1);
          merged = true;
          break;
        } else if (Math.hypot(cStart.x - oEnd.x, cStart.y - oEnd.y) <= tol) {
          chain.unshift(...other.slice(0, -1));
          open.splice(j, 1);
          merged = true;
          break;
        } else if (Math.hypot(cStart.x - oStart.x, cStart.y - oStart.y) <= tol) {
          chain.unshift(...[...other].reverse().slice(0, -1));
          open.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) {
        const cStart = chain[0];
        const cEnd = chain[chain.length - 1];
        if (chain.length >= 3 && Math.hypot(cStart.x - cEnd.x, cStart.y - cEnd.y) <= tol) {
          closed.push(chain);
          open.splice(i, 1);
        }
        break;
      }
    }
  }

  // Any remaining open chain with >= 3 points can be auto-closed if nearly closed
  for (const rem of open) {
    if (rem.length >= 3) {
      closed.push(rem);
    }
  }

  return closed;
}

/**
 * Groups nested polygons so inner polygons become holes of outer polygons.
 */
function groupPolygonsWithHoles(
  polys: { name: string; points: Point[]; circleRadiusMm?: number }[],
  detectedUnit: Unit
): ParsedCadShape[] {
  const valid = polys
    .map((p) => {
      const cleaned = cleanPolygon(p.points);
      const area = polygonArea(cleaned);
      return { ...p, points: cleaned, area };
    })
    .filter((p) => p.points.length >= 3 && p.area > 0.5)
    .sort((a, b) => b.area - a.area);

  const usedAsHole = new Set<number>();
  const shapes: ParsedCadShape[] = [];

  for (let i = 0; i < valid.length; i++) {
    if (usedAsHole.has(i)) continue;
    const outer = valid[i];
    const outerBBox = computeBBox(outer.points);
    const holesRaw: Point[][] = [];

    for (let j = i + 1; j < valid.length; j++) {
      if (usedAsHole.has(j)) continue;
      const inner = valid[j];
      const innerBBox = computeBBox(inner.points);
      if (
        innerBBox.minX >= outerBBox.minX &&
        innerBBox.maxX <= outerBBox.maxX &&
        innerBBox.minY >= outerBBox.minY &&
        innerBBox.maxY <= outerBBox.maxY &&
        pointInPolygon(inner.points[0].x, inner.points[0].y, outer.points)
      ) {
        holesRaw.push(inner.points);
        usedAsHole.add(j);
      }
    }

    const norm = normalizeToOrigin(outer.points);
    const holes = holesRaw.map((h) =>
      h.map((pt) => ({
        x: pt.x - computeBBox(outer.points).minX,
        y: pt.y - computeBBox(outer.points).minY,
      }))
    );

    const holeArea = holesRaw.reduce((acc, h) => acc + polygonArea(h), 0);
    shapes.push({
      name: outer.name,
      kind: outer.circleRadiusMm ? 'circle' : 'cad',
      vertices: norm.vertices,
      holes: holes.length > 0 ? holes : undefined,
      bbox: norm.bbox,
      rawBBox: outerBBox,
      areaMm2: Math.max(1, outer.area - holeArea),
      circleRadiusMm: outer.circleRadiusMm,
      detectedUnit,
    });
  }

  return shapes;
}

export function parseSvgContent(svgText: string, fileName: string): CadParseResult {
  const warnings: string[] = [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    return {
      format: 'svg',
      detectedUnit: 'mm',
      shapes: [],
      warnings: [],
      error: 'Invalid SVG XML structure.',
    };
  }

  const svgEl = doc.querySelector('svg');
  if (!svgEl) {
    return {
      format: 'svg',
      detectedUnit: 'mm',
      shapes: [],
      warnings: [],
      error: 'No <svg> root element found.',
    };
  }

  // Determine scale factor from SVG user units -> mm
  let scaleToMm = 1; // Default 1 user unit = 1 mm if viewBox-only
  let detectedUnit: Unit = 'mm';

  const wAttr = svgEl.getAttribute('width');
  const hAttr = svgEl.getAttribute('height');
  const vbAttr = svgEl.getAttribute('viewBox');

  const wParsed = parseSvgLengthToMm(wAttr);
  const hParsed = parseSvgLengthToMm(hAttr);

  if (wParsed && wAttr && /(mm|cm|m|in|pt|pc)$/i.test(wAttr.trim())) {
    detectedUnit = wParsed.unit;
    if (vbAttr) {
      const vb = vbAttr.trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[2] > 0) {
        scaleToMm = wParsed.mm / vb[2];
      }
    } else {
      // Scale factor directly from physical units when no viewBox
      scaleToMm = wAttr.endsWith('cm')
        ? 10
        : wAttr.endsWith('in')
          ? 25.4
          : wAttr.endsWith('m') && !wAttr.endsWith('mm')
            ? 1000
            : 1;
    }
  } else if (hParsed && hAttr && /(mm|cm|m|in|pt|pc)$/i.test(hAttr.trim())) {
    detectedUnit = hParsed.unit;
    if (vbAttr) {
      const vb = vbAttr.trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[3] > 0) {
        scaleToMm = hParsed.mm / vb[3];
      }
    }
  } else if (!vbAttr && wAttr && hAttr) {
    // px only
    scaleToMm = 1;
  }

  const extracted: { name: string; points: Point[]; circleRadiusMm?: number }[] = [];
  const openSegments: Point[][] = [];
  let shapeIndex = 1;

  const baseName = fileName.replace(/\.[^.]+$/, '');

  function walk(node: Element, parentMat: Mat2D) {
    const tag = node.tagName.toLowerCase();
    if (tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'style' || tag === 'title') {
      return;
    }
    const localMat = parseTransformAttr(node.getAttribute('transform'));
    const mat = mulMat(parentMat, localMat);

    const transformPts = (pts: Point[]) =>
      pts.map((p) => {
        const tp = applyMat(mat, p);
        return { x: tp.x * scaleToMm, y: tp.y * scaleToMm };
      });

    const elemLabel = node.getAttribute('id') || `${baseName} #${shapeIndex}`;

    if (tag === 'path') {
      const d = node.getAttribute('d');
      if (d) {
        const subpaths = parseSvgPathData(d);
        // If multiple closed subpaths in one <path>, treat largest as outer and others as potential holes or shapes
        const closedOnes = subpaths.filter((s) => s.closed && s.points.length >= 3);
        const openOnes = subpaths.filter((s) => !s.closed && s.points.length >= 2);
        for (const sub of closedOnes) {
          extracted.push({ name: `${elemLabel}`, points: transformPts(sub.points) });
          shapeIndex++;
        }
        for (const sub of openOnes) {
          openSegments.push(transformPts(sub.points));
        }
      }
    } else if (tag === 'rect') {
      const x = parseFloat(node.getAttribute('x') ?? '0') || 0;
      const y = parseFloat(node.getAttribute('y') ?? '0') || 0;
      const w = parseFloat(node.getAttribute('width') ?? '0') || 0;
      const h = parseFloat(node.getAttribute('height') ?? '0') || 0;
      if (w > 0 && h > 0) {
        extracted.push({
          name: elemLabel,
          points: transformPts([
            { x, y },
            { x: x + w, y },
            { x: x + w, y: y + h },
            { x, y: y + h },
          ]),
        });
        shapeIndex++;
      }
    } else if (tag === 'circle') {
      const cx = parseFloat(node.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(node.getAttribute('cy') ?? '0') || 0;
      const r = parseFloat(node.getAttribute('r') ?? '0') || 0;
      if (r > 0) {
        const pts: Point[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (2 * Math.PI * k) / 48;
          pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
        const tPts = transformPts(pts);
        const bb = computeBBox(tPts);
        const isUniformCircle = Math.abs(bb.width - bb.height) < 0.05;
        extracted.push({
          name: elemLabel,
          points: tPts,
          circleRadiusMm: isUniformCircle ? bb.width / 2 : undefined,
        });
        shapeIndex++;
      }
    } else if (tag === 'ellipse') {
      const cx = parseFloat(node.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(node.getAttribute('cy') ?? '0') || 0;
      const rx = parseFloat(node.getAttribute('rx') ?? '0') || 0;
      const ry = parseFloat(node.getAttribute('ry') ?? '0') || 0;
      if (rx > 0 && ry > 0) {
        const pts: Point[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (2 * Math.PI * k) / 48;
          pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
        }
        extracted.push({ name: elemLabel, points: transformPts(pts) });
        shapeIndex++;
      }
    } else if (tag === 'polygon' || tag === 'polyline') {
      const ptsAttr = node.getAttribute('points') ?? '';
      const nums = ptsAttr
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number);
      const pts: Point[] = [];
      for (let k = 0; k + 1 < nums.length; k += 2) {
        pts.push({ x: nums[k], y: nums[k + 1] });
      }
      if (pts.length >= 3 && tag === 'polygon') {
        extracted.push({ name: elemLabel, points: transformPts(pts) });
        shapeIndex++;
      } else if (pts.length >= 2) {
        openSegments.push(transformPts(pts));
      }
    } else if (tag === 'line') {
      const x1 = parseFloat(node.getAttribute('x1') ?? '0') || 0;
      const y1 = parseFloat(node.getAttribute('y1') ?? '0') || 0;
      const x2 = parseFloat(node.getAttribute('x2') ?? '0') || 0;
      const y2 = parseFloat(node.getAttribute('y2') ?? '0') || 0;
      openSegments.push(transformPts([{ x: x1, y: y1 }, { x: x2, y: y2 }]));
    }

    for (let c = 0; c < node.children.length; c++) {
      walk(node.children[c], mat);
    }
  }

  walk(svgEl, IDENTITY);

  if (openSegments.length > 0) {
    const stitched = stitchSegmentsIntoLoops(openSegments, 0.5);
    stitched.forEach((loop, idx) => {
      extracted.push({ name: `${baseName} Loop ${idx + 1}`, points: loop });
    });
  }

  const shapes = groupPolygonsWithHoles(extracted, detectedUnit);
  if (shapes.length === 0) {
    warnings.push('No closed vector contours were found in this SVG.');
  }

  return {
    format: 'svg',
    detectedUnit,
    shapes,
    warnings,
  };
}

// --- AutoCAD DXF Parser ---

function bulgeToArcPoints(p1: Point, p2: Point, bulge: number): Point[] {
  if (Math.abs(bulge) < 1e-6) return [p2];
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return [p2];

  const theta = 4 * Math.atan(bulge);
  const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const sagitta = Math.abs(bulge) * (chord / 2);
  const distToCenter = radius - sagitta;

  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const sign = bulge > 0 ? 1 : -1;

  // When |theta| > PI, center lies on the opposite side
  const flip = Math.abs(theta) > Math.PI ? -1 : 1;
  const cx = mx + sign * flip * nx * distToCenter;
  const cy = my + sign * flip * ny * distToCenter;

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.ceil((Math.abs(theta) / Math.PI) * 16));
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const a = startAngle + (theta * i) / steps;
    pts.push({
      x: cx + radius * Math.cos(a),
      y: cy + radius * Math.sin(a),
    });
  }
  return pts;
}

export function parseDxfContent(dxfText: string, fileName: string): CadParseResult {
  const warnings: string[] = [];
  const lines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    const value = lines[i + 1].trim();
    if (!Number.isNaN(code)) {
      pairs.push({ code, value });
    }
  }

  let insUnits = 4; // Default mm
  let inHeader = false;
  let inEntities = false;
  let currentVar = '';

  for (let i = 0; i < pairs.length; i++) {
    const { code, value } = pairs[i];
    if (code === 0 && value === 'SECTION') {
      const next = pairs[i + 1];
      if (next && next.code === 2) {
        inHeader = next.value === 'HEADER';
        inEntities = next.value === 'ENTITIES';
      }
    } else if (code === 0 && value === 'ENDSEC') {
      inHeader = false;
      inEntities = false;
    } else if (inHeader) {
      if (code === 9) currentVar = value;
      else if (currentVar === '$INSUNITS' && code === 70) {
        insUnits = parseInt(value, 10) || 4;
      }
    } else if (inEntities) {
      break;
    }
  }

  // DXF $INSUNITS mapping -> mm multiplier
  let unitScale = 1;
  let detectedUnit: Unit = 'mm';
  if (insUnits === 1) {
    unitScale = 25.4;
    detectedUnit = 'in';
  } else if (insUnits === 2) {
    unitScale = 304.8;
    detectedUnit = 'in';
  } else if (insUnits === 5) {
    unitScale = 10;
    detectedUnit = 'cm';
  } else if (insUnits === 6) {
    unitScale = 1000;
    detectedUnit = 'm';
  } else {
    unitScale = 1;
    detectedUnit = 'mm';
  }

  // Parse ENTITIES
  const extracted: { name: string; points: Point[]; circleRadiusMm?: number }[] = [];
  const openSegments: Point[][] = [];
  const baseName = fileName.replace(/\.[^.]+$/, '');

  let idx = 0;
  while (idx < pairs.length) {
    if (pairs[idx].code === 0 && pairs[idx].value === 'SECTION' && pairs[idx + 1]?.value === 'ENTITIES') {
      idx += 2;
      break;
    }
    idx++;
  }

  let entityCount = 0;
  let shapeIdx = 1;

  while (idx < pairs.length) {
    const p = pairs[idx];
    if (p.code === 0 && p.value === 'ENDSEC') break;
    if (p.code !== 0) {
      idx++;
      continue;
    }

    const type = p.value;
    idx++;
    entityCount++;

    // Collect entity group codes until next code === 0
    const props: { code: number; value: string }[] = [];
    while (idx < pairs.length && pairs[idx].code !== 0) {
      props.push(pairs[idx]);
      idx++;
    }

    const getNum = (code: number, def = 0) => {
      const f = props.find((x) => x.code === code);
      return f ? parseFloat(f.value) || def : def;
    };

    if (type === 'LINE') {
      const x1 = getNum(10) * unitScale;
      const y1 = -getNum(20) * unitScale; // Flip Y from CAD (+Y up) to screen (+Y down)
      const x2 = getNum(11) * unitScale;
      const y2 = -getNum(21) * unitScale;
      openSegments.push([
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ]);
    } else if (type === 'CIRCLE') {
      const cx = getNum(10) * unitScale;
      const cy = -getNum(20) * unitScale;
      const r = Math.abs(getNum(40)) * unitScale;
      if (r > 0) {
        const pts: Point[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (2 * Math.PI * k) / 48;
          pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
        extracted.push({
          name: `${baseName} Circle #${shapeIdx++}`,
          points: pts,
          circleRadiusMm: r,
        });
      }
    } else if (type === 'ARC') {
      const cx = getNum(10) * unitScale;
      const cy = -getNum(20) * unitScale;
      const r = Math.abs(getNum(40)) * unitScale;
      const startDeg = getNum(50);
      let endDeg = getNum(51);
      if (endDeg <= startDeg) endDeg += 360;
      if (r > 0) {
        const steps = Math.max(6, Math.ceil(((endDeg - startDeg) / 180) * 16));
        const pts: Point[] = [];
        for (let k = 0; k <= steps; k++) {
          const deg = startDeg + ((endDeg - startDeg) * k) / steps;
          const rad = (deg * Math.PI) / 180;
          pts.push({ x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) });
        }
        openSegments.push(pts);
      }
    } else if (type === 'ELLIPSE') {
      const cx = getNum(10) * unitScale;
      const cy = -getNum(20) * unitScale;
      const mx = getNum(11) * unitScale;
      const my = -getNum(21) * unitScale;
      const ratio = getNum(40, 1);
      const startParam = getNum(41, 0);
      const endParam = getNum(42, Math.PI * 2);
      const majorLen = Math.hypot(mx, my);
      const angle = Math.atan2(my, mx);
      const minorLen = majorLen * ratio;
      const isClosed = Math.abs(endParam - startParam - Math.PI * 2) < 0.05;
      const steps = 40;
      const pts: Point[] = [];
      for (let k = 0; k <= (isClosed ? steps - 1 : steps); k++) {
        const t = startParam + ((endParam - startParam) * k) / steps;
        const lx = majorLen * Math.cos(t);
        const ly = minorLen * Math.sin(t);
        pts.push({
          x: cx + lx * Math.cos(angle) - ly * Math.sin(angle),
          y: cy + lx * Math.sin(angle) + ly * Math.cos(angle),
        });
      }
      if (isClosed) {
        extracted.push({ name: `${baseName} #${shapeIdx++}`, points: pts });
      } else {
        openSegments.push(pts);
      }
    } else if (type === 'LWPOLYLINE') {
      const flags = Math.round(getNum(70, 0));
      const isClosed = (flags & 1) === 1;
      const verts: { x: number; y: number; bulge: number }[] = [];
      let curV: { x?: number; y?: number; bulge: number } = { bulge: 0 };

      for (const pr of props) {
        if (pr.code === 10) {
          if (curV.x !== undefined && curV.y !== undefined) {
            verts.push({ x: curV.x, y: curV.y, bulge: curV.bulge });
          }
          curV = { x: parseFloat(pr.value) * unitScale, bulge: 0 };
        } else if (pr.code === 20) {
          curV.y = -parseFloat(pr.value) * unitScale;
        } else if (pr.code === 42) {
          curV.bulge = parseFloat(pr.value) || 0;
        }
      }
      if (curV.x !== undefined && curV.y !== undefined) {
        verts.push({ x: curV.x, y: curV.y, bulge: curV.bulge });
      }

      if (verts.length >= 2) {
        const pts: Point[] = [{ x: verts[0].x, y: verts[0].y }];
        for (let k = 0; k < verts.length - 1; k++) {
          const v1 = verts[k];
          const v2 = verts[k + 1];
          // Note: Y was flipped, so negate bulge
          pts.push(...bulgeToArcPoints(v1, v2, -v1.bulge));
        }
        if (isClosed && verts.length >= 3) {
          const last = verts[verts.length - 1];
          const first = verts[0];
          if (Math.abs(last.bulge) > 1e-6) {
            pts.push(...bulgeToArcPoints(last, first, -last.bulge));
          }
          extracted.push({ name: `${baseName} #${shapeIdx++}`, points: pts });
        } else {
          openSegments.push(pts);
        }
      }
    } else if (type === 'POLYLINE') {
      const flags = Math.round(getNum(70, 0));
      const isClosed = (flags & 1) === 1;
      const verts: { x: number; y: number; bulge: number }[] = [];
      while (idx < pairs.length) {
        if (pairs[idx].code === 0 && pairs[idx].value === 'SEQEND') {
          idx++;
          break;
        }
        if (pairs[idx].code === 0 && pairs[idx].value === 'VERTEX') {
          idx++;
          let vx = 0;
          let vy = 0;
          let vb = 0;
          while (idx < pairs.length && pairs[idx].code !== 0) {
            if (pairs[idx].code === 10) vx = parseFloat(pairs[idx].value) * unitScale;
            if (pairs[idx].code === 20) vy = -parseFloat(pairs[idx].value) * unitScale;
            if (pairs[idx].code === 42) vb = parseFloat(pairs[idx].value) || 0;
            idx++;
          }
          verts.push({ x: vx, y: vy, bulge: vb });
        } else {
          idx++;
        }
      }
      if (verts.length >= 2) {
        const pts: Point[] = [{ x: verts[0].x, y: verts[0].y }];
        for (let k = 0; k < verts.length - 1; k++) {
          pts.push(...bulgeToArcPoints(verts[k], verts[k + 1], -verts[k].bulge));
        }
        if (isClosed && verts.length >= 3) {
          const last = verts[verts.length - 1];
          if (Math.abs(last.bulge) > 1e-6) {
            pts.push(...bulgeToArcPoints(last, verts[0], -last.bulge));
          }
          extracted.push({ name: `${baseName} #${shapeIdx++}`, points: pts });
        } else {
          openSegments.push(pts);
        }
      }
    } else if (type === 'SPLINE') {
      const flags = Math.round(getNum(70, 0));
      const isClosed = (flags & 1) === 1;
      // Prefer fit points (11, 21), fallback to control points (10, 20)
      const fitPts: Point[] = [];
      const ctrlPts: Point[] = [];
      let fx: number | null = null;
      let cx: number | null = null;
      for (const pr of props) {
        if (pr.code === 11) fx = parseFloat(pr.value) * unitScale;
        else if (pr.code === 21 && fx !== null) {
          fitPts.push({ x: fx, y: -parseFloat(pr.value) * unitScale });
          fx = null;
        } else if (pr.code === 10) cx = parseFloat(pr.value) * unitScale;
        else if (pr.code === 20 && cx !== null) {
          ctrlPts.push({ x: cx, y: -parseFloat(pr.value) * unitScale });
          cx = null;
        }
      }
      const pts = fitPts.length >= 3 ? fitPts : ctrlPts;
      if (pts.length >= 3 && isClosed) {
        extracted.push({ name: `${baseName} Spline #${shapeIdx++}`, points: pts });
      } else if (pts.length >= 2) {
        openSegments.push(pts);
      }
    }
  }

  if (openSegments.length > 0) {
    const stitched = stitchSegmentsIntoLoops(openSegments, 0.5);
    stitched.forEach((loop, i) => {
      extracted.push({ name: `${baseName} Contour ${i + 1}`, points: loop });
    });
  }

  const shapes = groupPolygonsWithHoles(extracted, detectedUnit);
  if (entityCount === 0 || shapes.length === 0) {
    warnings.push(
      'No closed 2D polylines, circles, or stitched contours were detected in this DXF file.'
    );
  }

  return {
    format: 'dxf',
    detectedUnit,
    shapes,
    warnings,
  };
}

let libredwgPromise: Promise<import('@mlightcad/libredwg-web').LibreDwgEx> | null = null;

async function getLibreDwg() {
  if (!libredwgPromise) {
    libredwgPromise = (async () => {
      const { LibreDwg } = await import('@mlightcad/libredwg-web');
      return LibreDwg.create('/wasm');
    })();
  }
  return libredwgPromise;
}

async function convertAndParseDwg(file: File): Promise<CadParseResult> {
  try {
    const buffer = await file.arrayBuffer();
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');

    // 1. Primary path: lossless DWG -> ASCII DXF conversion via LibreDWG
    let convertedDxf: string | undefined;
    let dxfParsed: CadParseResult | null = null;
    try {
      const dxfBytes = libredwg.dwg_write_dxf(buffer);
      if (dxfBytes && dxfBytes.length > 0) {
        convertedDxf = new TextDecoder('utf-8').decode(dxfBytes);
        dxfParsed = parseDxfContent(convertedDxf, file.name);
        if (dxfParsed.shapes.length > 0) {
          return {
            ...dxfParsed,
            format: 'dwg',
            convertedDxf,
            warnings: [
              'Converted AutoCAD .DWG to .DXF in-browser via LibreDWG.',
              ...dxfParsed.warnings,
            ],
          };
        }
      }
    } catch {
      // Fall through to direct database -> SVG extraction
    }

    // 2. Fallback path: Read DWG into DwgDatabase and convert directly to SVG
    let dwgPtr: number | undefined;
    try {
      dwgPtr = libredwg.dwg_read_data(buffer, Dwg_File_Type.DWG);
      if (dwgPtr) {
        const db = libredwg.convert(dwgPtr);
        const svgText = libredwg.dwg_to_svg(db);
        if (svgText && svgText.includes('<svg')) {
          const svgParsed = parseSvgContent(svgText, file.name);
          return {
            ...svgParsed,
            format: 'dwg',
            convertedDxf,
            convertedSvg: svgText,
            warnings: [
              'Converted AutoCAD .DWG geometry via LibreDWG.',
              ...svgParsed.warnings,
            ],
          };
        }
      }
    } finally {
      if (dwgPtr) {
        libredwg.dwg_free(dwgPtr);
      }
    }

    if (dxfParsed) {
      return {
        ...dxfParsed,
        format: 'dwg',
        convertedDxf,
      };
    }

    return {
      format: 'dwg',
      detectedUnit: 'mm',
      shapes: [],
      warnings: [],
      error:
        'Could not extract closed 2D contours from this DWG file. Try saving as AutoCAD 2010–2018 DXF/DWG or verify the drawing contains 2D polylines, circles, lines, or arcs.',
    };
  } catch (err) {
    return {
      format: 'dwg',
      detectedUnit: 'mm',
      shapes: [],
      warnings: [],
      error: `Failed to convert DWG file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function parseCadFile(file: File): Promise<CadParseResult> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.svg')) {
    const text = await file.text();
    return parseSvgContent(text, file.name);
  }

  if (lower.endsWith('.dxf')) {
    const text = await file.text();
    return parseDxfContent(text, file.name);
  }

  if (lower.endsWith('.dwg')) {
    return convertAndParseDwg(file);
  }

  if (lower.endsWith('.dwf') || lower.endsWith('.dwfx')) {
    const text = await file.slice(0, 1024).text();
    if (text.startsWith('(DWF')) {
      return {
        format: 'dwf',
        detectedUnit: 'mm',
        shapes: [],
        warnings: [],
        error:
          'Autodesk DWF plot packages contain compressed W2D binary streams. Please export your drawing as AutoCAD DXF (.dxf) or SVG (.svg) for exact 1:1 millimeter vector nesting.',
      };
    }
    return {
      format: 'dwf',
      detectedUnit: 'mm',
      shapes: [],
      warnings: [],
      error:
        'Compressed DWF/DWFx packages cannot be extracted directly in-browser. Please save/export as DXF (.dxf) or SVG (.svg) from your CAD software.',
    };
  }

  return {
    format: 'dxf',
    detectedUnit: 'mm',
    shapes: [],
    warnings: [],
    error: `Unsupported file extension "${file.name}". Please upload an .svg or .dxf file.`,
  };
}
