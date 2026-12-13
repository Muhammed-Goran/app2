import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileSpreadsheet,
  FileCode,
  Layers,
  ChevronDown,
  ChevronUp,
  Sun,
  Moon,
} from 'lucide-react';
import {
  NestingResult,
  PackingOptions,
  PlacedPart,
  Point,
  ShapeItem,
  SlabConfig,
} from './types/nesting';
import {
  buildCompoundGeometry,
  buildShapeGeometry,
  computeBBox,
  normalizeToOrigin,
  polygonArea,
  SHAPE_PALETTE,
  translatePoints,
} from './utils/geometry';
import { runDeterministicNesting } from './utils/packingEngine';
import { formatArea, formatLength } from './utils/units';
import { CadParseResult, ParsedCadShape, parseCadFile } from './utils/cadParser';
import { exportCutSheetCsv, exportLayoutToDxf, exportLayoutToSvg } from './utils/cadExporter';
import { SidebarControls } from './components/SidebarControls';
import { SlabCanvas } from './components/SlabCanvas';
import { ShapeBuilderModal } from './components/ShapeBuilderModal';
import { CadImportModal } from './components/CadImportModal';
import { CadStudioEntity, MiniCadModal } from './components/MiniCadModal';
import { OpticutLogo } from './components/OpticutLogo';

function createInitialShapes(): ShapeItem[] {
  const geom = buildShapeGeometry('circle', { diameterMm: 70 });
  return [
    {
      id: 'initial-circle-7cm',
      name: 'Circle Ø7cm',
      kind: 'circle',
      color: SHAPE_PALETTE[0],
      quantity: 50,
      fillMax: false,
      allowRotation: true,
      vertices: geom.vertices,
      circleRadiusMm: geom.circleRadiusMm,
      params: { diameterMm: 70 },
      areaMm2: geom.areaMm2,
      bbox: geom.bbox,
    },
  ];
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });

  const isDark = theme === 'dark';

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('opticut-theme', theme);
    } catch {
      // ignore storage access issues
    }
  }, [isDark, theme]);

  const [slab, setSlab] = useState<SlabConfig>({
    widthMm: 5000,
    heightMm: 2500,
    displayUnit: 'm',
    kerfMm: 3,
    marginMm: 10,
    materialName: 'Jumbo Marble Slab',
  });

  const [shapes, setShapes] = useState<ShapeItem[]>(createInitialShapes);

  const [packingOptions, setPackingOptions] = useState<PackingOptions>({
    goal: 'max-remnant',
    rotationMode: '90',
    preferDirection: 'auto',
  });

  const [selectedStrategyId, setSelectedStrategyId] = useState<string | null>(null);
  const [selectedPart, setSelectedPart] = useState<PlacedPart | null>(null);
  const [showSchedule, setShowSchedule] = useState(false);

  const [isCustomModalOpen, setIsCustomModalOpen] = useState(false);
  const [isConvertingCad, setIsConvertingCad] = useState(false);
  const [cadImportState, setCadImportState] = useState<{
    fileName: string;
    result: CadParseResult;
  } | null>(null);

  const [miniCadState, setMiniCadState] = useState<{
    isOpen: boolean;
    entities?: CadStudioEntity[];
    editingShapeId?: string;
    editingShapeName?: string;
    key: number;
  }>({ isOpen: false, key: 0 });

  const [nestingResult, setNestingResult] = useState<NestingResult>(() =>
    runDeterministicNesting(shapes, slab, packingOptions)
  );
  const [isNesting, setIsNesting] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const workerBusyRef = useRef(false);
  const latestJobIdRef = useRef(0);
  const isFirstMountRef = useRef(true);

  const createNestingWorker = () => {
    if (typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker(new URL('./workers/nestingWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (e: MessageEvent<{ id: number; result: NestingResult }>) => {
        if (e.data && e.data.id === latestJobIdRef.current) {
          workerBusyRef.current = false;
          setIsNesting(false);
          setNestingResult(e.data.result);
        }
      };
      worker.onerror = () => {
        workerBusyRef.current = false;
        setIsNesting(false);
        workerRef.current = null;
      };
      return worker;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    workerRef.current = createNestingWorker();
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      workerBusyRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false;
      return;
    }
    const jobId = ++latestJobIdRef.current;
    setIsNesting(true);

    const timer = window.setTimeout(() => {
      if (workerBusyRef.current && workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = createNestingWorker();
        workerBusyRef.current = false;
      }
      if (!workerRef.current) {
        workerRef.current = createNestingWorker();
      }
      const worker = workerRef.current;
      if (worker) {
        workerBusyRef.current = true;
        worker.postMessage({ id: jobId, shapes, slab, options: packingOptions });
      } else {
        setNestingResult(runDeterministicNesting(shapes, slab, packingOptions));
        setIsNesting(false);
      }
    }, 80);

    return () => window.clearTimeout(timer);
  }, [shapes, slab, packingOptions]);

  const activeStrategy = useMemo(() => {
    const found = nestingResult.strategies.find((s) => s.id === selectedStrategyId);
    return found ?? nestingResult.strategies[0];
  }, [nestingResult, selectedStrategyId]);

  const handleAddShape = (item: ShapeItem) => {
    setShapes((prev) => [...prev, item]);
    setSelectedStrategyId(null);
    setSelectedPart(null);
  };

  const handleUpdateShape = (id: string, patch: Partial<ShapeItem>) => {
    setShapes((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    setSelectedStrategyId(null);
  };

  const handleRemoveShape = (id: string) => {
    setShapes((prev) => prev.filter((s) => s.id !== id));
    setSelectedStrategyId(null);
    setSelectedPart(null);
  };

  const handleGroupAsOnePiece = (ids: string[]) => {
    const picked = shapes.filter((s) => ids.includes(s.id));
    if (picked.length < 2) return;

    let cursorX = 0;
    const entries = picked.flatMap((sh) => {
      if (sh.subContours && sh.subContours.length > 0) {
        const sub = sh.subContours.map((sc) => ({
          name: sc.name ?? sh.name,
          vertices: sc.vertices,
          holes: sc.holes,
          circleRadiusMm: sc.circleRadiusMm,
          offsetX: cursorX,
          offsetY: 0,
        }));
        cursorX += sh.bbox.width + slab.kerfMm;
        return sub;
      }
      const e = {
        name: sh.name,
        vertices: sh.vertices,
        holes: sh.holes,
        circleRadiusMm: sh.circleRadiusMm,
        offsetX: cursorX,
        offsetY: 0,
      };
      cursorX += sh.bbox.width + slab.kerfMm;
      return [e];
    });

    const compound = buildCompoundGeometry(entries);
    const minQty = Math.min(...picked.map((p) => p.quantity));
    const mergedItem: ShapeItem = {
      id: `compound-${Date.now()}`,
      name: `${picked[0].name} + ${picked.length - 1} (1-Piece)`,
      kind: 'compound',
      color: picked[0].color,
      quantity: Math.max(1, minQty),
      fillMax: picked.some((p) => p.fillMax),
      allowRotation: picked.every((p) => p.allowRotation),
      vertices: compound.vertices,
      subContours: compound.subContours,
      areaMm2: compound.areaMm2,
      bbox: compound.bbox,
    };

    setShapes((prev) => [...prev.filter((s) => !ids.includes(s.id)), mergedItem]);
    setSelectedStrategyId(null);
    setSelectedPart(null);
  };

  const handleUngroupCompound = (id: string) => {
    const target = shapes.find((s) => s.id === id);
    if (!target || !target.subContours || target.subContours.length <= 1) return;

    const splitItems: ShapeItem[] = target.subContours.map((sc, idx) => {
      const norm = normalizeToOrigin(sc.vertices);
      const scBox = computeBBox(sc.vertices);
      const holes = sc.holes?.map((h) => translatePoints(h, -scBox.minX, -scBox.minY));
      const holeArea = (holes ?? []).reduce((a, h) => a + polygonArea(h), 0);
      return {
        id: `ungrouped-${Date.now()}-${idx}`,
        name: sc.name || `${target.name} #${idx + 1}`,
        kind: sc.circleRadiusMm ? 'circle' : 'cad',
        color: SHAPE_PALETTE[(shapes.length + idx) % SHAPE_PALETTE.length],
        quantity: target.quantity,
        fillMax: target.fillMax,
        allowRotation: target.allowRotation,
        vertices: norm.vertices,
        holes,
        circleRadiusMm: sc.circleRadiusMm,
        areaMm2: Math.max(1, polygonArea(norm.vertices) - holeArea),
        bbox: norm.bbox,
      };
    });

    setShapes((prev) => [...prev.filter((s) => s.id !== id), ...splitItems]);
    setSelectedStrategyId(null);
  };

  const handleAddCustomPolygon = (
    name: string,
    verticesMm: Point[],
    quantity: number,
    fillMax: boolean
  ) => {
    const bbox = computeBBox(verticesMm);
    const areaMm2 = polygonArea(verticesMm);
    handleAddShape({
      id: `custom-${Date.now()}`,
      name,
      kind: 'custom',
      color: SHAPE_PALETTE[shapes.length % SHAPE_PALETTE.length],
      quantity,
      fillMax,
      allowRotation: true,
      vertices: verticesMm,
      areaMm2,
      bbox,
    });
  };

  const handleUploadCadFile = async (file: File) => {
    setIsConvertingCad(true);
    try {
      const result = await parseCadFile(file);
      setCadImportState({ fileName: file.name, result });
    } finally {
      setIsConvertingCad(false);
    }
  };

  const handleOpenCadStudio = (shapeToEdit?: ShapeItem) => {
    if (!shapeToEdit) {
      setMiniCadState((prev) => ({
        isOpen: true,
        entities: undefined,
        editingShapeId: undefined,
        editingShapeName: undefined,
        key: prev.key + 1,
      }));
      return;
    }

    const entities: CadStudioEntity[] =
      shapeToEdit.subContours && shapeToEdit.subContours.length > 0
        ? shapeToEdit.subContours.map((sc, idx) => ({
            id: `edit-sub-${idx}`,
            name: sc.name || `${shapeToEdit.name} #${idx + 1}`,
            vertices: sc.vertices,
            holes: sc.holes,
            circleRadiusMm: sc.circleRadiusMm,
            selectedForOnePiece: true,
          }))
        : [
            {
              id: `edit-main-${shapeToEdit.id}`,
              name: shapeToEdit.name,
              vertices: shapeToEdit.vertices,
              holes: shapeToEdit.holes,
              circleRadiusMm: shapeToEdit.circleRadiusMm,
              selectedForOnePiece: true,
            },
          ];

    setMiniCadState((prev) => ({
      isOpen: true,
      entities,
      editingShapeId: shapeToEdit.id,
      editingShapeName: shapeToEdit.name,
      key: prev.key + 1,
    }));
  };

  const handleOpenCadImportInStudio = (parsedShapes: ParsedCadShape[], scaleFactor: number) => {
    const entities: CadStudioEntity[] = parsedShapes.map((sh, idx) => {
      const ox = sh.rawBBox.minX * scaleFactor;
      const oy = sh.rawBBox.minY * scaleFactor;
      return {
        id: `imp-studio-${idx}`,
        name: sh.name,
        vertices: sh.vertices.map((p) => ({ x: p.x * scaleFactor + ox, y: p.y * scaleFactor + oy })),
        holes: sh.holes?.map((h) =>
          h.map((p) => ({ x: p.x * scaleFactor + ox, y: p.y * scaleFactor + oy }))
        ),
        circleRadiusMm:
          sh.circleRadiusMm !== undefined ? sh.circleRadiusMm * scaleFactor : undefined,
        selectedForOnePiece: true,
      };
    });

    const fileLabel = cadImportState?.fileName.replace(/\.[^.]+$/, '') || 'CAD Drawing';
    setCadImportState(null);
    setMiniCadState((prev) => ({
      isOpen: true,
      entities,
      editingShapeId: undefined,
      editingShapeName: fileLabel,
      key: prev.key + 1,
    }));
  };

  const handleConfirmCadShapes = (
    items: {
      shape: ParsedCadShape;
      quantity: number;
      fillMax: boolean;
      scaleFactor: number;
      allowRotation: boolean;
    }[],
    options: { cutCheckedAsOnePiece: boolean; onePieceQuantity: number; onePieceFillMax: boolean }
  ) => {
    if (options.cutCheckedAsOnePiece && items.length > 1) {
      const compound = buildCompoundGeometry(
        items.map((entry) => ({
          name: entry.shape.name,
          vertices: entry.shape.vertices.map((p) => ({
            x: p.x * entry.scaleFactor,
            y: p.y * entry.scaleFactor,
          })),
          holes: entry.shape.holes?.map((h) =>
            h.map((p) => ({ x: p.x * entry.scaleFactor, y: p.y * entry.scaleFactor }))
          ),
          circleRadiusMm:
            entry.shape.circleRadiusMm !== undefined
              ? entry.shape.circleRadiusMm * entry.scaleFactor
              : undefined,
          offsetX: entry.shape.rawBBox.minX * entry.scaleFactor,
          offsetY: entry.shape.rawBBox.minY * entry.scaleFactor,
        }))
      );

      const baseName = cadImportState?.fileName.replace(/\.[^.]+$/, '') || 'CAD Assembly';
      const compoundItem: ShapeItem = {
        id: `cad-onepiece-${Date.now()}`,
        name: `${baseName} (1-Piece · ${items.length} contours)`,
        kind: 'compound',
        color: SHAPE_PALETTE[shapes.length % SHAPE_PALETTE.length],
        quantity: options.onePieceQuantity,
        fillMax: options.onePieceFillMax,
        allowRotation: items.every((i) => i.allowRotation),
        vertices: compound.vertices,
        subContours: compound.subContours,
        areaMm2: compound.areaMm2,
        bbox: compound.bbox,
        sourceFile: cadImportState?.fileName,
      };
      setShapes((prev) => [...prev, compoundItem]);
      setSelectedStrategyId(null);
      return;
    }

    const newItems: ShapeItem[] = items.map((entry, idx) => {
      const scaledVerts = entry.shape.vertices.map((p) => ({
        x: p.x * entry.scaleFactor,
        y: p.y * entry.scaleFactor,
      }));
      const scaledHoles = entry.shape.holes?.map((h) =>
        h.map((p) => ({ x: p.x * entry.scaleFactor, y: p.y * entry.scaleFactor }))
      );
      const bbox = computeBBox(scaledVerts);
      const areaMm2 = entry.shape.areaMm2 * entry.scaleFactor * entry.scaleFactor;
      const circleRadiusMm =
        entry.shape.circleRadiusMm !== undefined
          ? entry.shape.circleRadiusMm * entry.scaleFactor
          : undefined;

      return {
        id: `cad-${Date.now()}-${idx}`,
        name: entry.shape.name,
        kind: entry.shape.kind,
        color: SHAPE_PALETTE[(shapes.length + idx) % SHAPE_PALETTE.length],
        quantity: entry.quantity,
        fillMax: entry.fillMax,
        allowRotation: entry.allowRotation,
        vertices: scaledVerts,
        holes: scaledHoles,
        circleRadiusMm,
        areaMm2,
        bbox,
        sourceFile: cadImportState?.fileName,
      };
    });

    setShapes((prev) => [...prev, ...newItems]);
    setSelectedStrategyId(null);
  };

  const handleSendFromMiniCad = (newItems: ShapeItem[]) => {
    if (miniCadState.editingShapeId) {
      setShapes((prev) => [
        ...prev.filter((s) => s.id !== miniCadState.editingShapeId),
        ...newItems,
      ]);
    } else {
      setShapes((prev) => [...prev, ...newItems]);
    }
    setSelectedStrategyId(null);
    setSelectedPart(null);
  };

  const loadStarsDemo = () => {
    const starGeom = buildShapeGeometry('star', {
      starPoints: 5,
      outerDiameterMm: 220,
      innerDiameterMm: 95,
    });
    setShapes([
      {
        id: `preset-star-${Date.now()}`,
        name: '5-Point Star Ø22cm',
        kind: 'star',
        color: SHAPE_PALETTE[0],
        quantity: 50,
        fillMax: false,
        allowRotation: true,
        vertices: starGeom.vertices,
        params: { starPoints: 5, outerDiameterMm: 220, innerDiameterMm: 95 },
        areaMm2: starGeom.areaMm2,
        bbox: starGeom.bbox,
      },
    ]);
    setPackingOptions((p) => ({ ...p, rotationMode: '30' }));
    setSelectedStrategyId(null);
  };

  const loadCirclesDemo = () => {
    setSlab({
      widthMm: 5000,
      heightMm: 2500,
      displayUnit: 'm',
      kerfMm: 3,
      marginMm: 10,
      materialName: 'Jumbo Marble Slab',
    });
    setShapes(createInitialShapes());
    setSelectedStrategyId(null);
  };

  const loadMixedDemo = () => {
    const r1 = buildShapeGeometry('rectangle', { widthMm: 1200, heightMm: 650 });
    const r2 = buildShapeGeometry('triangle', {
      widthMm: 450,
      heightMm: 390,
      triangleVariant: 'equilateral',
    });
    setShapes([
      {
        id: `preset-rect-${Date.now()}`,
        name: 'Vanity Top 120×65cm',
        kind: 'rectangle',
        color: SHAPE_PALETTE[0],
        quantity: 6,
        fillMax: false,
        allowRotation: true,
        vertices: r1.vertices,
        params: { widthMm: 1200, heightMm: 650 },
        areaMm2: r1.areaMm2,
        bbox: r1.bbox,
      },
      {
        id: `preset-tri-${Date.now() + 1}`,
        name: 'Triangle Inlay 45cm',
        kind: 'triangle',
        color: SHAPE_PALETTE[1],
        quantity: 14,
        fillMax: false,
        allowRotation: true,
        vertices: r2.vertices,
        params: { widthMm: 450, heightMm: 390, triangleVariant: 'equilateral' },
        areaMm2: r2.areaMm2,
        bbox: r2.bbox,
      },
    ]);
    setSelectedStrategyId(null);
  };

  // KPI computations
  const slabAreaMm2 = nestingResult.slabAreaMm2;
  const yieldPct = slabAreaMm2 > 0 ? (activeStrategy.partsAreaMm2 / slabAreaMm2) * 100 : 0;
  const totalRemnantAreaMm2 = activeStrategy.totalRemnantAreaMm2;
  const remnantPct = slabAreaMm2 > 0 ? (totalRemnantAreaMm2 / slabAreaMm2) * 100 : 0;
  const totalUnusableAreaMm2 = activeStrategy.totalUnusableAreaMm2;
  const unusablePct = slabAreaMm2 > 0 ? (totalUnusableAreaMm2 / slabAreaMm2) * 100 : 0;
  const unplacedCount = activeStrategy.unplacedCount;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F5F7] dark:bg-[#181C22] text-slate-900 dark:text-[#F0F3F7] transition-colors duration-150">
      {/* Top Bar */}
      <header className="h-16 px-4 sm:px-6 bg-white dark:bg-[#181C22] border-b border-slate-200 dark:border-[#303640] flex items-center justify-between gap-6 shrink-0">
        <OpticutLogo isDark={isDark} variant="full" />

        <nav className="hidden lg:flex items-center gap-6 text-xs font-medium text-slate-600 dark:text-[#9CA3AF]">
          <button
            type="button"
            onClick={() => handleOpenCadStudio()}
            className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Mini CAD Studio
          </button>
          <button
            type="button"
            onClick={loadStarsDemo}
            className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            50 Stars
          </button>
          <button
            type="button"
            onClick={loadCirclesDemo}
            className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            50 Circles
          </button>
          <button
            type="button"
            onClick={loadMixedDemo}
            className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Mixed Batch
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D1D5DB] bg-slate-100 dark:bg-[#21262E] border border-slate-200 dark:border-[#343B46] hover:bg-slate-200 dark:hover:bg-[#2C323C] rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {isDark ? (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-slate-700" />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => exportCutSheetCsv(slab, activeStrategy)}
            disabled={activeStrategy.placed.length === 0}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D1D5DB] bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Cut CSV
          </button>
          <button
            type="button"
            onClick={() => exportLayoutToSvg(slab, activeStrategy)}
            disabled={activeStrategy.placed.length === 0}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D1D5DB] bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <FileCode className="w-3.5 h-3.5" />
            Export SVG
          </button>
          <button
            type="button"
            onClick={() => exportLayoutToDxf(slab, activeStrategy)}
            disabled={activeStrategy.placed.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white dark:text-[#0F1419] bg-[#0F4C81] hover:bg-[#0D3F6B] dark:bg-sky-400 dark:hover:bg-sky-300 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export DXF
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        <SidebarControls
          slab={slab}
          onChangeSlab={(next) => {
            setSlab(next);
            setSelectedStrategyId(null);
          }}
          shapes={shapes}
          onAddShape={handleAddShape}
          onUpdateShape={handleUpdateShape}
          onRemoveShape={handleRemoveShape}
          onGroupAsOnePiece={handleGroupAsOnePiece}
          onUngroupCompound={handleUngroupCompound}
          packingOptions={packingOptions}
          onChangePackingOptions={(next) => {
            setPackingOptions(next);
            setSelectedStrategyId(null);
          }}
          onOpenCustomBuilder={() => setIsCustomModalOpen(true)}
          onOpenCadStudio={handleOpenCadStudio}
          onUploadCadFile={handleUploadCadFile}
          isConvertingCad={isConvertingCad}
        />

        {/* Right Main Viewport Area */}
        <main className="flex-1 flex flex-col p-4 lg:p-5 gap-4 min-w-0">
          {/* 4-Column Quantitative Summary Strip + Slab Material Allocation Bar */}
          <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg overflow-hidden">
            <div className="grid grid-cols-2 xl:grid-cols-4 divide-y xl:divide-y-0 xl:divide-x divide-slate-200 dark:divide-[#303640]">
              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500 dark:text-[#9CA3AF]">
                  Parts Placed
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-[#F0F3F7]">
                    {activeStrategy.placed.length}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF]">
                    / {activeStrategy.totalRequested}
                  </span>
                  {unplacedCount > 0 && (
                    <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
                      ({unplacedCount} overflow)
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  Footprint: {formatLength(activeStrategy.usedWidthMm, slab.displayUnit)} ×{' '}
                  {formatLength(activeStrategy.usedHeightMm, slab.displayUnit)}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500 dark:text-[#9CA3AF]">
                  Cut Area &amp; Yield
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-xl font-semibold font-mono tabular-nums text-[#0F4C81] dark:text-sky-400">
                    {formatArea(activeStrategy.partsAreaMm2, slab.displayUnit)}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF]">
                    ({yieldPct.toFixed(1)}%)
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  Slab Total: {formatArea(slabAreaMm2, slab.displayUnit)}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500 dark:text-[#9CA3AF]">
                  Total Remnant (≥10×10cm)
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {totalRemnantAreaMm2 > 0
                      ? formatArea(totalRemnantAreaMm2, slab.displayUnit)
                      : '0'}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF]">
                    ({remnantPct.toFixed(1)}%)
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  {activeStrategy.largestRemnant ? (
                    <>
                      Max: {formatLength(activeStrategy.largestRemnant.width, slab.displayUnit)} ×{' '}
                      {formatLength(activeStrategy.largestRemnant.height, slab.displayUnit)}
                      {activeStrategy.secondaryRemnants.length > 0 &&
                        ` · +${activeStrategy.secondaryRemnants.length} pc${
                          activeStrategy.secondaryRemnants.length > 1 ? 's' : ''
                        }`}
                    </>
                  ) : (
                    'No piece ≥ 10 × 10 cm'
                  )}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500 dark:text-[#9CA3AF]">
                  Total Unusable Area
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-xl font-semibold font-mono tabular-nums text-amber-700 dark:text-amber-400">
                    {formatArea(totalUnusableAreaMm2, slab.displayUnit)}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF]">
                    ({unusablePct.toFixed(1)}%)
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  {isNesting
                    ? 'Calculating layout…'
                    : `Trim, kerf & <10×10cm · ${activeStrategy.computeTimeMs.toFixed(1)} ms`}
                </div>
              </div>
            </div>

            {/* 100% Slab Material Allocation Bar */}
            <div className="px-4 py-2 bg-slate-50/70 dark:bg-[#181C22] border-t border-slate-200 dark:border-[#303640] flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="flex-1 h-2 bg-slate-200 dark:bg-[#2C323C] rounded-sm overflow-hidden flex">
                <div
                  className="bg-[#0F4C81] dark:bg-sky-400 h-full transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, yieldPct))}%` }}
                  title={`Cut Area: ${yieldPct.toFixed(1)}%`}
                />
                <div
                  className="bg-emerald-600 dark:bg-emerald-400 h-full transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, remnantPct))}%` }}
                  title={`Usable Remnants: ${remnantPct.toFixed(1)}%`}
                />
                <div
                  className="bg-amber-500/80 dark:bg-amber-400/80 h-full transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, unusablePct))}%` }}
                  title={`Unusable Waste: ${unusablePct.toFixed(1)}%`}
                />
              </div>
              <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums text-slate-600 dark:text-[#A0A8B4] shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-[#0F4C81] dark:bg-sky-400" />
                  Cut {yieldPct.toFixed(1)}%
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-emerald-600 dark:bg-emerald-400" />
                  Remnant {remnantPct.toFixed(1)}%
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-amber-500/80 dark:bg-amber-400/80" />
                  Unusable {unusablePct.toFixed(1)}%
                </span>
              </div>
            </div>
          </div>

          {/* Deterministic Strategy Comparison Selector */}
          {nestingResult.strategies.length > 1 && (
            <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-[#9CA3AF] px-1.5 shrink-0">
                <Layers className="w-3.5 h-3.5 text-[#0F4C81] dark:text-sky-400" />
                <span className="font-medium text-slate-900 dark:text-[#F0F3F7]">
                  Pattern Candidates:
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 flex-1">
                {nestingResult.strategies.map((st, idx) => {
                  const isActive = st.id === activeStrategy.id;
                  const stRemPct =
                    slabAreaMm2 > 0 ? (st.totalRemnantAreaMm2 / slabAreaMm2) * 100 : 0;
                  const stWastePct =
                    slabAreaMm2 > 0 ? (st.totalUnusableAreaMm2 / slabAreaMm2) * 100 : 0;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setSelectedStrategyId(st.id)}
                      className={`px-3 py-1.5 text-xs font-mono tabular-nums rounded-md border transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-[#0F4C81] dark:bg-sky-400 text-white dark:text-[#0F1419] border-[#0F4C81] dark:border-sky-400 font-medium'
                          : 'bg-slate-50 dark:bg-[#161A20] text-slate-700 dark:text-[#D1D5DB] border-slate-200 dark:border-[#343B46] hover:bg-slate-100 dark:hover:bg-[#2C323C]'
                      }`}
                    >
                      <span className="font-sans">
                        {idx === 0 ? 'Optimal · ' : ''}
                        {st.label}
                      </span>{' '}
                      · {st.placed.length} pcs · {stRemPct.toFixed(1)}% rem · {stWastePct.toFixed(1)}% waste
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Strategy Explanation Line */}
          <div className="text-xs text-slate-600 dark:text-[#9CA3AF] px-0.5 flex flex-wrap items-center justify-between gap-4">
            <span>{activeStrategy.description}</span>
            <button
              type="button"
              onClick={() => setShowSchedule((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0F4C81] dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
            >
              {showSchedule ? 'Hide Cut Coordinates' : 'View Cut Coordinates'}
              {showSchedule ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Interactive CAD Slab Viewport */}
          <SlabCanvas
            slab={slab}
            strategy={activeStrategy}
            selectedPartId={selectedPart?.instanceId ?? null}
            onSelectPart={setSelectedPart}
            isDark={isDark}
          />

          {/* Collapsible CNC Cut Coordinates Table */}
          {showSchedule && (
            <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#303640] flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7]">
                  CNC Cut Schedule ({activeStrategy.placed.length} parts)
                </h3>
                <span className="text-[11px] font-mono text-slate-500 dark:text-[#9CA3AF]">
                  {activeStrategy.placed.length > 500
                    ? `Showing first 500 of ${activeStrategy.placed.length} parts · Export CSV for full sheet`
                    : 'Origin (0, 0) at top-left slab corner'}
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-[#181C22] border-b border-slate-200 dark:border-[#303640] text-slate-600 dark:text-[#9CA3AF] sticky top-0">
                    <tr>
                      <th className="py-2 px-3 font-medium">#</th>
                      <th className="py-2 px-3 font-medium">Part</th>
                      <th className="py-2 px-3 font-medium text-right">Origin X</th>
                      <th className="py-2 px-3 font-medium text-right">Origin Y</th>
                      <th className="py-2 px-3 font-medium text-right">Center X</th>
                      <th className="py-2 px-3 font-medium text-right">Center Y</th>
                      <th className="py-2 px-3 font-medium text-right">Angle</th>
                      <th className="py-2 px-3 font-medium text-right">Size</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2A303B]">
                    {activeStrategy.placed.slice(0, 500).map((part) => (
                      <tr
                        key={part.instanceId}
                        onClick={() => setSelectedPart(part)}
                        className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-[#2A303B]/60 ${
                          selectedPart?.instanceId === part.instanceId
                            ? 'bg-blue-50/70 dark:bg-sky-950/40'
                            : ''
                        }`}
                      >
                        <td className="py-1.5 px-3 font-mono tabular-nums text-slate-500 dark:text-[#9CA3AF]">
                          {part.sequence}
                        </td>
                        <td className="py-1.5 px-3 font-medium text-slate-900 dark:text-[#F0F3F7]">
                          {part.name}
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {formatLength(part.x, slab.displayUnit)}
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {formatLength(part.y, slab.displayUnit)}
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {formatLength(part.center.x, slab.displayUnit)}
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {formatLength(part.center.y, slab.displayUnit)}
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {part.angleDeg}°
                        </td>
                        <td className="py-1.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-[#D1D5DB]">
                          {formatLength(part.bbox.width, slab.displayUnit)} ×{' '}
                          {formatLength(part.bbox.height, slab.displayUnit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Streamlined Brand Footer */}
      <footer className="bg-white dark:bg-[#181C22] border-t border-slate-200 dark:border-[#303640] px-6 py-4 transition-colors duration-150">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <OpticutLogo isDark={isDark} variant="full" />
            <span className="hidden md:inline-block h-5 w-px bg-slate-200 dark:bg-[#303640]" />
            <span className="hidden md:inline text-xs text-slate-500 dark:text-[#9CA3AF]">
              Deterministic 2D Slab Nesting, DWG Auto-Conversion &amp; CNC Export
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-[#9CA3AF]">
            <button
              type="button"
              onClick={() => handleOpenCadStudio()}
              className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors"
            >
              Mini CAD Studio
            </button>
            <button
              type="button"
              onClick={() => exportLayoutToDxf(slab, activeStrategy)}
              disabled={activeStrategy.placed.length === 0}
              className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 disabled:opacity-40 transition-colors"
            >
              Export DXF
            </button>
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              className="hover:text-slate-900 dark:hover:text-[#F0F3F7] hover:underline underline-offset-4 transition-colors"
            >
              {isDark ? 'Light Mode' : 'Dark Mode'}
            </button>
            <span className="text-slate-400 dark:text-[#4B5563]">·</span>
            <span className="text-slate-500 dark:text-[#9CA3AF]">
              © {new Date().getFullYear()} OPTICUT by Vinisiya
            </span>
          </div>
        </div>
      </footer>

      {/* Modals */}
      <ShapeBuilderModal
        isOpen={isCustomModalOpen}
        defaultUnit={slab.displayUnit}
        onClose={() => setIsCustomModalOpen(false)}
        onAddCustomPolygon={handleAddCustomPolygon}
      />

      {miniCadState.isOpen && (
        <MiniCadModal
          key={miniCadState.key}
          isOpen={miniCadState.isOpen}
          defaultUnit={slab.displayUnit}
          initialEntities={miniCadState.entities}
          editingShapeName={miniCadState.editingShapeName}
          onClose={() => setMiniCadState((prev) => ({ ...prev, isOpen: false }))}
          onSendShapesToCutList={handleSendFromMiniCad}
        />
      )}

      {cadImportState && (
        <CadImportModal
          fileName={cadImportState.fileName}
          result={cadImportState.result}
          displayUnit={slab.displayUnit}
          onClose={() => setCadImportState(null)}
          onOpenInCadStudio={handleOpenCadImportInStudio}
          onConfirmShapes={handleConfirmCadShapes}
        />
      )}
    </div>
  );
}
