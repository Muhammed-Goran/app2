import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  X,
  MousePointer,
  PenTool,
  Square,
  Circle as CircleIcon,
  Upload,
  Download,
  Maximize2,
  ZoomIn,
  ZoomOut,
  RotateCw,
  FlipHorizontal,
  FlipVertical,
  Trash2,
  Lock,
  Unlock,
  Check,
  Link2,
} from 'lucide-react';
import { Point, ShapeItem, Unit } from '../types/nesting';
import {
  buildCompoundGeometry,
  cleanPolygon,
  computeBBox,
  createCirclePolygon,
  normalizeToOrigin,
  polygonArea,
  SHAPE_PALETTE,
  translatePoints,
} from '../utils/geometry';
import { fromMm, toMm } from '../utils/units';
import { parseCadFile } from '../utils/cadParser';

export interface CadStudioEntity {
  id: string;
  name: string;
  vertices: Point[]; // Absolute coordinates on CAD workspace (mm)
  holes?: Point[][];
  circleRadiusMm?: number;
  selectedForOnePiece: boolean;
}

interface MiniCadModalProps {
  isOpen: boolean;
  defaultUnit: Unit;
  initialEntities?: CadStudioEntity[];
  editingShapeName?: string;
  onClose: () => void;
  onSendShapesToCutList: (items: ShapeItem[]) => void;
}

type DrawTool = 'select' | 'polyline' | 'rect' | 'circle';

export const MiniCadModal: React.FC<MiniCadModalProps> = ({
  isOpen,
  defaultUnit,
  initialEntities,
  editingShapeName,
  onClose,
  onSendShapesToCutList,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);

  const [unit, setUnit] = useState<Unit>(defaultUnit === 'm' ? 'cm' : defaultUnit);
  const [tool, setTool] = useState<DrawTool>('select');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapStepMm, setSnapStepMm] = useState(10);

  const [entities, setEntities] = useState<CadStudioEntity[]>(() =>
    initialEntities && initialEntities.length > 0
      ? initialEntities
      : [
          {
            id: 'cad-ent-1',
            name: 'Base Contour',
            vertices: [
              { x: 0, y: 0 },
              { x: 400, y: 0 },
              { x: 400, y: 250 },
              { x: 0, y: 250 },
            ],
            selectedForOnePiece: true,
          },
        ]
  );

  const [activeEntityId, setActiveEntityId] = useState<string | null>(
    entities[0]?.id ?? null
  );

  // Drafting in-progress states
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [rectStart, setRectStart] = useState<Point | null>(null);
  const [circleCenter, setCircleCenter] = useState<Point | null>(null);
  const [cursorMm, setCursorMm] = useState<Point>({ x: 0, y: 0 });
  const [commandInput, setCommandInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Pan & Zoom in CAD space (world mm -> screen px)
  const [viewCenter, setViewCenter] = useState<Point>({ x: 200, y: 125 });
  const [pxPerMm, setPxPerMm] = useState<number>(1.2);
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ clientX: 0, clientY: 0, cx: 0, cy: 0 });

  // Scaling controls
  const [uniformScale, setUniformScale] = useState(true);
  const [scaleFactorX, setScaleFactorX] = useState('1.0');
  const [scaleFactorY, setScaleFactorY] = useState('1.0');
  const [targetWidthInput, setTargetWidthInput] = useState('');
  const [targetHeightInput, setTargetHeightInput] = useState('');
  const [scaleScope, setScaleScope] = useState<'all' | 'selected'>('all');

  // Output / Cut List options
  const [cutInOnePiece, setCutInOnePiece] = useState(true);
  const [outputName, setOutputName] = useState(editingShapeName || 'CAD Drawing');
  const [outputQty, setOutputQty] = useState(1);
  const [outputFillMax, setOutputFillMax] = useState(false);
  const [outputAllowRot, setOutputAllowRot] = useState(true);

  const allBBox = useMemo(() => {
    const pts = entities.flatMap((e) => e.vertices);
    return computeBBox(pts);
  }, [entities]);

  const activeEntity = useMemo(
    () => entities.find((e) => e.id === activeEntityId) ?? null,
    [entities, activeEntityId]
  );

  const targetBBox = useMemo(() => {
    if (scaleScope === 'selected' && activeEntity) {
      return computeBBox(activeEntity.vertices);
    }
    return allBBox;
  }, [scaleScope, activeEntity, allBBox]);

  const fitDrawing = useCallback(
    (ents: CadStudioEntity[] = entities) => {
      const pts = ents.flatMap((e) => e.vertices);
      if (pts.length === 0) {
        setViewCenter({ x: 200, y: 150 });
        setPxPerMm(1);
        return;
      }
      const b = computeBBox(pts);
      setViewCenter({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
      const maxDim = Math.max(b.width, b.height, 40);
      setPxPerMm(Math.max(0.05, Math.min(8, 360 / maxDim)));
    },
    [entities]
  );

  const cadViewRef = useRef({ viewCenter, pxPerMm });
  cadViewRef.current = { viewCenter, pxPerMm };

  React.useEffect(() => {
    const el = canvasBoxRef.current;
    if (!el || !isOpen) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const svg = svgRef.current;
      const { viewCenter: vc, pxPerMm: scale } = cadViewRef.current;
      const clampedDelta = Math.max(-120, Math.min(120, e.deltaY));
      const factor = Math.exp(-clampedDelta * (e.ctrlKey ? 0.008 : 0.0025));
      const nextScale = Math.max(0.02, Math.min(25, scale * factor));

      if (svg) {
        const rect = svg.getBoundingClientRect();
        const svgW = 680;
        const svgH = 480;
        const vbW = svgW / scale;
        const vbH = svgH / scale;
        const vbLeft = vc.x - vbW / 2;
        const vbTop = vc.y - vbH / 2;
        const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
        const worldX = vbLeft + nx * vbW;
        const worldY = vbTop + ny * vbH;

        const nextVbW = svgW / nextScale;
        const nextVbH = svgH / nextScale;
        const nextLeft = worldX - nx * nextVbW;
        const nextTop = worldY - ny * nextVbH;
        setPxPerMm(nextScale);
        setViewCenter({ x: nextLeft + nextVbW / 2, y: nextTop + nextVbH / 2 });
      } else {
        setPxPerMm(nextScale);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isOpen]);

  if (!isOpen) return null;

  const snapVal = (v: number) =>
    snapEnabled ? Math.round(v / snapStepMm) * snapStepMm : Number(v.toFixed(2));

  const screenToWorld = (clientX: number, clientY: number): Point => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = clientX - rect.left - rect.width / 2;
    const sy = clientY - rect.top - rect.height / 2;
    return {
      x: snapVal(viewCenter.x + sx / pxPerMm),
      y: snapVal(viewCenter.y + sy / pxPerMm),
    };
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isPanning) {
      const dx = e.clientX - panStart.current.clientX;
      const dy = e.clientY - panStart.current.clientY;
      setViewCenter({
        x: panStart.current.cx - dx / pxPerMm,
        y: panStart.current.cy - dy / pxPerMm,
      });
      return;
    }
    setCursorMm(screenToWorld(e.clientX, e.clientY));
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      setIsPanning(true);
      panStart.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        cx: viewCenter.x,
        cy: viewCenter.y,
      };
      return;
    }

    if (e.button !== 0) return;
    const pt = screenToWorld(e.clientX, e.clientY);

    if (tool === 'select') {
      // Allow dragging background if clicking empty space
      if ((e.target as Element)?.tagName === 'svg' || (e.target as Element)?.id === 'cad-bg-rect') {
        setIsPanning(true);
        panStart.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          cx: viewCenter.x,
          cy: viewCenter.y,
        };
      }
      return;
    }

    if (tool === 'polyline') {
      // Click near first point to close loop
      if (
        draftPoints.length >= 3 &&
        Math.hypot(pt.x - draftPoints[0].x, pt.y - draftPoints[0].y) <= Math.max(8, 12 / pxPerMm)
      ) {
        finishPolyline();
        return;
      }
      setDraftPoints((prev) => [...prev, pt]);
    } else if (tool === 'rect') {
      if (!rectStart) {
        setRectStart(pt);
      } else {
        const minX = Math.min(rectStart.x, pt.x);
        const maxX = Math.max(rectStart.x, pt.x);
        const minY = Math.min(rectStart.y, pt.y);
        const maxY = Math.max(rectStart.y, pt.y);
        if (maxX - minX > 1 && maxY - minY > 1) {
          const id = `cad-rect-${Date.now()}`;
          setEntities((prev) => [
            ...prev,
            {
              id,
              name: `Rect ${Math.round(maxX - minX)}×${Math.round(maxY - minY)}mm`,
              vertices: [
                { x: minX, y: minY },
                { x: maxX, y: minY },
                { x: maxX, y: maxY },
                { x: minX, y: maxY },
              ],
              selectedForOnePiece: true,
            },
          ]);
          setActiveEntityId(id);
        }
        setRectStart(null);
      }
    } else if (tool === 'circle') {
      if (!circleCenter) {
        setCircleCenter(pt);
      } else {
        const r = Math.hypot(pt.x - circleCenter.x, pt.y - circleCenter.y);
        if (r > 1) {
          const verts = translatePoints(
            createCirclePolygon(r * 2, 48),
            circleCenter.x - r,
            circleCenter.y - r
          );
          const id = `cad-circ-${Date.now()}`;
          setEntities((prev) => [
            ...prev,
            {
              id,
              name: `Circle Ø${Math.round(r * 2)}mm`,
              vertices: verts,
              circleRadiusMm: r,
              selectedForOnePiece: true,
            },
          ]);
          setActiveEntityId(id);
        }
        setCircleCenter(null);
      }
    }
  };

  const finishPolyline = () => {
    if (draftPoints.length < 3) {
      setDraftPoints([]);
      return;
    }
    const cleaned = cleanPolygon(draftPoints);
    if (cleaned.length >= 3 && polygonArea(cleaned) > 1) {
      const id = `cad-poly-${Date.now()}`;
      setEntities((prev) => [
        ...prev,
        {
          id,
          name: `Polyline #${prev.length + 1}`,
          vertices: cleaned,
          selectedForOnePiece: true,
        },
      ]);
      setActiveEntityId(id);
    }
    setDraftPoints([]);
  };

  // --- Scaling & Transforms ---
  const applyScale = (sx: number, sy: number) => {
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return;
    const anchor = { x: targetBBox.minX, y: targetBBox.minY };
    const scalePt = (p: Point) => ({
      x: anchor.x + (p.x - anchor.x) * sx,
      y: anchor.y + (p.y - anchor.y) * sy,
    });

    setEntities((prev) => {
      const next = prev.map((ent) => {
        if (scaleScope === 'selected' && ent.id !== activeEntityId) return ent;
        const isUniform = Math.abs(sx - sy) < 1e-5;
        return {
          ...ent,
          vertices: ent.vertices.map(scalePt),
          holes: ent.holes?.map((h) => h.map(scalePt)),
          circleRadiusMm:
            ent.circleRadiusMm !== undefined && isUniform
              ? ent.circleRadiusMm * sx
              : undefined,
        };
      });
      fitDrawing(next);
      return next;
    });
    setStatusMessage(`Scaled ${scaleScope === 'all' ? 'drawing' : 'selected contour'} by ${sx.toFixed(3)}×`);
  };

  const handleScaleToExact = (axis: 'width' | 'height') => {
    if (axis === 'width') {
      const targetMm = toMm(parseFloat(targetWidthInput) || 0, unit);
      if (targetMm > 0 && targetBBox.width > 0) {
        const f = targetMm / targetBBox.width;
        applyScale(f, f);
        setTargetWidthInput('');
      }
    } else {
      const targetMm = toMm(parseFloat(targetHeightInput) || 0, unit);
      if (targetMm > 0 && targetBBox.height > 0) {
        const f = targetMm / targetBBox.height;
        applyScale(f, f);
        setTargetHeightInput('');
      }
    }
  };

  const applyRotationToTarget = (deg: number) => {
    const cx = targetBBox.minX + targetBBox.width / 2;
    const cy = targetBBox.minY + targetBBox.height / 2;
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const rotPt = (p: Point) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
    };
    setEntities((prev) =>
      prev.map((ent) => {
        if (scaleScope === 'selected' && ent.id !== activeEntityId) return ent;
        return {
          ...ent,
          vertices: ent.vertices.map(rotPt),
          holes: ent.holes?.map((h) => h.map(rotPt)),
        };
      })
    );
  };

  const applyFlip = (axis: 'x' | 'y') => {
    const cx = targetBBox.minX + targetBBox.width / 2;
    const cy = targetBBox.minY + targetBBox.height / 2;
    const flipPt = (p: Point) =>
      axis === 'x' ? { x: 2 * cx - p.x, y: p.y } : { x: p.x, y: 2 * cy - p.y };
    setEntities((prev) =>
      prev.map((ent) => {
        if (scaleScope === 'selected' && ent.id !== activeEntityId) return ent;
        return {
          ...ent,
          vertices: ent.vertices.map(flipPt),
          holes: ent.holes?.map((h) => h.map(flipPt)),
        };
      })
    );
  };

  const handleImportFileIntoStudio = async (file: File) => {
    setStatusMessage(`Converting & loading ${file.name}...`);
    const parsed = await parseCadFile(file);
    if (parsed.error || parsed.shapes.length === 0) {
      setStatusMessage(parsed.error || 'No closed contours found in file.');
      return;
    }
    const imported: CadStudioEntity[] = parsed.shapes.map((sh, i) => ({
      id: `studio-imp-${Date.now()}-${i}`,
      name: sh.name,
      vertices: translatePoints(sh.vertices, sh.rawBBox.minX, sh.rawBBox.minY),
      holes: sh.holes?.map((h) => translatePoints(h, sh.rawBBox.minX, sh.rawBBox.minY)),
      circleRadiusMm: sh.circleRadiusMm,
      selectedForOnePiece: true,
    }));
    setEntities(imported);
    setActiveEntityId(imported[0]?.id ?? null);
    setOutputName(file.name.replace(/\.[^.]+$/, ''));
    fitDrawing(imported);
    setStatusMessage(
      `Loaded ${imported.length} contour(s) from ${file.name}${
        parsed.format === 'dwg' ? ' (auto-converted from DWG)' : ''
      }.`
    );
  };

  const handleCommandSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = commandInput.trim();
    if (!raw) return;

    // Support: "SCALE 2.5" or "x,y" coordinate point entry
    const scaleMatch = raw.match(/^scale\s+([0-9.]+)$/i);
    if (scaleMatch) {
      const f = parseFloat(scaleMatch[1]);
      if (f > 0) applyScale(f, f);
      setCommandInput('');
      return;
    }

    const coordMatch = raw.match(/^([-+]?[0-9.]+)\s*[,\s]\s*([-+]?[0-9.]+)$/);
    if (coordMatch) {
      const x = toMm(parseFloat(coordMatch[1]), unit);
      const y = toMm(parseFloat(coordMatch[2]), unit);
      setTool('polyline');
      setDraftPoints((prev) => [...prev, { x, y }]);
      setCommandInput('');
      return;
    }

    if (raw.toLowerCase() === 'c' || raw.toLowerCase() === 'close') {
      finishPolyline();
      setCommandInput('');
    }
  };

  const handleExportDxfFromStudio = () => {
    if (entities.length === 0) return;
    const minY = allBBox.minY;
    const maxY = allBBox.maxY;
    const lines: string[] = [];
    const push = (c: number, v: string | number) => {
      lines.push(String(c), String(v));
    };
    push(0, 'SECTION');
    push(2, 'HEADER');
    push(9, '$ACADVER');
    push(1, 'AC1009');
    push(9, '$INSUNITS');
    push(70, 4);
    push(0, 'ENDSEC');
    push(0, 'SECTION');
    push(2, 'ENTITIES');

    for (const ent of entities) {
      if (ent.circleRadiusMm !== undefined) {
        const b = computeBBox(ent.vertices);
        const cx = (b.minX + b.maxX) / 2;
        const cy = (b.minY + b.maxY) / 2;
        push(0, 'CIRCLE');
        push(8, '0');
        push(10, cx.toFixed(4));
        push(20, (maxY + minY - cy).toFixed(4));
        push(40, ent.circleRadiusMm.toFixed(4));
      } else {
        const writeLoop = (pts: Point[]) => {
          push(0, 'POLYLINE');
          push(8, '0');
          push(66, 1);
          push(70, 1);
          for (const p of pts) {
            push(0, 'VERTEX');
            push(8, '0');
            push(10, p.x.toFixed(4));
            push(20, (maxY + minY - p.y).toFixed(4));
          }
          push(0, 'SEQEND');
        };
        writeLoop(ent.vertices);
        ent.holes?.forEach(writeLoop);
      }
    }
    push(0, 'ENDSEC');
    push(0, 'EOF');

    const blob = new Blob([lines.join('\n')], { type: 'application/dxf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${outputName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'drawing'}-scaled.dxf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleSendToNesting = () => {
    if (entities.length === 0) return;

    const pickedOnePiece = entities.filter((e) => e.selectedForOnePiece);
    const separateOnes = entities.filter((e) => !e.selectedForOnePiece);
    const resultItems: ShapeItem[] = [];

    if (cutInOnePiece && pickedOnePiece.length > 1) {
      const compound = buildCompoundGeometry(
        pickedOnePiece.map((e) => ({
          name: e.name,
          vertices: e.vertices,
          holes: e.holes,
          circleRadiusMm: e.circleRadiusMm,
          offsetX: 0,
          offsetY: 0,
        }))
      );
      resultItems.push({
        id: `cad-compound-${Date.now()}`,
        name: `${outputName || 'Assembly'} (1-Piece · ${pickedOnePiece.length} parts)`,
        kind: 'compound',
        color: SHAPE_PALETTE[0],
        quantity: Math.max(1, outputQty),
        fillMax: outputFillMax,
        allowRotation: outputAllowRot,
        vertices: compound.vertices,
        subContours: compound.subContours,
        areaMm2: compound.areaMm2,
        bbox: compound.bbox,
      });
    } else {
      // Send each entity individually (or single selected entity)
      const list = cutInOnePiece && pickedOnePiece.length === 1 ? [...pickedOnePiece, ...separateOnes] : entities;
      list.forEach((ent, idx) => {
        const norm = normalizeToOrigin(ent.vertices);
        const entBox = computeBBox(ent.vertices);
        const normHoles = ent.holes?.map((h) => translatePoints(h, -entBox.minX, -entBox.minY));
        const holeArea = (normHoles ?? []).reduce((a, h) => a + polygonArea(h), 0);
        resultItems.push({
          id: `cad-out-${Date.now()}-${idx}`,
          name: entities.length === 1 ? outputName || ent.name : ent.name,
          kind: ent.circleRadiusMm ? 'circle' : 'cad',
          color: SHAPE_PALETTE[idx % SHAPE_PALETTE.length],
          quantity: Math.max(1, outputQty),
          fillMax: outputFillMax,
          allowRotation: outputAllowRot,
          vertices: norm.vertices,
          holes: normHoles,
          circleRadiusMm: ent.circleRadiusMm,
          areaMm2: Math.max(1, polygonArea(norm.vertices) - holeArea),
          bbox: norm.bbox,
        });
      });
    }

    if (cutInOnePiece && pickedOnePiece.length > 1 && separateOnes.length > 0) {
      separateOnes.forEach((ent, idx) => {
        const norm = normalizeToOrigin(ent.vertices);
        const entBox = computeBBox(ent.vertices);
        const normHoles = ent.holes?.map((h) => translatePoints(h, -entBox.minX, -entBox.minY));
        const holeArea = (normHoles ?? []).reduce((a, h) => a + polygonArea(h), 0);
        resultItems.push({
          id: `cad-sep-${Date.now()}-${idx}`,
          name: ent.name,
          kind: ent.circleRadiusMm ? 'circle' : 'cad',
          color: SHAPE_PALETTE[(idx + 1) % SHAPE_PALETTE.length],
          quantity: Math.max(1, outputQty),
          fillMax: outputFillMax,
          allowRotation: outputAllowRot,
          vertices: norm.vertices,
          holes: normHoles,
          circleRadiusMm: ent.circleRadiusMm,
          areaMm2: Math.max(1, polygonArea(norm.vertices) - holeArea),
          bbox: norm.bbox,
        });
      });
    }

    onSendShapesToCutList(resultItems);
    onClose();
  };

  // Grid computation for dark CAD viewport
  const svgW = 680;
  const svgH = 480;
  const worldLeft = viewCenter.x - svgW / 2 / pxPerMm;
  const worldTop = viewCenter.y - svgH / 2 / pxPerMm;
  const worldW = svgW / pxPerMm;
  const worldH = svgH / pxPerMm;

  const gridStep = useMemo(() => {
    const raw = 60 / pxPerMm;
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, raw))));
    const norm = raw / pow;
    return (norm <= 2 ? 1 : norm <= 5 ? 2 : 5) * pow;
  }, [pxPerMm]);

  const gridLinesX: number[] = [];
  for (let gx = Math.floor(worldLeft / gridStep) * gridStep; gx <= worldLeft + worldW; gx += gridStep) {
    gridLinesX.push(gx);
  }
  const gridLinesY: number[] = [];
  for (let gy = Math.floor(worldTop / gridStep) * gridStep; gy <= worldTop + worldH; gy += gridStep) {
    gridLinesY.push(gy);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-3">
      <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg shadow-2xl w-full max-w-6xl h-[90vh] flex flex-col overflow-hidden text-slate-900 dark:text-[#F0F3F7]">
        {/* Top CAD Studio Bar */}
        <div className="h-12 px-4 bg-[#181C22] text-[#F0F3F7] border-b border-[#303640] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold tracking-tight font-display">
              Mini CAD Studio
            </span>
            <span className="text-xs text-[#9CA3AF]">
              Draw, Scale Drawings, Convert DWG &amp; Group One-Piece Cuts
            </span>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".dwg,.dxf,.svg"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportFileIntoStudio(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#21262E] hover:bg-[#2C323C] text-[#F0F3F7] rounded border border-[#343B46] transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              Open DWG / DXF / SVG
            </button>
            <button
              type="button"
              onClick={handleExportDxfFromStudio}
              disabled={entities.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#21262E] hover:bg-[#2C323C] disabled:opacity-40 text-[#F0F3F7] rounded border border-[#343B46] transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              Save Scaled DXF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-[#9CA3AF] hover:text-white rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Studio Body */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0">
          {/* Left Drafting Toolbar + AutoCAD Charcoal Canvas */}
          <div className="flex-1 flex flex-col bg-[#14171C] min-w-0 min-h-0">
            {/* Drafting Tool Ribbon */}
            <div className="px-3 py-2 bg-[#1D2229] border-b border-[#303640] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1">
                {[
                  { id: 'select' as const, label: 'Select / Pan', icon: MousePointer },
                  { id: 'polyline' as const, label: 'Polyline', icon: PenTool },
                  { id: 'rect' as const, label: 'Rectangle', icon: Square },
                  { id: 'circle' as const, label: 'Circle', icon: CircleIcon },
                ].map((t) => {
                  const Icon = t.icon;
                  const active = tool === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setTool(t.id);
                        setDraftPoints([]);
                        setRectStart(null);
                        setCircleCenter(null);
                      }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium transition-colors ${
                        active
                          ? 'bg-sky-400 text-[#0F1419]'
                          : 'text-[#D1D5DB] hover:bg-[#2C323C] hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}

                {draftPoints.length >= 3 && (
                  <button
                    type="button"
                    onClick={finishPolyline}
                    className="ml-2 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-xs font-medium"
                  >
                    Close Loop ({draftPoints.length} pts)
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-[#D1D5DB]">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={snapEnabled}
                    onChange={(e) => setSnapEnabled(e.target.checked)}
                    className="rounded border-[#4B5563] bg-[#161A20]"
                  />
                  <span>Snap ({snapStepMm}mm)</span>
                </label>
                <select
                  value={snapStepMm}
                  onChange={(e) => setSnapStepMm(Number(e.target.value))}
                  className="bg-[#161A20] border border-[#343B46] rounded px-1.5 py-0.5 text-[11px] font-mono text-[#F0F3F7]"
                >
                  <option value={1}>1 mm</option>
                  <option value={5}>5 mm</option>
                  <option value={10}>10 mm</option>
                  <option value={25}>25 mm</option>
                  <option value={50}>50 mm</option>
                </select>
                <div className="h-4 w-px bg-[#303640]" />
                <button
                  type="button"
                  onClick={() => setPxPerMm((p) => Math.max(0.03, p / 1.25))}
                  className="p-1 hover:bg-[#2C323C] rounded"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPxPerMm((p) => Math.min(20, p * 1.25))}
                  className="p-1 hover:bg-[#2C323C] rounded"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => fitDrawing()}
                  className="inline-flex items-center gap-1 px-2 py-1 bg-[#21262E] hover:bg-[#2C323C] border border-[#343B46] rounded text-[11px]"
                >
                  <Maximize2 className="w-3 h-3" />
                  Fit
                </button>
              </div>
            </div>

            {/* Dark AutoCAD Drafting Canvas */}
            <div ref={canvasBoxRef} className="relative flex-1 overflow-hidden">
              <svg
                ref={svgRef}
                viewBox={`${worldLeft} ${worldTop} ${worldW} ${worldH}`}
                onMouseMove={handleMouseMove}
                onMouseDown={handleMouseDown}
                onMouseUp={() => setIsPanning(false)}
                onMouseLeave={() => setIsPanning(false)}
                className={`w-full h-full block ${
                  tool === 'select' ? (isPanning ? 'cursor-grabbing' : 'cursor-default') : 'cursor-crosshair'
                }`}
              >
                <rect id="cad-bg-rect" x={worldLeft} y={worldTop} width={worldW} height={worldH} fill="#14171C" />

                {/* Cartesian Grid */}
                {gridLinesX.map((gx) => (
                  <line
                    key={`gx-${gx}`}
                    x1={gx}
                    y1={worldTop}
                    x2={gx}
                    y2={worldTop + worldH}
                    stroke={Math.abs(gx) < 1e-4 ? '#EF4444' : '#222730'}
                    strokeWidth={(Math.abs(gx) < 1e-4 ? 1.2 : 0.7) / pxPerMm}
                    opacity={Math.abs(gx) < 1e-4 ? 0.65 : 0.75}
                  />
                ))}
                {gridLinesY.map((gy) => (
                  <line
                    key={`gy-${gy}`}
                    x1={worldLeft}
                    y1={gy}
                    x2={worldLeft + worldW}
                    y2={gy}
                    stroke={Math.abs(gy) < 1e-4 ? '#22C55E' : '#222730'}
                    strokeWidth={(Math.abs(gy) < 1e-4 ? 1.2 : 0.7) / pxPerMm}
                    opacity={Math.abs(gy) < 1e-4 ? 0.65 : 0.75}
                  />
                ))}

                {/* Entities */}
                {entities.map((ent) => {
                  const isActive = ent.id === activeEntityId;
                  const outer = `M ${ent.vertices.map((p) => `${p.x},${p.y}`).join(' L ')} Z`;
                  const holes = (ent.holes ?? [])
                    .map((h) => `M ${h.map((p) => `${p.x},${p.y}`).join(' L ')} Z`)
                    .join(' ');
                  return (
                    <g
                      key={ent.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveEntityId(ent.id);
                      }}
                      className="cursor-pointer"
                    >
                      <path
                        d={`${outer} ${holes}`}
                        fillRule="evenodd"
                        fill={
                          ent.selectedForOnePiece
                            ? 'rgba(56, 189, 248, 0.16)'
                            : 'rgba(148, 163, 184, 0.10)'
                        }
                        stroke={isActive ? '#38BDF8' : ent.selectedForOnePiece ? '#0EA5E9' : '#94A3B8'}
                        strokeWidth={(isActive ? 2.2 : 1.3) / pxPerMm}
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })}

                {/* Overall Bounding Box Dimension Callout */}
                {entities.length > 0 && (
                  <g className="pointer-events-none">
                    <rect
                      x={allBBox.minX}
                      y={allBBox.minY}
                      width={allBBox.width}
                      height={allBBox.height}
                      fill="none"
                      stroke="#F59E0B"
                      strokeWidth={0.9 / pxPerMm}
                      strokeDasharray={`${5 / pxPerMm} ${4 / pxPerMm}`}
                    />
                  </g>
                )}

                {/* Draft Polyline Preview */}
                {draftPoints.length > 0 && (
                  <g className="pointer-events-none">
                    <polyline
                      points={[...draftPoints, cursorMm].map((p) => `${p.x},${p.y}`).join(' ')}
                      fill="none"
                      stroke="#38BDF8"
                      strokeWidth={1.5 / pxPerMm}
                      strokeDasharray={`${4 / pxPerMm} ${3 / pxPerMm}`}
                    />
                    {draftPoints.map((p, idx) => (
                      <circle
                        key={idx}
                        cx={p.x}
                        cy={p.y}
                        r={3.5 / pxPerMm}
                        fill={idx === 0 ? '#22C55E' : '#38BDF8'}
                      />
                    ))}
                  </g>
                )}

                {/* Draft Rectangle Preview */}
                {rectStart && (
                  <rect
                    x={Math.min(rectStart.x, cursorMm.x)}
                    y={Math.min(rectStart.y, cursorMm.y)}
                    width={Math.abs(cursorMm.x - rectStart.x)}
                    height={Math.abs(cursorMm.y - rectStart.y)}
                    fill="rgba(56, 189, 248, 0.12)"
                    stroke="#38BDF8"
                    strokeWidth={1.5 / pxPerMm}
                  />
                )}

                {/* Draft Circle Preview */}
                {circleCenter && (
                  <circle
                    cx={circleCenter.x}
                    cy={circleCenter.y}
                    r={Math.hypot(cursorMm.x - circleCenter.x, cursorMm.y - circleCenter.y)}
                    fill="rgba(56, 189, 248, 0.12)"
                    stroke="#38BDF8"
                    strokeWidth={1.5 / pxPerMm}
                  />
                )}
              </svg>

              {/* Status Overlay */}
              {statusMessage && (
                <div className="absolute top-3 left-3 px-3 py-1.5 bg-[#1D2229]/95 border border-[#343B46] rounded text-xs text-[#F0F3F7]">
                  {statusMessage}
                </div>
              )}

              {/* Live CAD Size Readout */}
              <div className="absolute bottom-2.5 left-3 px-2.5 py-1 bg-[#181C22]/90 border border-[#303640] rounded text-[11px] font-mono text-[#D1D5DB] tabular-nums">
                Total Drawing: {fromMm(allBBox.width, unit).toFixed(2)} ×{' '}
                {fromMm(allBBox.height, unit).toFixed(2)} {unit} · Cursor:{' '}
                {fromMm(cursorMm.x, unit).toFixed(1)}, {fromMm(cursorMm.y, unit).toFixed(1)} {unit}
              </div>
            </div>

            {/* Classic AutoCAD Bottom Command Line */}
            <form
              onSubmit={handleCommandSubmit}
              className="px-3 py-2 bg-[#14171C] border-t border-[#303640] flex items-center gap-2 text-xs"
            >
              <span className="font-mono text-sky-400 shrink-0">Command:</span>
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder={`Type coordinates (${unit}) e.g. "10,25", "SCALE 2.5", or "CLOSE"`}
                className="flex-1 bg-transparent text-[#F0F3F7] font-mono placeholder:text-[#6B7280] focus:outline-none"
              />
            </form>
          </div>

          {/* Right Panel: Scaling, Transforms, One-Piece Selection */}
          <div className="w-full lg:w-[360px] bg-white dark:bg-[#21262E] border-l border-slate-200 dark:border-[#303640] flex flex-col overflow-y-auto">
            {/* Unit & Scope */}
            <div className="p-4 border-b border-slate-200 dark:border-[#303640] space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7]">
                  Drawing Scale &amp; Dimensions
                </h3>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as Unit)}
                  className="px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-slate-50 dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                >
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">m</option>
                  <option value="in">in</option>
                </select>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#161A20] rounded-md text-[11px] border border-transparent dark:border-[#303640]">
                <button
                  type="button"
                  onClick={() => setScaleScope('all')}
                  className={`flex-1 py-1 rounded font-medium ${
                    scaleScope === 'all'
                      ? 'bg-white dark:bg-[#2C323C] text-slate-900 dark:text-[#F0F3F7] shadow-xs'
                      : 'text-slate-600 dark:text-[#9CA3AF]'
                  }`}
                >
                  Entire Drawing
                </button>
                <button
                  type="button"
                  onClick={() => setScaleScope('selected')}
                  disabled={!activeEntity}
                  className={`flex-1 py-1 rounded font-medium disabled:opacity-40 ${
                    scaleScope === 'selected'
                      ? 'bg-white dark:bg-[#2C323C] text-slate-900 dark:text-[#F0F3F7] shadow-xs'
                      : 'text-slate-600 dark:text-[#9CA3AF]'
                  }`}
                >
                  Selected Contour
                </button>
              </div>

              <div className="text-xs font-mono text-slate-600 dark:text-[#D1D5DB] bg-slate-50 dark:bg-[#161A20] border border-slate-200 dark:border-[#303640] rounded px-2.5 py-1.5 tabular-nums">
                Current: {fromMm(targetBBox.width, unit).toFixed(2)} ×{' '}
                {fromMm(targetBBox.height, unit).toFixed(2)} {unit}
              </div>

              {/* Quick Scale Multipliers */}
              <div className="grid grid-cols-4 gap-1.5">
                {[0.1, 0.5, 2, 10].map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => applyScale(f, f)}
                    className="py-1.5 text-xs font-mono bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded transition-colors"
                  >
                    {f}×
                  </button>
                ))}
              </div>

              {/* Custom Factor X / Y */}
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label className="block text-[11px] text-slate-600 dark:text-[#9CA3AF] mb-0.5">Scale X</label>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    value={scaleFactorX}
                    onChange={(e) => {
                      setScaleFactorX(e.target.value);
                      if (uniformScale) setScaleFactorY(e.target.value);
                    }}
                    className="w-full px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setUniformScale((v) => !v)}
                  title={uniformScale ? 'Uniform scale locked' : 'Non-uniform scale'}
                  className="p-1.5 border border-slate-200 dark:border-[#343B46] rounded text-slate-600 dark:text-[#D1D5DB] hover:bg-slate-50 dark:hover:bg-[#2C323C]"
                >
                  {uniformScale ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>
                <div className="flex-1">
                  <label className="block text-[11px] text-slate-600 dark:text-[#9CA3AF] mb-0.5">Scale Y</label>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    disabled={uniformScale}
                    value={uniformScale ? scaleFactorX : scaleFactorY}
                    onChange={(e) => setScaleFactorY(e.target.value)}
                    className="w-full px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#1D2229]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    applyScale(
                      parseFloat(scaleFactorX) || 1,
                      uniformScale ? parseFloat(scaleFactorX) || 1 : parseFloat(scaleFactorY) || 1
                    )
                  }
                  className="px-2.5 py-1.5 text-xs font-medium bg-[#0F4C81] dark:bg-sky-400 hover:bg-[#0D3F6B] dark:hover:bg-sky-300 text-white dark:text-[#0F1419] rounded"
                >
                  Apply
                </button>
              </div>

              {/* Scale to Exact Target Dimension */}
              <div className="pt-1 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="any"
                    placeholder={`Target Width (${unit})`}
                    value={targetWidthInput}
                    onChange={(e) => setTargetWidthInput(e.target.value)}
                    className="flex-1 px-2.5 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                  <button
                    type="button"
                    onClick={() => handleScaleToExact('width')}
                    className="px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded whitespace-nowrap"
                  >
                    Fit Width
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="any"
                    placeholder={`Target Height (${unit})`}
                    value={targetHeightInput}
                    onChange={(e) => setTargetHeightInput(e.target.value)}
                    className="flex-1 px-2.5 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                  <button
                    type="button"
                    onClick={() => handleScaleToExact('height')}
                    className="px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded whitespace-nowrap"
                  >
                    Fit Height
                  </button>
                </div>
              </div>

              {/* Rotate & Mirror */}
              <div className="flex items-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => applyRotationToTarget(90)}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  90°
                </button>
                <button
                  type="button"
                  onClick={() => applyRotationToTarget(45)}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded"
                >
                  45°
                </button>
                <button
                  type="button"
                  onClick={() => applyFlip('x')}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded"
                  title="Mirror Horizontal"
                >
                  <FlipHorizontal className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => applyFlip('y')}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded"
                  title="Mirror Vertical"
                >
                  <FlipVertical className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Pick Pieces to Cut in One Piece */}
            <div className="p-4 border-b border-slate-200 dark:border-[#303640] space-y-2.5 flex-1">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7]">
                  Contours ({entities.length})
                </h3>
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#0F4C81] dark:text-sky-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cutInOnePiece}
                    onChange={(e) => setCutInOnePiece(e.target.checked)}
                    className="rounded border-slate-300 dark:border-[#4B5563]"
                  />
                  <Link2 className="w-3 h-3" />
                  Cut checked as 1 piece
                </label>
              </div>

              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-[#2A303B] border border-slate-200 dark:border-[#303640] rounded-md">
                {entities.map((ent) => {
                  const b = computeBBox(ent.vertices);
                  return (
                    <div
                      key={ent.id}
                      onClick={() => setActiveEntityId(ent.id)}
                      className={`px-2.5 py-2 flex items-center gap-2 text-xs cursor-pointer ${
                        ent.id === activeEntityId
                          ? 'bg-blue-50/70 dark:bg-sky-950/40'
                          : 'hover:bg-slate-50 dark:hover:bg-[#2C323C]/50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={ent.selectedForOnePiece}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setEntities((prev) =>
                            prev.map((item) =>
                              item.id === ent.id
                                ? { ...item, selectedForOnePiece: e.target.checked }
                                : item
                            )
                          )
                        }
                        title="Include in one-piece cut"
                        className="rounded border-slate-300 dark:border-[#4B5563] text-blue-700"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-slate-900 dark:text-[#F0F3F7] truncate">
                          {ent.name}
                        </div>
                        <div className="text-[10.5px] font-mono text-slate-500 dark:text-[#9CA3AF] tabular-nums">
                          {fromMm(b.width, unit).toFixed(1)} × {fromMm(b.height, unit).toFixed(1)} {unit}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEntities((prev) => prev.filter((item) => item.id !== ent.id));
                        }}
                        className="p-1 text-slate-400 dark:text-[#6B7280] hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Output to Cut List */}
            <div className="p-4 bg-slate-50 dark:bg-[#181C22] space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9CA3AF] mb-1">
                  Output Shape Name
                </label>
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                />
              </div>

              <div className="flex items-center gap-3">
                <div className="w-24">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-[#9CA3AF] mb-1">
                    Cut Quantity
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    disabled={outputFillMax}
                    value={outputQty}
                    onChange={(e) => setOutputQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className="w-full px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#1D2229]"
                  />
                </div>
                <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-[#D1D5DB] mt-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={outputFillMax}
                    onChange={(e) => setOutputFillMax(e.target.checked)}
                    className="rounded border-slate-300 dark:border-[#4B5563]"
                  />
                  Max Fit
                </label>
                <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-[#D1D5DB] mt-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={outputAllowRot}
                    onChange={(e) => setOutputAllowRot(e.target.checked)}
                    className="rounded border-slate-300 dark:border-[#4B5563]"
                  />
                  Rotate
                </label>
              </div>

              <button
                type="button"
                onClick={handleSendToNesting}
                disabled={entities.length === 0}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-4 text-xs font-medium bg-[#0F4C81] hover:bg-[#0D3F6B] dark:bg-sky-400 dark:hover:bg-sky-300 disabled:opacity-40 text-white dark:text-[#0F1419] rounded-md transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                Send to Slab Nesting
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
