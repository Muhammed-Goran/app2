import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Eye, Grid, Hash, MousePointerClick } from 'lucide-react';
import { PlacedPart, SlabConfig, StrategyCandidate } from '../types/nesting';
import { formatArea, formatLength, fromMm } from '../utils/units';

interface SlabCanvasProps {
  slab: SlabConfig;
  strategy: StrategyCandidate;
  selectedPartId: string | null;
  onSelectPart: (part: PlacedPart | null) => void;
  isDark?: boolean;
}

interface PrecomputedPartGeom {
  outerD?: string;
  pathD?: string;
  subPaths?: ({ outerD: string; pathD: string } | null)[];
}

interface StaticPartsLayerProps {
  placed: PlacedPart[];
  precomputedPaths: (PrecomputedPartGeom | null)[];
  kerfMm: number;
  showKerfHalo: boolean;
  isDark: boolean;
  partFillDefault: string;
}

const StaticPartsLayer = React.memo<StaticPartsLayerProps>(
  ({ placed, precomputedPaths, kerfMm, showKerfHalo, isDark, partFillDefault }) => {
    const hasKerf = showKerfHalo && kerfMm > 0;
    const kerfCircleStroke = isDark ? 'rgba(251, 146, 60, 0.28)' : 'rgba(217, 119, 6, 0.25)';
    const kerfPolyStroke = isDark ? 'rgba(251, 146, 60, 0.26)' : 'rgba(217, 119, 6, 0.22)';

    return (
      <>
        {placed.map((part, partIdx) => {
          const partStroke = isDark ? '#38BDF8' : part.color;

          if (part.circleRadiusMm !== undefined) {
            return (
              <g key={part.instanceId} data-part-idx={partIdx} className="cursor-pointer">
                {hasKerf && (
                  <circle
                    cx={part.center.x}
                    cy={part.center.y}
                    r={part.circleRadiusMm + kerfMm / 2}
                    fill="none"
                    stroke={kerfCircleStroke}
                    strokeWidth={kerfMm}
                  />
                )}
                <circle
                  cx={part.center.x}
                  cy={part.center.y}
                  r={part.circleRadiusMm}
                  fill={partFillDefault}
                  stroke={partStroke}
                  strokeWidth={1.15}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          }

          const cachedGeom = precomputedPaths[partIdx];

          if (part.subContours && part.subContours.length > 0) {
            return (
              <g key={part.instanceId} data-part-idx={partIdx} className="cursor-pointer">
                <rect
                  x={part.bbox.minX}
                  y={part.bbox.minY}
                  width={part.bbox.width}
                  height={part.bbox.height}
                  fill={isDark ? 'rgba(56, 189, 248, 0.04)' : 'rgba(15, 76, 129, 0.03)'}
                  stroke="#6B7280"
                  strokeWidth={0.85}
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="6 4"
                />
                {part.subContours.map((sc, sIdx) => {
                  if (sc.circleRadiusMm !== undefined && sc.circleCenter) {
                    return (
                      <g key={sIdx}>
                        {hasKerf && (
                          <circle
                            cx={sc.circleCenter.x}
                            cy={sc.circleCenter.y}
                            r={sc.circleRadiusMm + kerfMm / 2}
                            fill="none"
                            stroke={kerfCircleStroke}
                            strokeWidth={kerfMm}
                          />
                        )}
                        <circle
                          cx={sc.circleCenter.x}
                          cy={sc.circleCenter.y}
                          r={sc.circleRadiusMm}
                          fill={partFillDefault}
                          stroke={partStroke}
                          strokeWidth={1.15}
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    );
                  }
                  const scPaths = cachedGeom?.subPaths?.[sIdx];
                  const sOuter = scPaths?.outerD ?? '';
                  const sPath = scPaths?.pathD ?? sOuter;
                  return (
                    <g key={sIdx}>
                      {hasKerf && (
                        <path
                          d={sOuter}
                          fill="none"
                          stroke={kerfPolyStroke}
                          strokeWidth={kerfMm}
                          strokeLinejoin="round"
                        />
                      )}
                      <path
                        d={sPath}
                        fillRule="evenodd"
                        fill={partFillDefault}
                        stroke={partStroke}
                        strokeWidth={1.15}
                        vectorEffect="non-scaling-stroke"
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })}
              </g>
            );
          }

          const outerD = cachedGeom?.outerD ?? '';
          const pathD = cachedGeom?.pathD ?? outerD;

          return (
            <g key={part.instanceId} data-part-idx={partIdx} className="cursor-pointer">
              {hasKerf && (
                <path
                  d={outerD}
                  fill="none"
                  stroke={kerfPolyStroke}
                  strokeWidth={kerfMm}
                  strokeLinejoin="round"
                />
              )}
              <path
                d={pathD}
                fillRule="evenodd"
                fill={partFillDefault}
                stroke={partStroke}
                strokeWidth={1.15}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            </g>
          );
        })}
      </>
    );
  }
);

export const SlabCanvas: React.FC<SlabCanvasProps> = ({
  slab,
  strategy,
  selectedPartId,
  onSelectPart,
  isDark = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 900, height: 560 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [wheelZoomEnabled, setWheelZoomEnabled] = useState(false);
  const panStart = useRef({ x: 0, y: 0, panX: 0, panY: 0, moved: false });

  const [hoveredPart, setHoveredPart] = useState<PlacedPart | null>(null);
  const [showNumbers, setShowNumbers] = useState(true);
  const [showMarbleGrain, setShowMarbleGrain] = useState(true);
  const [showKerfHalo, setShowKerfHalo] = useState(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.width > 100 && cr.height > 100) {
          setSize({ width: cr.width, height: cr.height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const baseScale = useMemo(() => {
    const padX = 110;
    const padY = 96;
    const availW = Math.max(100, size.width - padX);
    const availH = Math.max(100, size.height - padY);
    return Math.min(availW / Math.max(1, slab.widthMm), availH / Math.max(1, slab.heightMm));
  }, [size.width, size.height, slab.widthMm, slab.heightMm]);

  const effectiveScale = baseScale * zoom;

  const fitToView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    fitToView();
  }, [slab.widthMm, slab.heightMm, fitToView]);

  const viewRef = useRef({ zoom, pan, size, baseScale, slabW: slab.widthMm, slabH: slab.heightMm });
  viewRef.current = { zoom, pan, size, baseScale, slabW: slab.widthMm, slabH: slab.heightMm };

  const zoomAroundScreenPoint = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const { zoom: curZ, pan: curPan, size: curSize, baseScale: curBase, slabW, slabH } = viewRef.current;
    const nextZoom = Math.max(0.35, Math.min(25, curZ * factor));
    const ratio = nextZoom / curZ;

    if (clientX !== undefined && clientY !== undefined && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;

      const curScale = curBase * curZ;
      const curOriginX = (curSize.width - slabW * curScale) / 2 + curPan.x;
      const curOriginY = (curSize.height - slabH * curScale) / 2 + curPan.y;

      const newScale = curBase * nextZoom;
      const nextOriginX = px - (px - curOriginX) * ratio;
      const nextOriginY = py - (py - curOriginY) * ratio;

      const nextPanX = nextOriginX - (curSize.width - slabW * newScale) / 2;
      const nextPanY = nextOriginY - (curSize.height - slabH * newScale) / 2;

      setZoom(nextZoom);
      setPan({ x: nextPanX, y: nextPanY });
    } else {
      setZoom(nextZoom);
      setPan({ x: curPan.x * ratio, y: curPan.y * ratio });
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      const shouldZoom = wheelZoomEnabled || e.ctrlKey || e.metaKey;
      if (!shouldZoom) return;
      e.preventDefault();
      e.stopPropagation();

      const clampedDelta = Math.max(-120, Math.min(120, e.deltaY));
      const factor = Math.exp(-clampedDelta * (e.ctrlKey ? 0.008 : 0.0022));
      zoomAroundScreenPoint(factor, e.clientX, e.clientY);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [wheelZoomEnabled, zoomAroundScreenPoint]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.button === 1) e.preventDefault();
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y, moved: false };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      panStart.current.moved = true;
    }
    setPan({ x: panStart.current.panX + dx, y: panStart.current.panY + dy });
  };

  const handleMouseUp = () => {
    setIsPanning(false);
  };

  const slabPixelW = slab.widthMm * effectiveScale;
  const slabPixelH = slab.heightMm * effectiveScale;
  const originX = (size.width - slabPixelW) / 2 + pan.x;
  const originY = (size.height - slabPixelH) / 2 + pan.y;

  const rulerTicks = useMemo(() => {
    const targetPxPerTick = 85;
    const mmPerTickApprox = targetPxPerTick / Math.max(0.001, effectiveScale);
    const valInUnit = fromMm(mmPerTickApprox, slab.displayUnit);
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, valInUnit))));
    const norm = valInUnit / pow10;
    const niceNorm = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
    const stepUnit = niceNorm * pow10;
    const stepMm =
      slab.displayUnit === 'm'
        ? stepUnit * 1000
        : slab.displayUnit === 'cm'
          ? stepUnit * 10
          : slab.displayUnit === 'in'
            ? stepUnit * 25.4
            : stepUnit;

    const xTicks: { mm: number; label: string }[] = [];
    for (let mm = 0; mm <= slab.widthMm + 1e-4; mm += stepMm) {
      const v = Number(fromMm(mm, slab.displayUnit).toFixed(3));
      xTicks.push({ mm, label: `${v}` });
    }
    const yTicks: { mm: number; label: string }[] = [];
    for (let mm = 0; mm <= slab.heightMm + 1e-4; mm += stepMm) {
      const v = Number(fromMm(mm, slab.displayUnit).toFixed(3));
      yTicks.push({ mm, label: `${v}` });
    }
    return { xTicks, yTicks };
  }, [effectiveScale, slab.widthMm, slab.heightMm, slab.displayUnit]);

  const selectedPartObj = useMemo(
    () => (selectedPartId ? strategy.placed.find((p) => p.instanceId === selectedPartId) ?? null : null),
    [selectedPartId, strategy.placed]
  );
  const activeInspect = hoveredPart ?? selectedPartObj;

  const precomputedPaths = useMemo<(PrecomputedPartGeom | null)[]>(() => {
    const ptsToPath = (pts: { x: number; y: number }[]) => {
      if (pts.length === 0) return '';
      let d = `M ${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
      for (let i = 1; i < pts.length; i++) {
        d += ` L ${pts[i].x.toFixed(2)},${pts[i].y.toFixed(2)}`;
      }
      return d + ' Z';
    };

    return strategy.placed.map((part) => {
      if (part.circleRadiusMm !== undefined) return null;
      if (part.subContours && part.subContours.length > 0) {
        return {
          subPaths: part.subContours.map((sc) => {
            if (sc.circleRadiusMm !== undefined && sc.circleCenter) return null;
            const outerD = ptsToPath(sc.vertices);
            const holesD = (sc.holes ?? []).map(ptsToPath).join(' ');
            return {
              outerD,
              pathD: holesD ? `${outerD} ${holesD}` : outerD,
            };
          }),
        };
      }
      const outerD = ptsToPath(part.vertices);
      const holesD = (part.holes ?? []).map(ptsToPath).join(' ');
      return {
        outerD,
        pathD: holesD ? `${outerD} ${holesD}` : outerD,
      };
    });
  }, [strategy.placed]);

  const highlightedParts = useMemo(() => {
    const list: { part: PlacedPart; idx: number }[] = [];
    if (selectedPartObj) {
      const idx = strategy.placed.indexOf(selectedPartObj);
      if (idx >= 0) list.push({ part: selectedPartObj, idx });
    }
    if (hoveredPart && hoveredPart.instanceId !== selectedPartObj?.instanceId) {
      const idx = strategy.placed.indexOf(hoveredPart);
      if (idx >= 0) list.push({ part: hoveredPart, idx });
    }
    return list;
  }, [selectedPartObj, hoveredPart, strategy.placed]);

  const getPartIndexFromEvent = (target: EventTarget | null): number | null => {
    if (!(target instanceof Element)) return null;
    const g = target.closest('[data-part-idx]');
    if (!g) return null;
    const raw = g.getAttribute('data-part-idx');
    if (raw === null) return null;
    const idx = Number(raw);
    return Number.isInteger(idx) && idx >= 0 && idx < strategy.placed.length ? idx : null;
  };

  // AutoCAD charcoal dark colors & neutral architectural light colors (zero brown)
  const rulerLineColor = isDark ? '#525A66' : '#94A3B8';
  const rulerTickColor = isDark ? '#6E7785' : '#64748B';
  const rulerTextColor = isDark ? '#D1D5DB' : '#475569';
  const slabStrokeColor = isDark ? '#9CA3AF' : '#0F172A';
  const partFillDefault = isDark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(15, 76, 129, 0.14)';
  const partFillSelected = isDark ? 'rgba(56, 189, 248, 0.36)' : 'rgba(15, 76, 129, 0.28)';
  const partStrokeSelected = isDark ? '#00D8FF' : '#1D4ED8';
  const sequenceLabelColor = isDark ? '#F3F4F6' : '#0F172A';

  return (
    <div className="relative flex flex-col h-[500px] sm:h-[540px] xl:h-[580px] bg-[#EEF1F5] dark:bg-[#14171C] border border-slate-200 dark:border-[#303640] rounded-lg overflow-hidden select-none">
      {/* Viewport Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-white dark:bg-[#21262E] border-b border-slate-200 dark:border-[#303640] z-10 shrink-0">
        <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-[#A0A8B4]">
          <span className="font-medium text-slate-900 dark:text-[#F0F3F7] whitespace-nowrap">
            {slab.materialName}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-[#383F4B]">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {formatLength(slab.widthMm, slab.displayUnit)} × {formatLength(slab.heightMm, slab.displayUnit)}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-[#383F4B] hidden sm:inline">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap hidden sm:inline">
            Kerf {slab.kerfMm} mm · Trim {slab.marginMm} mm
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowMarbleGrain((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              showMarbleGrain
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-500 dark:text-[#14171C] dark:border-sky-500'
                : 'bg-white dark:bg-[#181C22] text-slate-600 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
            }`}
            title="Toggle marble stone texture"
          >
            <Eye className="w-3.5 h-3.5" />
            Stone
          </button>
          <button
            type="button"
            onClick={() => setShowKerfHalo((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              showKerfHalo
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-500 dark:text-[#14171C] dark:border-sky-500'
                : 'bg-white dark:bg-[#181C22] text-slate-600 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
            }`}
            title="Toggle saw kerf clearance band"
          >
            <Grid className="w-3.5 h-3.5" />
            Kerf
          </button>
          <button
            type="button"
            onClick={() => setShowNumbers((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              showNumbers
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-500 dark:text-[#14171C] dark:border-sky-500'
                : 'bg-white dark:bg-[#181C22] text-slate-600 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
            }`}
            title="Toggle cut sequence numbers"
          >
            <Hash className="w-3.5 h-3.5" />
            Order
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-[#343B46] mx-0.5" />

          <button
            type="button"
            onClick={() => setWheelZoomEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              wheelZoomEnabled
                ? 'bg-[#0F4C81] text-white border-[#0F4C81] dark:bg-amber-500 dark:text-[#14171C] dark:border-amber-500'
                : 'bg-white dark:bg-[#181C22] text-slate-600 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
            }`}
            title={
              wheelZoomEnabled
                ? 'Mouse wheel zooms slab (page scroll locked on canvas)'
                : 'Scroll-safe mode: mouse wheel scrolls page; hold Ctrl/Cmd + wheel to zoom'
            }
          >
            <MousePointerClick className="w-3.5 h-3.5" />
            {wheelZoomEnabled ? 'Wheel: Zoom' : 'Wheel: Scroll'}
          </button>

          <button
            type="button"
            onClick={() => zoomAroundScreenPoint(1 / 1.25)}
            className="p-1.5 text-slate-600 dark:text-[#C5CCD6] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#2C323C] rounded-md transition-colors"
            title="Zoom out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="font-mono text-xs text-slate-600 dark:text-[#C5CCD6] w-12 text-center tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomAroundScreenPoint(1.25)}
            className="p-1.5 text-slate-600 dark:text-[#C5CCD6] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#2C323C] rounded-md transition-colors"
            title="Zoom in"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-[#F0F3F7] bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] rounded-md transition-colors whitespace-nowrap"
            title="Fit slab to viewport"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Fit
          </button>
        </div>
      </div>

      {/* Interactive SVG Drafting Canvas */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={`relative flex-1 overflow-hidden ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}`}
      >
        <svg width={size.width} height={size.height} className="block">
          <defs>
            {/* Pure neutral Carrara white marble (no brown/cream tint) */}
            <pattern id="marble-vein-light" width="400" height="400" patternUnits="userSpaceOnUse">
              <rect width="400" height="400" fill="#FFFFFF" />
              <path
                d="M -20 80 Q 90 120, 180 60 T 420 110"
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="2.5"
                opacity="0.75"
              />
              <path
                d="M 40 -10 Q 130 140, 260 190 T 380 420"
                fill="none"
                stroke="#CBD5E1"
                strokeWidth="1.5"
                opacity="0.55"
              />
              <path
                d="M -10 290 Q 140 240, 270 310 T 430 260"
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="1.8"
                opacity="0.65"
              />
            </pattern>

            {/* AutoCAD dark mode neutral charcoal marble (no brown, no purple/navy cast) */}
            <pattern id="marble-vein-dark" width="400" height="400" patternUnits="userSpaceOnUse">
              <rect width="400" height="400" fill="#1C2027" />
              <path
                d="M -20 80 Q 90 120, 180 60 T 420 110"
                fill="none"
                stroke="#282E38"
                strokeWidth="2.4"
                opacity="0.9"
              />
              <path
                d="M 40 -10 Q 130 140, 260 190 T 380 420"
                fill="none"
                stroke="#303743"
                strokeWidth="1.4"
                opacity="0.75"
              />
              <path
                d="M -10 290 Q 140 240, 270 310 T 430 260"
                fill="none"
                stroke="#262C35"
                strokeWidth="1.8"
                opacity="0.85"
              />
            </pattern>

            {/* Usable remnant diagonal hatch */}
            <pattern id="remnant-hatch" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="12" height="12" fill={isDark ? 'rgba(34, 197, 94, 0.08)' : 'rgba(22, 163, 74, 0.06)'} />
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="12"
                stroke={isDark ? 'rgba(74, 222, 128, 0.25)' : 'rgba(22, 163, 74, 0.22)'}
                strokeWidth="2"
              />
            </pattern>

            {/* Drafting grid */}
            <pattern id="draft-bg-light" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#DDE3EC" strokeWidth="0.7" opacity="0.65" />
            </pattern>
            <pattern id="draft-bg-dark" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#222730" strokeWidth="0.75" opacity="0.8" />
            </pattern>
          </defs>

          {/* Engineering grid background */}
          <rect
            width={size.width}
            height={size.height}
            fill={isDark ? 'url(#draft-bg-dark)' : 'url(#draft-bg-light)'}
          />

          {/* Slab Shadow & Base */}
          <g transform={`translate(${originX}, ${originY})`}>
            {/* Top & Left Rulers */}
            <g className="pointer-events-none">
              <line x1={0} y1={-16} x2={slabPixelW} y2={-16} stroke={rulerLineColor} strokeWidth="1" />
              {rulerTicks.xTicks.map((t) => {
                const px = t.mm * effectiveScale;
                return (
                  <g key={`xt-${t.mm}`} transform={`translate(${px}, -16)`}>
                    <line y1={-4} y2={4} stroke={rulerTickColor} strokeWidth="1" />
                    <text
                      y={-8}
                      textAnchor="middle"
                      fontSize="10"
                      fontFamily="JetBrains Mono, monospace"
                      fill={rulerTextColor}
                    >
                      {t.label}
                    </text>
                  </g>
                );
              })}

              <line x1={-16} y1={0} x2={-16} y2={slabPixelH} stroke={rulerLineColor} strokeWidth="1" />
              {rulerTicks.yTicks.map((t) => {
                const py = t.mm * effectiveScale;
                return (
                  <g key={`yt-${t.mm}`} transform={`translate(-16, ${py})`}>
                    <line x1={-4} x2={4} stroke={rulerTickColor} strokeWidth="1" />
                    <text
                      x={-8}
                      y={3}
                      textAnchor="end"
                      fontSize="10"
                      fontFamily="JetBrains Mono, monospace"
                      fill={rulerTextColor}
                    >
                      {t.label}
                    </text>
                  </g>
                );
              })}

              <text
                x={slabPixelW / 2}
                y={slabPixelH + 22}
                textAnchor="middle"
                fontSize="11"
                fontWeight="600"
                fontFamily="JetBrains Mono, monospace"
                fill={isDark ? '#E5E7EB' : '#0F172A'}
              >
                {formatLength(slab.widthMm, slab.displayUnit)} ({slab.displayUnit})
              </text>
            </g>

            {/* Slab Surface */}
            <rect
              x={0}
              y={0}
              width={slabPixelW}
              height={slabPixelH}
              fill={
                showMarbleGrain
                  ? isDark
                    ? 'url(#marble-vein-dark)'
                    : 'url(#marble-vein-light)'
                  : isDark
                    ? '#181C22'
                    : '#FFFFFF'
              }
              stroke={slabStrokeColor}
              strokeWidth="1.5"
              onClick={() => {
                if (!panStart.current.moved) onSelectPart(null);
              }}
            />

            {/* Scaled millimeter coordinate group */}
            <g transform={`scale(${effectiveScale})`}>
              {slab.marginMm > 0 && (
                <rect
                  x={slab.marginMm}
                  y={slab.marginMm}
                  width={Math.max(0, slab.widthMm - 2 * slab.marginMm)}
                  height={Math.max(0, slab.heightMm - 2 * slab.marginMm)}
                  fill="none"
                  stroke={isDark ? '#525A66' : '#94A3B8'}
                  strokeWidth={1 / effectiveScale}
                  strokeDasharray={`${5 / effectiveScale} ${4 / effectiveScale}`}
                  className="pointer-events-none"
                />
              )}

              {strategy.secondaryRemnants.map((rem, i) => (
                <rect
                  key={`sec-rem-${i}`}
                  x={rem.x}
                  y={rem.y}
                  width={rem.width}
                  height={rem.height}
                  fill="url(#remnant-hatch)"
                  opacity={0.72}
                  stroke={isDark ? '#22C55E' : '#16A34A'}
                  strokeOpacity={0.75}
                  strokeWidth={1.15 / effectiveScale}
                  strokeDasharray={`${6 / effectiveScale} ${4 / effectiveScale}`}
                  className="pointer-events-none"
                />
              ))}

              {strategy.largestRemnant && (
                <g className="pointer-events-none">
                  <rect
                    x={strategy.largestRemnant.x}
                    y={strategy.largestRemnant.y}
                    width={strategy.largestRemnant.width}
                    height={strategy.largestRemnant.height}
                    fill="url(#remnant-hatch)"
                    stroke={isDark ? '#4ADE80' : '#16A34A'}
                    strokeWidth={1.75 / effectiveScale}
                    strokeDasharray={`${8 / effectiveScale} ${5 / effectiveScale}`}
                  />
                </g>
              )}

              <g
                onMouseMove={(e) => {
                  if (isPanning) return;
                  const idx = getPartIndexFromEvent(e.target);
                  const next = idx !== null ? strategy.placed[idx] : null;
                  if (next?.instanceId !== hoveredPart?.instanceId) {
                    setHoveredPart(next);
                  }
                }}
                onMouseLeave={() => {
                  if (hoveredPart) setHoveredPart(null);
                }}
                onClick={(e) => {
                  const idx = getPartIndexFromEvent(e.target);
                  if (idx !== null) {
                    e.stopPropagation();
                    onSelectPart(strategy.placed[idx]);
                  }
                }}
              >
                <StaticPartsLayer
                  placed={strategy.placed}
                  precomputedPaths={precomputedPaths}
                  kerfMm={slab.kerfMm}
                  showKerfHalo={showKerfHalo}
                  isDark={isDark}
                  partFillDefault={partFillDefault}
                />

                {highlightedParts.map(({ part, idx }) => {
                  if (part.circleRadiusMm !== undefined) {
                    return (
                      <circle
                        key={`hl-${part.instanceId}`}
                        cx={part.center.x}
                        cy={part.center.y}
                        r={part.circleRadiusMm}
                        fill={partFillSelected}
                        stroke={partStrokeSelected}
                        strokeWidth={2.2}
                        vectorEffect="non-scaling-stroke"
                        className="pointer-events-none"
                      />
                    );
                  }
                  const cachedGeom = precomputedPaths[idx];
                  if (part.subContours && part.subContours.length > 0) {
                    return (
                      <g key={`hl-${part.instanceId}`} className="pointer-events-none">
                        <rect
                          x={part.bbox.minX}
                          y={part.bbox.minY}
                          width={part.bbox.width}
                          height={part.bbox.height}
                          fill="none"
                          stroke={partStrokeSelected}
                          strokeWidth={1.3}
                          vectorEffect="non-scaling-stroke"
                          strokeDasharray="6 4"
                        />
                        {part.subContours.map((sc, sIdx) => {
                          if (sc.circleRadiusMm !== undefined && sc.circleCenter) {
                            return (
                              <circle
                                key={sIdx}
                                cx={sc.circleCenter.x}
                                cy={sc.circleCenter.y}
                                r={sc.circleRadiusMm}
                                fill={partFillSelected}
                                stroke={partStrokeSelected}
                                strokeWidth={2.2}
                                vectorEffect="non-scaling-stroke"
                              />
                            );
                          }
                          const sPath = cachedGeom?.subPaths?.[sIdx]?.pathD ?? cachedGeom?.subPaths?.[sIdx]?.outerD ?? '';
                          return (
                            <path
                              key={sIdx}
                              d={sPath}
                              fillRule="evenodd"
                              fill={partFillSelected}
                              stroke={partStrokeSelected}
                              strokeWidth={2.2}
                              vectorEffect="non-scaling-stroke"
                              strokeLinejoin="round"
                            />
                          );
                        })}
                      </g>
                    );
                  }
                  const pathD = cachedGeom?.pathD ?? cachedGeom?.outerD ?? '';
                  return (
                    <path
                      key={`hl-${part.instanceId}`}
                      d={pathD}
                      fillRule="evenodd"
                      fill={partFillSelected}
                      stroke={partStrokeSelected}
                      strokeWidth={2.2}
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                      className="pointer-events-none"
                    />
                  );
                })}
              </g>
            </g>

            {/* Screen-space labels */}
              {strategy.largestRemnant &&
                strategy.largestRemnant.width * effectiveScale > 95 &&
                strategy.largestRemnant.height * effectiveScale > 48 && (
                  <g
                    transform={`translate(${
                      (strategy.largestRemnant.x + strategy.largestRemnant.width / 2) * effectiveScale
                    }, ${(strategy.largestRemnant.y + strategy.largestRemnant.height / 2) * effectiveScale})`}
                    className="pointer-events-none"
                  >
                    <rect
                      x={-88}
                      y={-22}
                      width={176}
                      height={44}
                      rx={6}
                      fill={isDark ? 'rgba(24, 28, 34, 0.94)' : 'rgba(255,255,255,0.94)'}
                      stroke={isDark ? '#22C55E' : '#86EFAC'}
                      strokeWidth="1"
                    />
                    <text
                      y={-4}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="600"
                      fill={isDark ? '#4ADE80' : '#15803D'}
                      fontFamily="DM Sans, sans-serif"
                    >
                      Usable Remnant
                    </text>
                    <text
                      y={12}
                      textAnchor="middle"
                      fontSize="10.5"
                      fill={isDark ? '#86EFAC' : '#166534'}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {formatLength(strategy.largestRemnant.width, slab.displayUnit)} ×{' '}
                      {formatLength(strategy.largestRemnant.height, slab.displayUnit)}
                    </text>
                  </g>
                )}

              {strategy.secondaryRemnants.map((rem, idx) => {
                const rw = rem.width * effectiveScale;
                const rh = rem.height * effectiveScale;
                if (rw < 76 || rh < 30) return null;
                return (
                  <g
                    key={`sec-rem-lbl-${idx}`}
                    transform={`translate(${(rem.x + rem.width / 2) * effectiveScale}, ${
                      (rem.y + rem.height / 2) * effectiveScale
                    })`}
                    className="pointer-events-none"
                  >
                    <rect
                      x={-54}
                      y={-11}
                      width={108}
                      height={22}
                      rx={4}
                      fill={isDark ? 'rgba(24, 28, 34, 0.9)' : 'rgba(255,255,255,0.9)'}
                      stroke={isDark ? '#22C55E' : '#86EFAC'}
                      strokeWidth="0.9"
                    />
                    <text
                      y={3.5}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontWeight="500"
                      fill={isDark ? '#86EFAC' : '#166534'}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {formatLength(rem.width, slab.displayUnit)} × {formatLength(rem.height, slab.displayUnit)}
                    </text>
                  </g>
                );
              })}

            {showNumbers &&
              strategy.placed.map((part) => {
                const pw = part.bbox.width * effectiveScale;
                const ph = part.bbox.height * effectiveScale;
                if (pw < 18 || ph < 18) return null;
                return (
                  <text
                    key={`lbl-${part.instanceId}`}
                    x={part.center.x * effectiveScale}
                    y={part.center.y * effectiveScale + 3.5}
                    textAnchor="middle"
                    fontSize={pw < 28 ? '9' : '10.5'}
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                    fill={sequenceLabelColor}
                    className="pointer-events-none"
                  >
                    {part.sequence}
                  </text>
                );
              })}
          </g>
        </svg>

        {/* Bottom-left Legend & Hover Inspector */}
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-3 pointer-events-none">
          <div className="flex flex-wrap items-center gap-4 px-3 py-1.5 bg-white/95 dark:bg-[#21262E]/95 backdrop-blur-sm border border-slate-200 dark:border-[#343B46] rounded-md text-xs text-slate-600 dark:text-[#C5CCD6] shadow-xs pointer-events-auto">
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span className="w-3 h-3 rounded-xs bg-blue-900/20 dark:bg-sky-400/25 border border-blue-900 dark:border-sky-400 inline-block" />
              Cut ({strategy.placed.length})
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span className="w-3 h-3 rounded-xs bg-emerald-500/15 border border-emerald-600 dark:border-emerald-400 border-dashed inline-block" />
              Remnant ({(strategy.largestRemnant ? 1 : 0) + strategy.secondaryRemnants.length} ·{' '}
              {formatArea(strategy.totalRemnantAreaMm2, slab.displayUnit)})
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span className="w-3 h-3 rounded-xs bg-amber-500/25 border border-amber-500/60 inline-block" />
              Unusable ({formatArea(strategy.totalUnusableAreaMm2, slab.displayUnit)})
            </span>
            <span className="hidden md:inline text-[11px] text-slate-400 dark:text-[#7D8593]">
              {wheelZoomEnabled ? 'Wheel zooms · Drag pans' : 'Ctrl+Scroll to zoom · Drag pans'}
            </span>
          </div>

          {activeInspect && (
            <div className="flex items-center gap-3 px-3 py-1.5 bg-[#181C22] text-white border border-[#343B46] rounded-md text-xs shadow-sm pointer-events-auto">
              <span className="font-medium">
                #{activeInspect.sequence} {activeInspect.name}
              </span>
              <span className="text-[#6E7785]">·</span>
              <span className="font-mono tabular-nums text-[#D1D5DB]">
                X: {formatLength(activeInspect.x, slab.displayUnit)} · Y:{' '}
                {formatLength(activeInspect.y, slab.displayUnit)}
              </span>
              <span className="text-[#6E7785]">·</span>
              <span className="font-mono tabular-nums text-[#D1D5DB]">
                Rot: {activeInspect.angleDeg}°
              </span>
              <span className="text-[#6E7785]">·</span>
              <span className="font-mono tabular-nums text-[#D1D5DB]">
                {formatArea(activeInspect.areaMm2, slab.displayUnit)}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
