import React, { useMemo, useState } from 'react';
import { X, Plus, Trash2, Check } from 'lucide-react';
import { Point, Unit } from '../types/nesting';
import { computeBBox, normalizeToOrigin, polygonArea } from '../utils/geometry';
import { fromMm, toMm } from '../utils/units';

interface ShapeBuilderModalProps {
  isOpen: boolean;
  defaultUnit: Unit;
  onClose: () => void;
  onAddCustomPolygon: (name: string, verticesMm: Point[], quantity: number, fillMax: boolean) => void;
}

const PRESET_POLYGONS: { label: string; ptsCm: Point[] }[] = [
  {
    label: 'Trapezoid',
    ptsCm: [
      { x: 0, y: 20 },
      { x: 6, y: 0 },
      { x: 24, y: 0 },
      { x: 30, y: 20 },
    ],
  },
  {
    label: 'Arrow / Chevron',
    ptsCm: [
      { x: 0, y: 8 },
      { x: 18, y: 8 },
      { x: 18, y: 0 },
      { x: 30, y: 12 },
      { x: 18, y: 24 },
      { x: 18, y: 16 },
      { x: 0, y: 16 },
    ],
  },
  {
    label: 'Arch Panel',
    ptsCm: [
      { x: 0, y: 30 },
      { x: 0, y: 10 },
      { x: 3, y: 4 },
      { x: 10, y: 0 },
      { x: 17, y: 4 },
      { x: 20, y: 10 },
      { x: 20, y: 30 },
    ],
  },
  {
    label: 'Cross / Medallion',
    ptsCm: [
      { x: 8, y: 0 },
      { x: 16, y: 0 },
      { x: 16, y: 8 },
      { x: 24, y: 8 },
      { x: 24, y: 16 },
      { x: 16, y: 16 },
      { x: 16, y: 24 },
      { x: 8, y: 24 },
      { x: 8, y: 16 },
      { x: 0, y: 16 },
      { x: 0, y: 8 },
      { x: 8, y: 8 },
    ],
  },
];

export const ShapeBuilderModal: React.FC<ShapeBuilderModalProps> = ({
  isOpen,
  defaultUnit,
  onClose,
  onAddCustomPolygon,
}) => {
  const [name, setName] = useState('Custom Polygon');
  const [unit, setUnit] = useState<Unit>(defaultUnit === 'm' ? 'cm' : defaultUnit);
  const [quantity, setQuantity] = useState(12);
  const [fillMax, setFillMax] = useState(false);

  const [points, setPoints] = useState<Point[]>(() =>
    PRESET_POLYGONS[0].ptsCm.map((p) => ({
      x: Number(fromMm(p.x * 10, defaultUnit === 'm' ? 'cm' : defaultUnit).toFixed(2)),
      y: Number(fromMm(p.y * 10, defaultUnit === 'm' ? 'cm' : defaultUnit).toFixed(2)),
    }))
  );

  const [newX, setNewX] = useState('0');
  const [newY, setNewY] = useState('0');

  const verticesMm = useMemo(() => {
    const raw = points.map((p) => ({ x: toMm(p.x, unit), y: toMm(p.y, unit) }));
    return normalizeToOrigin(raw).vertices;
  }, [points, unit]);

  const bboxMm = useMemo(() => computeBBox(verticesMm), [verticesMm]);
  const areaMm2 = useMemo(() => polygonArea(verticesMm), [verticesMm]);

  if (!isOpen) return null;

  const gridExtent = Math.max(
    40,
    Math.ceil(Math.max(...points.map((p) => Math.max(p.x, p.y)), 30) * 1.2)
  );

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / rect.width) * gridExtent;
    const clickY = ((e.clientY - rect.top) / rect.height) * gridExtent;
    const snap = unit === 'mm' ? 5 : unit === 'm' ? 0.05 : 1;
    const sx = Math.round(clickX / snap) * snap;
    const sy = Math.round(clickY / snap) * snap;
    setPoints((prev) => [...prev, { x: Number(sx.toFixed(2)), y: Number(sy.toFixed(2)) }]);
  };

  const handleUnitChange = (nextUnit: Unit) => {
    setPoints((prev) =>
      prev.map((p) => ({
        x: Number(fromMm(toMm(p.x, unit), nextUnit).toFixed(3)),
        y: Number(fromMm(toMm(p.y, unit), nextUnit).toFixed(3)),
      }))
    );
    setUnit(nextUnit);
  };

  const handleLoadPreset = (ptsCm: Point[]) => {
    setPoints(
      ptsCm.map((p) => ({
        x: Number(fromMm(p.x * 10, unit).toFixed(2)),
        y: Number(fromMm(p.y * 10, unit).toFixed(2)),
      }))
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (verticesMm.length < 3 || areaMm2 < 1) return;
    onAddCustomPolygon(name.trim() || 'Custom Polygon', verticesMm, quantity, fillMax);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg shadow-xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[90vh] text-slate-900 dark:text-[#F0F3F7]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-[#303640] bg-white dark:bg-[#181C22]">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#F0F3F7]">
              Custom Polygon Builder
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#9CA3AF]">
              Click on the grid to add vertices or enter exact coordinates below.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#2C323C] rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Left: Interactive Grid Preview */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-700 dark:text-[#D1D5DB]">
                Interactive Sketch ({unit})
              </span>
              <button
                type="button"
                onClick={() => setPoints([])}
                className="text-xs text-rose-600 dark:text-rose-400 hover:text-rose-700 font-medium"
              >
                Clear Points
              </button>
            </div>

            <svg
              viewBox={`0 0 ${gridExtent} ${gridExtent}`}
              onClick={handleSvgClick}
              className="w-full aspect-square bg-slate-50 dark:bg-[#14171C] border border-slate-200 dark:border-[#343B46] rounded-md cursor-crosshair"
            >
              {/* Grid lines */}
              {Array.from({ length: 11 }).map((_, idx) => {
                const pos = (gridExtent / 10) * idx;
                return (
                  <g key={idx}>
                    <line
                      x1={pos}
                      y1={0}
                      x2={pos}
                      y2={gridExtent}
                      stroke="currentColor"
                      className="text-slate-200 dark:text-[#222730]"
                      strokeWidth={gridExtent * 0.002}
                    />
                    <line
                      x1={0}
                      y1={pos}
                      x2={gridExtent}
                      y2={pos}
                      stroke="currentColor"
                      className="text-slate-200 dark:text-[#222730]"
                      strokeWidth={gridExtent * 0.002}
                    />
                  </g>
                );
              })}

              {points.length >= 2 && (
                <polygon
                  points={points.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="rgba(56, 189, 248, 0.18)"
                  stroke="#38BDF8"
                  strokeWidth={gridExtent * 0.007}
                  strokeLinejoin="round"
                />
              )}

              {points.map((p, idx) => (
                <circle
                  key={idx}
                  cx={p.x}
                  cy={p.y}
                  r={gridExtent * 0.015}
                  fill={idx === 0 ? '#16A34A' : '#38BDF8'}
                  stroke="#FFFFFF"
                  strokeWidth={gridExtent * 0.004}
                />
              ))}
            </svg>

            <div className="flex flex-wrap gap-1.5">
              {PRESET_POLYGONS.map((pr) => (
                <button
                  key={pr.label}
                  type="button"
                  onClick={() => handleLoadPreset(pr.ptsCm)}
                  className="px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-700 dark:text-[#F0F3F7] rounded-md transition-colors"
                >
                  {pr.label}
                </button>
              ))}
            </div>
          </div>

          {/* Right: Parameters & Vertex Coordinates */}
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-[#D1D5DB] mb-1">
                  Shape Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-[#D1D5DB] mb-1">
                  Coordinate Unit
                </label>
                <select
                  value={unit}
                  onChange={(e) => handleUnitChange(e.target.value as Unit)}
                  className="w-full px-2.5 py-1.5 text-sm border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500"
                >
                  <option value="mm">Millimeters (mm)</option>
                  <option value="cm">Centimeters (cm)</option>
                  <option value="m">Meters (m)</option>
                  <option value="in">Inches (in)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-[#D1D5DB] mb-1">
                  Cut Quantity
                </label>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  disabled={fillMax}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 dark:border-[#343B46] rounded-md bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#1D2229]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-[#D1D5DB] pb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fillMax}
                  onChange={(e) => setFillMax(e.target.checked)}
                  className="rounded border-slate-300 dark:border-[#4B5563] text-blue-700"
                />
                Pack Max Possible
              </label>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-[#D1D5DB]">
                  Vertices ({points.length})
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-[#9CA3AF] tabular-nums">
                  {fromMm(bboxMm.width, unit).toFixed(1)} × {fromMm(bboxMm.height, unit).toFixed(1)} {unit}
                </span>
              </div>

              <div className="max-h-44 overflow-y-auto border border-slate-200 dark:border-[#303640] rounded-md divide-y divide-slate-100 dark:divide-[#2A303B]">
                {points.map((pt, idx) => (
                  <div key={idx} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                    <span className="font-mono text-slate-400 dark:text-[#6B7280] w-5">{idx + 1}.</span>
                    <input
                      type="number"
                      step="any"
                      value={pt.x}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value) || 0;
                        setPoints((prev) => prev.map((p, i) => (i === idx ? { ...p, x: v } : p)));
                      }}
                      className="w-20 px-1.5 py-0.5 font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                    />
                    <span className="text-slate-400">,</span>
                    <input
                      type="number"
                      step="any"
                      value={pt.y}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value) || 0;
                        setPoints((prev) => prev.map((p, i) => (i === idx ? { ...p, y: v } : p)));
                      }}
                      className="w-20 px-1.5 py-0.5 font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                    />
                    <button
                      type="button"
                      onClick={() => setPoints((prev) => prev.filter((_, i) => i !== idx))}
                      className="ml-auto p-1 text-slate-400 dark:text-[#6B7280] hover:text-rose-600 dark:hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2 mt-2">
                <input
                  type="number"
                  step="any"
                  placeholder={`X (${unit})`}
                  value={newX}
                  onChange={(e) => setNewX(e.target.value)}
                  className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                />
                <input
                  type="number"
                  step="any"
                  placeholder={`Y (${unit})`}
                  value={newY}
                  onChange={(e) => setNewY(e.target.value)}
                  className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                />
                <button
                  type="button"
                  onClick={() =>
                    setPoints((prev) => [
                      ...prev,
                      { x: parseFloat(newX) || 0, y: parseFloat(newY) || 0 },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-[#2C323C] hover:bg-slate-200 dark:hover:bg-[#373E4A] text-slate-800 dark:text-[#F0F3F7] rounded"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Vertex
                </button>
              </div>
            </div>

            <div className="mt-auto pt-3 border-t border-slate-100 dark:border-[#303640] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-[#F0F3F7] rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={verticesMm.length < 3 || areaMm2 < 1}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#0F4C81] hover:bg-[#0D3F6B] dark:bg-sky-400 dark:hover:bg-sky-300 disabled:opacity-40 text-white dark:text-[#0F1419] rounded-md transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                Add Polygon to Cut List
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
