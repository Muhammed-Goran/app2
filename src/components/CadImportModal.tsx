import React, { useState } from 'react';
import { X, AlertTriangle, Check, FileCode2, Download, Link2, PenTool } from 'lucide-react';
import { CadParseResult, ParsedCadShape } from '../utils/cadParser';
import { Unit } from '../types/nesting';
import { fromMm } from '../utils/units';

interface CadImportModalProps {
  fileName: string;
  result: CadParseResult | null;
  displayUnit: Unit;
  onClose: () => void;
  onOpenInCadStudio: (shapes: ParsedCadShape[], scaleFactor: number) => void;
  onConfirmShapes: (
    items: {
      shape: ParsedCadShape;
      quantity: number;
      fillMax: boolean;
      scaleFactor: number;
      allowRotation: boolean;
    }[],
    options: { cutCheckedAsOnePiece: boolean; onePieceQuantity: number; onePieceFillMax: boolean }
  ) => void;
}

export const CadImportModal: React.FC<CadImportModalProps> = ({
  fileName,
  result,
  displayUnit,
  onClose,
  onOpenInCadStudio,
  onConfirmShapes,
}) => {
  const [quantities, setQuantities] = useState<Record<number, number>>(() => {
    const map: Record<number, number> = {};
    result?.shapes.forEach((_, idx) => {
      map[idx] = 1;
    });
    return map;
  });

  const [fillMaxMap, setFillMaxMap] = useState<Record<number, boolean>>({});
  const [selectedMap, setSelectedMap] = useState<Record<number, boolean>>(() => {
    const map: Record<number, boolean> = {};
    result?.shapes.forEach((_, idx) => {
      map[idx] = true;
    });
    return map;
  });
  const [allowRotMap, setAllowRotMap] = useState<Record<number, boolean>>(() => {
    const map: Record<number, boolean> = {};
    result?.shapes.forEach((_, idx) => {
      map[idx] = true;
    });
    return map;
  });

  const [scaleFactor, setScaleFactor] = useState<number>(1);
  const [cutAsOnePiece, setCutAsOnePiece] = useState<boolean>(false);
  const [onePieceQty, setOnePieceQty] = useState<number>(1);
  const [onePieceFillMax, setOnePieceFillMax] = useState<boolean>(false);

  if (!result) return null;

  const selectedCount = result.shapes.filter((_, idx) => selectedMap[idx]).length;

  const handleDownloadConvertedDxf = () => {
    if (!result.convertedDxf) return;
    const blob = new Blob([result.convertedDxf], { type: 'application/dxf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName.replace(/\.dwg$/i, '.dxf');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleConfirm = () => {
    const chosen: {
      shape: ParsedCadShape;
      quantity: number;
      fillMax: boolean;
      scaleFactor: number;
      allowRotation: boolean;
    }[] = [];

    result.shapes.forEach((shape, idx) => {
      if (selectedMap[idx]) {
        chosen.push({
          shape,
          quantity: Math.max(1, quantities[idx] ?? 1),
          fillMax: Boolean(fillMaxMap[idx]),
          scaleFactor,
          allowRotation: allowRotMap[idx] ?? true,
        });
      }
    });

    if (chosen.length > 0) {
      onConfirmShapes(chosen, {
        cutCheckedAsOnePiece: cutAsOnePiece && chosen.length > 1,
        onePieceQuantity: Math.max(1, onePieceQty),
        onePieceFillMax,
      });
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-[#21262E] border border-slate-200 dark:border-[#303640] rounded-lg shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[88vh] text-slate-900 dark:text-[#F0F3F7]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-[#303640] bg-white dark:bg-[#181C22]">
          <div className="flex items-center gap-2.5">
            <FileCode2 className="w-4 h-4 text-[#0F4C81] dark:text-sky-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-[#F0F3F7]">Import CAD Geometry</h2>
              <p className="text-xs text-slate-500 dark:text-[#9CA3AF]">
                {fileName} · {result.format.toUpperCase()} · Detected unit: {result.detectedUnit}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {result.convertedDxf && (
              <button
                type="button"
                onClick={handleDownloadConvertedDxf}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Save Converted .DXF
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-500 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#2C323C] rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {result.error && (
            <div className="p-4 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 rounded-md flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-1">
                <p className="font-semibold">File Conversion Notice</p>
                <p>{result.error}</p>
              </div>
            </div>
          )}

          {result.warnings.length > 0 && !result.error && (
            <div className="p-3 bg-slate-50 dark:bg-[#161A20] border border-slate-200 dark:border-[#303640] rounded-md text-xs text-slate-700 dark:text-[#D1D5DB]">
              {result.warnings.join(' ')}
            </div>
          )}

          {result.shapes.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#303640]">
                <div className="text-xs text-slate-600 dark:text-[#D1D5DB]">
                  Found <span className="font-semibold text-slate-900 dark:text-[#F0F3F7]">{result.shapes.length}</span> closed
                  contour(s). Pick which pieces to nest or cut together in one piece.
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-[#D1D5DB]">Unit Scale:</span>
                  <select
                    value={scaleFactor}
                    onChange={(e) => setScaleFactor(parseFloat(e.target.value) || 1)}
                    className="px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7]"
                  >
                    <option value={1}>1× (As Parsed)</option>
                    <option value={10}>10× (Treat units as cm)</option>
                    <option value={1000}>1000× (Treat units as m)</option>
                    <option value={25.4}>25.4× (Treat units as in)</option>
                    <option value={0.1}>0.1× (Scale down 10×)</option>
                  </select>
                </div>
              </div>

              {result.shapes.length > 1 && (
                <div className="p-3 bg-slate-50 dark:bg-[#161A20] border border-slate-200 dark:border-[#303640] rounded-md flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-900 dark:text-[#F0F3F7] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cutAsOnePiece}
                      onChange={(e) => setCutAsOnePiece(e.target.checked)}
                      className="rounded border-slate-300 dark:border-[#4B5563] text-[#0F4C81]"
                    />
                    <Link2 className="w-3.5 h-3.5 text-[#0F4C81] dark:text-sky-400" />
                    <span>
                      Keep {selectedCount} checked pieces together (cut as ONE rigid piece)
                    </span>
                  </label>

                  {cutAsOnePiece && (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-600 dark:text-[#D1D5DB]">Sets:</span>
                      <input
                        type="number"
                        min={1}
                        max={2000}
                        disabled={onePieceFillMax}
                        value={onePieceQty}
                        onChange={(e) =>
                          setOnePieceQty(Math.max(1, parseInt(e.target.value, 10) || 1))
                        }
                        className="w-16 px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#1D2229]"
                      />
                      <label className="flex items-center gap-1 text-xs text-slate-700 dark:text-[#D1D5DB] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={onePieceFillMax}
                          onChange={(e) => setOnePieceFillMax(e.target.checked)}
                          className="rounded border-slate-300 dark:border-[#4B5563]"
                        />
                        Max Fit
                      </label>
                    </div>
                  )}
                </div>
              )}

              <div className="divide-y divide-slate-200 dark:divide-[#2A303B] border border-slate-200 dark:border-[#303640] rounded-md">
                {result.shapes.map((sh, idx) => {
                  const scaledW = sh.bbox.width * scaleFactor;
                  const scaledH = sh.bbox.height * scaleFactor;
                  return (
                    <div key={idx} className="p-3 flex flex-wrap items-center gap-4">
                      <input
                        type="checkbox"
                        checked={selectedMap[idx] ?? true}
                        onChange={(e) =>
                          setSelectedMap((prev) => ({ ...prev, [idx]: e.target.checked }))
                        }
                        className="rounded border-slate-300 dark:border-[#4B5563] text-blue-700"
                      />

                      <svg
                        viewBox={`-2 -2 ${Math.max(4, sh.bbox.width + 4)} ${Math.max(4, sh.bbox.height + 4)}`}
                        className="w-12 h-12 bg-slate-50 dark:bg-[#14171C] border border-slate-200 dark:border-[#303640] rounded p-1 shrink-0"
                      >
                        <path
                          d={`M ${sh.vertices.map((p) => `${p.x},${p.y}`).join(' L ')} Z ${(sh.holes ?? [])
                            .map((h) => `M ${h.map((p) => `${p.x},${p.y}`).join(' L ')} Z`)
                            .join(' ')}`}
                          fillRule="evenodd"
                          fill="rgba(56, 189, 248, 0.2)"
                          stroke="#38BDF8"
                          strokeWidth={Math.max(sh.bbox.width, sh.bbox.height) * 0.03}
                        />
                      </svg>

                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-slate-900 dark:text-[#F0F3F7] truncate">
                          {sh.name}
                        </div>
                        <div className="text-xs font-mono text-slate-500 dark:text-[#9CA3AF] tabular-nums">
                          {fromMm(scaledW, displayUnit).toFixed(2)} × {fromMm(scaledH, displayUnit).toFixed(2)}{' '}
                          {displayUnit} · {sh.vertices.length} pts
                        </div>
                      </div>

                      {!cutAsOnePiece && (
                        <div className="flex items-center gap-3">
                          <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-[#D1D5DB] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={allowRotMap[idx] ?? true}
                              onChange={(e) =>
                                setAllowRotMap((prev) => ({ ...prev, [idx]: e.target.checked }))
                              }
                              className="rounded border-slate-300 dark:border-[#4B5563]"
                            />
                            Rotate
                          </label>

                          <div className="flex items-center gap-1.5">
                            <span className="text-xs text-slate-600 dark:text-[#D1D5DB]">Qty:</span>
                            <input
                              type="number"
                              min={1}
                              max={5000}
                              disabled={Boolean(fillMaxMap[idx])}
                              value={quantities[idx] ?? 1}
                              onChange={(e) =>
                                setQuantities((prev) => ({
                                  ...prev,
                                  [idx]: Math.max(1, parseInt(e.target.value, 10) || 1),
                                }))
                              }
                              className="w-20 px-2 py-1 text-xs font-mono border border-slate-200 dark:border-[#343B46] rounded bg-white dark:bg-[#161A20] text-slate-900 dark:text-[#F0F3F7] disabled:bg-slate-100 dark:disabled:bg-[#1D2229]"
                            />
                          </div>

                          <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-[#D1D5DB] font-medium cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(fillMaxMap[idx])}
                              onChange={(e) =>
                                setFillMaxMap((prev) => ({ ...prev, [idx]: e.target.checked }))
                              }
                              className="rounded border-slate-300 dark:border-[#4B5563]"
                            />
                            Max Fit
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-[#303640] flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-[#181C22]">
          <div>
            {result.shapes.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const chosen = result.shapes.filter((_, idx) => selectedMap[idx]);
                  onOpenInCadStudio(chosen.length > 0 ? chosen : result.shapes, scaleFactor);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-[#F0F3F7] bg-white dark:bg-[#2C323C] border border-slate-200 dark:border-[#343B46] hover:bg-slate-100 dark:hover:bg-[#373E4A] rounded-md transition-colors"
              >
                <PenTool className="w-3.5 h-3.5 text-[#0F4C81] dark:text-sky-400" />
                Scale &amp; Edit in Mini CAD Studio
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-[#F0F3F7] rounded-md"
            >
              Close
            </button>
            {result.shapes.length > 0 && (
              <button
                type="button"
                onClick={handleConfirm}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#0F4C81] hover:bg-[#0D3F6B] dark:bg-sky-400 dark:hover:bg-sky-300 text-white dark:text-[#0F1419] rounded-md transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                {cutAsOnePiece && selectedCount > 1
                  ? 'Add as One Rigid Piece'
                  : 'Add Selected to Cut List'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
