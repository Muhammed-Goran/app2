export type Unit = 'mm' | 'cm' | 'm' | 'in';

export interface Point {
  x: number;
  y: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export type ShapeKind =
  | 'circle'
  | 'rectangle'
  | 'triangle'
  | 'star'
  | 'polygon'
  | 'lshape'
  | 'custom'
  | 'cad'
  | 'compound';

export type TriangleVariant = 'equilateral' | 'right' | 'isosceles';

export interface ShapeParams {
  // Circle
  diameterMm?: number;
  // Rectangle / Triangle / L-shape
  widthMm?: number;
  heightMm?: number;
  cornerRadiusMm?: number;
  // Triangle
  triangleVariant?: TriangleVariant;
  // Star
  starPoints?: number;
  outerDiameterMm?: number;
  innerDiameterMm?: number;
  // Regular polygon
  sides?: number;
  // L-shape
  legWidthMm?: number;
  legHeightMm?: number;
}

export interface SubContour {
  name?: string;
  vertices: Point[];
  holes?: Point[][];
  circleRadiusMm?: number;
  circleCenter?: Point;
}

export interface ShapeItem {
  id: string;
  name: string;
  kind: ShapeKind;
  color: string;
  quantity: number;
  fillMax: boolean; // If true, pack as many of this shape as physically fit
  allowRotation: boolean;
  // Geometry normalized in mm with minX=0, minY=0
  vertices: Point[];
  // Holes (optional for imported CAD shapes, preserved for visual & DXF export)
  holes?: Point[][];
  // Compound rigid contours (when multiple picked pieces are locked to be cut in one piece)
  subContours?: SubContour[];
  // Exact analytical radius if kind === 'circle'
  circleRadiusMm?: number;
  // Original parameters for quick editing
  params?: ShapeParams;
  areaMm2: number;
  bbox: BBox;
  sourceFile?: string;
}

export interface SlabConfig {
  widthMm: number;
  heightMm: number;
  displayUnit: Unit;
  kerfMm: number; // Saw blade or waterjet cut width
  marginMm: number; // Rough slab edge trim margin
  materialName: string;
}

export type OptimizationGoal = 'max-remnant' | 'max-density' | 'guillotine';

export type RotationMode = 'none' | '90' | '180' | '30' | '15';

export interface PackingOptions {
  goal: OptimizationGoal;
  rotationMode: RotationMode;
  preferDirection: 'left-block' | 'top-block' | 'auto';
}

export interface PlacedPart {
  instanceId: string;
  shapeId: string;
  name: string;
  kind: ShapeKind;
  color: string;
  sequence: number; // 1-based cut order
  x: number; // Translation of rotated shape's bbox minX on slab (mm)
  y: number; // Translation of rotated shape's bbox minY on slab (mm)
  angleDeg: number; // Rotation applied to shape's base vertices
  vertices: Point[]; // World-space vertices on the slab (mm)
  holes?: Point[][]; // World-space holes
  subContours?: SubContour[]; // World-space rigid sub-contours for compound one-piece cuts
  center: Point; // Center on slab (mm)
  circleRadiusMm?: number;
  bbox: BBox;
  areaMm2: number;
}

export interface RemnantRect {
  x: number;
  y: number;
  width: number;
  height: number;
  areaMm2: number;
  kind: 'right-strip' | 'bottom-strip' | 'free-rect';
}

export interface StrategyCandidate {
  id: string;
  label: string;
  description: string;
  placed: PlacedPart[];
  unplacedCount: number;
  totalRequested: number;
  partsAreaMm2: number;
  largestRemnant: RemnantRect | null;
  secondaryRemnants: RemnantRect[];
  totalRemnantAreaMm2: number;
  totalUnusableAreaMm2: number;
  usedWidthMm: number;
  usedHeightMm: number;
  computeTimeMs: number;
}

export interface NestingResult {
  activeStrategyId: string;
  strategies: StrategyCandidate[];
  slabAreaMm2: number;
  usableSlabAreaMm2: number;
}
