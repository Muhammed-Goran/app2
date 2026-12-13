import React, { useRef, useState } from 'react';
import {
  Circle,
  Square,
  Triangle,
  Star,
  Hexagon,
  CornerDownRight,
  PenTool,
  Upload,
  Trash2,
  Plus,
  RotateCw,
  Link2,
  Unlink,
  SlidersHorizontal,
  Loader2,
} from 'lucide-react';
import {
  OptimizationGoal,
  PackingOptions,
  RotationMode,
  ShapeItem,
  ShapeKind,
  SlabConfig,
  TriangleVariant,
  Unit,
} from '../types/nesting';
import { buildShapeGeometry, SHAPE_PALETTE } from '../utils/geometry';
import { formatLength, fromMm, toMm } from '../utils/units';

interface SidebarControlsProps {
  slab: SlabConfig;
  onChangeSlab: (next: SlabConfig) => void;
  shapes: ShapeItem[];
  onAddShape: (item: ShapeItem) => void;
  onUpdateShape: (id: string, patch: Partial<ShapeItem>) => void;
  onRemoveShape: (id: string) => void;
  onGroupAsOnePiece: (ids: string[]) => void;
  onUngroupCompound: (id: string) => void;
  packingOptions: PackingOptions;
  onChangePackingOptions: (next: PackingOptions) => void;
  onOpenCustomBuilder: () => void;
  onOpenCadStudio: (shapeToEdit?: ShapeItem) => void;
  onUploadCadFile: (file: File) => void;
  isConvertingCad: boolean;
}

const SLAB_PRESETS: { label: string; name: string; wMm: number; hMm: number; unit: Unit }[] = [
  { label: '5.0 × 2.5 m', name: 'Jumbo Marble Slab', wMm: 5000, hMm: 2500, unit: 'm' },
  { label: '3.2 × 1.6 m', name: 'Super Jumbo Quartz', wMm: 3200, hMm: 1600, unit: 'm' },
  { label: '2.8 × 1.8 m', name: 'Carrara Block', wMm: 2800, hMm: 1800, unit: 'cm' },
];

const inputClass =
  'w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] focus:outline-none focus:ring-2 focus:ring-blue-600/20 dark:focus:ring-sky-500/25 focus:border-blue-600 dark:focus:border-sky-500';

export const SidebarControls: React.FC<SidebarControlsProps> = ({
  slab,
  onChangeSlab,
  shapes,
  onAddShape,
  onUpdateShape,
  onRemoveShape,
  onGroupAsOnePiece,
  onUngroupCompound,
  packingOptions,
  onChangePackingOptions,
  onOpenCustomBuilder,
  onOpenCadStudio,
  onUploadCadFile,
  isConvertingCad,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pickedIds, setPickedIds] = useState<string[]>([]);

  const [activeTemplate, setActiveTemplate] = useState<ShapeKind>('circle');
  const [partUnit, setPartUnit] = useState<Unit>('cm');
  const [qty, setQty] = useState<number>(50);
  const [fillMax, setFillMax] = useState<boolean>(false);
  const [allowRot, setAllowRot] = useState<boolean>(true);

  const [diameter, setDiameter] = useState<number>(7);
  const [rectW, setRectW] = useState<number>(60);
  const [rectH, setRectH] = useState<number>(40);
  const [cornerR, setCornerR] = useState<number>(0);
  const [triVariant, setTriVariant] = useState<TriangleVariant>('equilateral');
  const [starPoints, setStarPoints] = useState<number>(5);
  const [outerDiam, setOuterDiam] = useState<number>(22);
  const [innerDiam, setInnerDiam] = useState<number>(9.5);
  const [polySides, setPolySides] = useState<number>(6);
  const [legW, setLegW] = useState<number>(25);
  const [legH, setLegH] = useState<number>(25);

  const slabWDisplay = Number(fromMm(slab.widthMm, slab.displayUnit).toFixed(3));
  const slabHDisplay = Number(fromMm(slab.heightMm, slab.displayUnit).toFixed(3));

  const handlePartUnitChange = (nextUnit: Unit) => {
    const conv = (val: number) => Number(fromMm(toMm(val, partUnit), nextUnit).toFixed(2));
    setDiameter(conv(diameter));
    setRectW(conv(rectW));
    setRectH(conv(rectH));
    setCornerR(conv(cornerR));
    setOuterDiam(conv(outerDiam));
    setInnerDiam(conv(innerDiam));
    setLegW(conv(legW));
    setLegH(conv(legH));
    setPartUnit(nextUnit);
  };

  const handleAddTemplateShape = (e: React.FormEvent) => {
    e.preventDefault();
    const params = {
      diameterMm: toMm(diameter, partUnit),
      widthMm: toMm(rectW, partUnit),
      heightMm: toMm(rectH, partUnit),
      cornerRadiusMm: toMm(cornerR, partUnit),
      triangleVariant: triVariant,
      starPoints,
      outerDiameterMm: toMm(outerDiam, partUnit),
      innerDiameterMm: toMm(innerDiam, partUnit),
      sides: polySides,
      legWidthMm: toMm(legW, partUnit),
      legHeightMm: toMm(legH, partUnit),
    };

    const geom = buildShapeGeometry(activeTemplate, params);
    const labelMap: Record<string, string> = {
      circle: `Circle Ø${diameter}${partUnit}`,
      rectangle: `Rectangle ${rectW}×${rectH}${partUnit}`,
      triangle: `Triangle ${rectW}×${rectH}${partUnit}`,
      star: `${starPoints}-Point Star Ø${outerDiam}${partUnit}`,
      polygon: `${polySides}-Gon Ø${outerDiam}${partUnit}`,
      lshape: `L-Counter ${rectW}×${rectH}${partUnit}`,
    };

    const color = SHAPE_PALETTE[shapes.length % SHAPE_PALETTE.length];
    onAddShape({
      id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: labelMap[activeTemplate] ?? 'Shape',
      kind: activeTemplate,
      color,
      quantity: Math.max(1, qty),
      fillMax,
      allowRotation: allowRot,
      vertices: geom.vertices,
      circleRadiusMm: geom.circleRadiusMm,
      params,
      areaMm2: geom.areaMm2,
      bbox: geom.bbox,
    });
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadCadFile(file);
  };

  return (
    <aside className="w-full lg:w-[390px] shrink-0 bg-white dark:bg-[#21262E] border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-[#303640] flex flex-col">
      {/* 1. Slab Dimensions */}
      <section className="p-4 border-b border-slate-200 dark:border-[#303640] space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7] tracking-tight">
            Slab Dimensions
          </h2>
          <select
            value={slab.displayUnit}
            onChange={(e) => onChangeSlab({ ...slab, displayUnit: e.target.value as Unit })}
            className="px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-slate-50 dark:bg-[#161A20] text-slate-800 dark:text-[#F0F3F7]"
            aria-label="Slab dimension unit"
          >
            <option value="m">Meters (m)</option>
            <option value="cm">Centimeters (cm)</option>
            <option value="mm">Millimeters (mm)</option>
            <option value="in">Inches (in)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
              Width ({slab.displayUnit})
            </label>
            <input
              type="number"
              step="any"
              min="0.01"
              value={slabWDisplay}
              onChange={(e) => {
                const v = Math.max(0.01, parseFloat(e.target.value) || 0.01);
                onChangeSlab({ ...slab, widthMm: toMm(v, slab.displayUnit) });
              }}
              className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] focus:outline-none focus:ring-2 focus:ring-blue-600/20 dark:focus:ring-sky-500/25 focus:border-blue-600 dark:focus:border-sky-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
              Height ({slab.displayUnit})
            </label>
            <input
              type="number"
              step="any"
              min="0.01"
              value={slabHDisplay}
              onChange={(e) => {
                const v = Math.max(0.01, parseFloat(e.target.value) || 0.01);
                onChangeSlab({ ...slab, heightMm: toMm(v, slab.displayUnit) });
              }}
              className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] focus:outline-none focus:ring-2 focus:ring-blue-600/20 dark:focus:ring-sky-500/25 focus:border-blue-600 dark:focus:border-sky-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
              Blade Kerf (mm)
            </label>
            <input
              type="number"
              step="0.5"
              min="0"
              max="50"
              value={slab.kerfMm}
              onChange={(e) =>
                onChangeSlab({ ...slab, kerfMm: Math.max(0, parseFloat(e.target.value) || 0) })
              }
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
              Edge Trim (mm)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              max="200"
              value={slab.marginMm}
              onChange={(e) =>
                onChangeSlab({ ...slab, marginMm: Math.max(0, parseFloat(e.target.value) || 0) })
              }
              className={inputClass}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {SLAB_PRESETS.map((pr) => (
            <button
              key={pr.label}
              type="button"
              onClick={() =>
                onChangeSlab({
                  ...slab,
                  materialName: pr.name,
                  widthMm: pr.wMm,
                  heightMm: pr.hMm,
                  displayUnit: pr.unit,
                })
              }
              className="px-2 py-1 text-[11px] font-mono bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-700 dark:text-[#D1D5DB] rounded transition-colors whitespace-nowrap"
            >
              {pr.label}
            </button>
          ))}
        </div>
      </section>

      {/* 2. Quick Shape Templates & Custom Polygon */}
      <section className="p-4 border-b border-slate-200 dark:border-[#303640] space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7] tracking-tight">
            Add Cut Shapes
          </h2>
          <select
            value={partUnit}
            onChange={(e) => handlePartUnitChange(e.target.value as Unit)}
            className="px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-slate-50 dark:bg-[#161A20] text-slate-800 dark:text-[#F0F3F7]"
            aria-label="Part dimension unit"
          >
            <option value="cm">cm</option>
            <option value="mm">mm</option>
            <option value="m">m</option>
            <option value="in">in</option>
          </select>
        </div>

        {/* Template Selector Grid */}
        <div className="grid grid-cols-4 gap-1.5">
          {[
            { id: 'circle' as const, label: 'Circle', icon: Circle },
            { id: 'rectangle' as const, label: 'Rect', icon: Square },
            { id: 'triangle' as const, label: 'Triangle', icon: Triangle },
            { id: 'star' as const, label: 'Star', icon: Star },
            { id: 'polygon' as const, label: 'N-Gon', icon: Hexagon },
            { id: 'lshape' as const, label: 'L-Shape', icon: CornerDownRight },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeTemplate === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTemplate(item.id)}
                className={`flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md border text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-[#0F4C81] dark:bg-sky-500 text-white dark:text-[#14171C] border-[#0F4C81] dark:border-sky-500'
                    : 'bg-white dark:bg-[#181C22] text-slate-700 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={onOpenCustomBuilder}
            className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md border border-slate-200 dark:border-[#343B46] bg-slate-50 dark:bg-[#2C323C] hover:bg-slate-100 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] text-[11px] font-medium transition-colors"
          >
            <PenTool className="w-3.5 h-3.5" />
            <span className="truncate">Polygon</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenCadStudio()}
            className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-md border border-slate-900 dark:border-amber-500/50 bg-slate-900 dark:bg-amber-500/15 hover:bg-slate-800 dark:hover:bg-amber-500/25 text-white dark:text-amber-300 text-[11px] font-medium transition-colors"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="truncate">CAD Studio</span>
          </button>
        </div>

        <form onSubmit={handleAddTemplateShape} className="space-y-2.5 pt-1">
          {activeTemplate === 'circle' && (
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                Diameter ({partUnit})
              </label>
              <input
                type="number"
                step="any"
                min="0.1"
                value={diameter}
                onChange={(e) => setDiameter(Math.max(0.1, parseFloat(e.target.value) || 0.1))}
                className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
              />
            </div>
          )}

          {activeTemplate === 'rectangle' && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Width ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.1"
                  value={rectW}
                  onChange={(e) => setRectW(Math.max(0.1, parseFloat(e.target.value) || 0.1))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Height ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.1"
                  value={rectH}
                  onChange={(e) => setRectH(Math.max(0.1, parseFloat(e.target.value) || 0.1))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Radius ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={cornerR}
                  onChange={(e) => setCornerR(Math.max(0, parseFloat(e.target.value) || 0))}
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {activeTemplate === 'triangle' && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">Type</label>
                <select
                  value={triVariant}
                  onChange={(e) => setTriVariant(e.target.value as TriangleVariant)}
                  className="w-full px-1.5 py-1.5 text-xs border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                >
                  <option value="equilateral">Equilateral</option>
                  <option value="right">Right</option>
                  <option value="isosceles">Isosceles</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Base ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.1"
                  value={rectW}
                  onChange={(e) => setRectW(Math.max(0.1, parseFloat(e.target.value) || 0.1))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Height ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.1"
                  disabled={triVariant === 'equilateral'}
                  value={
                    triVariant === 'equilateral'
                      ? Number(((rectW * Math.sqrt(3)) / 2).toFixed(2))
                      : rectH
                  }
                  onChange={(e) => setRectH(Math.max(0.1, parseFloat(e.target.value) || 0.1))}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#2C323C]"
                />
              </div>
            </div>
          )}

          {activeTemplate === 'star' && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">Points</label>
                <input
                  type="number"
                  min={3}
                  max={16}
                  value={starPoints}
                  onChange={(e) => setStarPoints(Math.max(3, parseInt(e.target.value, 10) || 5))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Outer Ø ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.5"
                  value={outerDiam}
                  onChange={(e) => setOuterDiam(Math.max(0.5, parseFloat(e.target.value) || 1))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Inner Ø ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.2"
                  value={innerDiam}
                  onChange={(e) => setInnerDiam(Math.max(0.2, parseFloat(e.target.value) || 0.5))}
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {activeTemplate === 'polygon' && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">Sides</label>
                <input
                  type="number"
                  min={3}
                  max={24}
                  value={polySides}
                  onChange={(e) => setPolySides(Math.max(3, parseInt(e.target.value, 10) || 6))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Diameter ({partUnit})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.5"
                  value={outerDiam}
                  onChange={(e) => setOuterDiam(Math.max(0.5, parseFloat(e.target.value) || 1))}
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {activeTemplate === 'lshape' && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Total W / H ({partUnit})
                </label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step="any"
                    min="1"
                    value={rectW}
                    onChange={(e) => setRectW(Math.max(1, parseFloat(e.target.value) || 1))}
                    className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                  <input
                    type="number"
                    step="any"
                    min="1"
                    value={rectH}
                    onChange={(e) => setRectH(Math.max(1, parseFloat(e.target.value) || 1))}
                    className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                  Leg W / H ({partUnit})
                </label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step="any"
                    min="0.5"
                    value={legW}
                    onChange={(e) => setLegW(Math.max(0.5, parseFloat(e.target.value) || 0.5))}
                    className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                  <input
                    type="number"
                    step="any"
                    min="0.5"
                    value={legH}
                    onChange={(e) => setLegH(Math.max(0.5, parseFloat(e.target.value) || 0.5))}
                    className="w-1/2 px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Quantity + Rotation + Add */}
          <div className="flex items-end gap-2 pt-1">
            <div className="w-24">
              <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
                Quantity
              </label>
              <input
                type="number"
                min={1}
                max={5000}
                disabled={fillMax}
                value={qty}
                onChange={(e) => setQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#2C323C]"
              />
            </div>

            <div className="flex flex-col gap-1 pb-1.5 text-[11px] text-slate-700 dark:text-[#C5CCD6]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fillMax}
                  onChange={(e) => setFillMax(e.target.checked)}
                  className="rounded border-slate-300 dark:border-[#4B5563] text-blue-700"
                />
                Max Fit
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowRot}
                  onChange={(e) => setAllowRot(e.target.checked)}
                  className="rounded border-slate-300 dark:border-[#4B5563] text-blue-700"
                />
                Allow Rotate
              </label>
            </div>

            <button
              type="submit"
              className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#0F4C81] hover:bg-[#0D3F6B] dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-[#14171C] rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Shape
            </button>
          </div>
        </form>

        {/* CAD File Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`mt-2 p-3 border border-dashed rounded-md text-center cursor-pointer transition-colors ${
            isDragging
              ? 'border-blue-600 dark:border-sky-400 bg-blue-50/70 dark:bg-sky-950/30'
              : 'border-slate-300 dark:border-[#383F4B] bg-slate-50/60 dark:bg-[#181C22] hover:bg-slate-100/70 dark:hover:bg-[#2C323C]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".svg,.dxf,.dwg,.dwf,.dwfx"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onUploadCadFile(f);
              e.target.value = '';
            }}
          />
          <div className="flex items-center justify-center gap-2 text-xs font-medium text-slate-700 dark:text-[#F0F3F7]">
            {isConvertingCad ? (
              <>
                <Loader2 className="w-3.5 h-3.5 text-[#0F4C81] dark:text-sky-400 animate-spin" />
                <span>Converting CAD file (DWG → DXF)...</span>
              </>
            ) : (
              <>
                <Upload className="w-3.5 h-3.5 text-[#0F4C81] dark:text-sky-400" />
                <span>Import CAD File (.DWG, .DXF, .SVG)</span>
              </>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-[#8E96A4] mt-0.5">
            Supports AutoCAD .DWG, .DXF &amp; .SVG contours
          </p>
        </div>
      </section>

      {/* 3. Active Cut Queue */}
      <section className="p-4 border-b border-slate-200 dark:border-[#303640] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7] tracking-tight">
            Cut List ({shapes.length})
          </h2>
          <div className="flex items-center gap-2">
            {pickedIds.filter((id) => shapes.some((s) => s.id === id)).length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  const valid = pickedIds.filter((id) => shapes.some((s) => s.id === id));
                  onGroupAsOnePiece(valid);
                  setPickedIds([]);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-[#0F4C81] dark:bg-sky-500 text-white dark:text-[#14171C] rounded hover:bg-[#0D3F6B] dark:hover:bg-sky-400 transition-colors"
              >
                <Link2 className="w-3 h-3" />
                Cut as 1 Piece
              </button>
            )}
            {shapes.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  shapes.forEach((s) => onRemoveShape(s.id));
                  setPickedIds([]);
                }}
                className="text-[11px] text-slate-500 dark:text-[#8E96A4] hover:text-rose-600 dark:hover:text-rose-400 font-medium"
              >
                Clear All
              </button>
            )}
          </div>
        </div>

        {shapes.length > 1 && (
          <p className="text-[11px] text-slate-500 dark:text-[#8E96A4]">
            Check 2+ pieces to lock them together and cut as one rigid piece.
          </p>
        )}

        {shapes.length === 0 ? (
          <div className="py-5 text-center text-xs text-slate-500 dark:text-[#8E96A4] border border-dashed border-slate-200 dark:border-[#383F4B] rounded-md">
            No shapes in cut list. Add a template or import DWG/DXF/SVG above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-[#303640] border border-slate-200 dark:border-[#303640] rounded-md overflow-hidden">
            {shapes.map((sh) => {
              const isPicked = pickedIds.includes(sh.id);
              return (
                <div key={sh.id} className="p-2.5 flex items-center gap-2 bg-white dark:bg-[#181C22]">
                  <input
                    type="checkbox"
                    checked={isPicked}
                    onChange={(e) =>
                      setPickedIds((prev) =>
                        e.target.checked ? [...prev, sh.id] : prev.filter((id) => id !== sh.id)
                      )
                    }
                    title="Pick pieces to cut together in one piece"
                    className="rounded border-slate-300 dark:border-[#4B5563] text-[#0F4C81] shrink-0"
                  />
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: sh.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-[#F0F3F7] truncate">
                      {sh.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-[#8E96A4] tabular-nums">
                      {formatLength(sh.bbox.width, partUnit)} × {formatLength(sh.bbox.height, partUnit)}
                      {sh.subContours && sh.subContours.length > 1 ? ` · 1-pc (${sh.subContours.length})` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenCadStudio(sh)}
                      title="Scale or edit in Mini CAD Studio"
                      className="p-1 rounded border border-slate-200 dark:border-[#343B46] text-slate-600 dark:text-[#C5CCD6] hover:text-[#0F4C81] dark:hover:text-sky-400 hover:bg-slate-50 dark:hover:bg-[#2C323C]"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </button>

                    {sh.kind === 'compound' && sh.subContours && sh.subContours.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onUngroupCompound(sh.id)}
                        title="Separate back into individual pieces"
                        className="p-1 rounded border border-slate-200 dark:border-[#343B46] text-slate-600 dark:text-[#C5CCD6] hover:text-amber-700 dark:hover:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                      >
                        <Unlink className="w-3 h-3" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onUpdateShape(sh.id, { allowRotation: !sh.allowRotation })}
                      title={sh.allowRotation ? 'Rotation enabled' : 'Rotation locked'}
                      className={`p-1 rounded border text-[10px] ${
                        sh.allowRotation
                          ? 'border-slate-200 dark:border-[#343B46] text-slate-700 dark:text-[#F0F3F7] bg-slate-50 dark:bg-[#2C323C]'
                          : 'border-slate-200 dark:border-[#343B46] text-slate-400 dark:text-[#6E7785] bg-white dark:bg-[#161A20]'
                      }`}
                    >
                      <RotateCw className="w-3 h-3" />
                    </button>

                    <input
                      type="number"
                      min={1}
                      max={5000}
                      disabled={sh.fillMax}
                      value={sh.quantity}
                      onChange={(e) =>
                        onUpdateShape(sh.id, {
                          quantity: Math.max(1, parseInt(e.target.value, 10) || 1),
                        })
                      }
                      className="w-14 px-1.5 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#2C323C]"
                      title="Cut quantity"
                    />

                    <button
                      type="button"
                      onClick={() => onUpdateShape(sh.id, { fillMax: !sh.fillMax })}
                      className={`px-1.5 py-1 text-[10px] font-medium rounded border transition-colors ${
                        sh.fillMax
                          ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-[#14171C] border-slate-900 dark:border-sky-500'
                          : 'bg-white dark:bg-[#161A20] text-slate-600 dark:text-[#C5CCD6] border-slate-200 dark:border-[#343B46] hover:bg-slate-50 dark:hover:bg-[#2C323C]'
                      }`}
                      title="Fill maximum possible"
                    >
                      Max
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onRemoveShape(sh.id);
                        setPickedIds((prev) => prev.filter((id) => id !== sh.id));
                      }}
                      className="p-1 text-slate-400 dark:text-[#6E7785] hover:text-rose-600 dark:hover:text-rose-400"
                      title="Remove shape"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Deterministic Packing Algorithm Controls */}
      <section className="p-4 space-y-3">
        <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F0F3F7] tracking-tight">
          Nesting Optimization
        </h2>

        <div>
          <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
            Priority (All Fit &gt; Remnant Size)
          </label>
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-[#161A20] rounded-md border border-transparent dark:border-[#303640]">
            {(
              [
                { id: 'max-remnant', label: 'Max Remnant' },
                { id: 'max-density', label: 'Tightest Fit' },
                { id: 'guillotine', label: 'Straight Cuts' },
              ] as { id: OptimizationGoal; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangePackingOptions({ ...packingOptions, goal: opt.id })}
                className={`py-1.5 px-2 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  packingOptions.goal === opt.id
                    ? 'bg-white dark:bg-[#2C323C] text-slate-900 dark:text-[#F0F3F7] shadow-xs'
                    : 'text-slate-600 dark:text-[#8E96A4] hover:text-slate-900 dark:hover:text-[#F0F3F7]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-600 dark:text-[#A0A8B4] mb-1">
            Rotation Increment (Polygon Interlocking)
          </label>
          <select
            value={packingOptions.rotationMode}
            onChange={(e) =>
              onChangePackingOptions({
                ...packingOptions,
                rotationMode: e.target.value as RotationMode,
              })
            }
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
          >
            <option value="90">90° Steps (0°, 90°, 180°, 270°)</option>
            <option value="180">180° Flip Only (0°, 180°)</option>
            <option value="30">30° Steps (Interlocking Stars/Polygons)</option>
            <option value="15">15° Fine Steps (Highest Interlock)</option>
            <option value="none">Locked 0° (Grain Direction Match)</option>
          </select>
        </div>
      </section>
    </aside>
  );
};
