import { SlabConfig, StrategyCandidate } from '../types/nesting';

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Generates an AutoCAD R12-compatible ASCII DXF (units in millimeters)
 * with separated layers for CNC bridge saws and waterjets.
 */
export function exportLayoutToDxf(slab: SlabConfig, strategy: StrategyCandidate) {
  const lines: string[] = [];
  const push = (code: number, val: string | number) => {
    lines.push(String(code));
    lines.push(String(val));
  };

  // Flip Y so CAD origin (0,0) is bottom-left of slab
  const cadY = (y: number) => slab.heightMm - y;

  // HEADER
  push(0, 'SECTION');
  push(2, 'HEADER');
  push(9, '$ACADVER');
  push(1, 'AC1009');
  push(9, '$INSUNITS');
  push(70, 4); // Millimeters
  push(9, '$EXTMIN');
  push(10, 0);
  push(20, 0);
  push(9, '$EXTMAX');
  push(10, slab.widthMm.toFixed(3));
  push(20, slab.heightMm.toFixed(3));
  push(0, 'ENDSEC');

  // TABLES (Layers)
  push(0, 'SECTION');
  push(2, 'TABLES');
  push(0, 'TABLE');
  push(2, 'LAYER');
  push(70, 4);

  const layers = [
    { name: 'SLAB_OUTLINE', color: 7 },
    { name: 'TRIM_MARGIN', color: 8 },
    { name: 'CUT_PARTS', color: 5 },
    { name: 'USABLE_REMNANT', color: 3 },
  ];
  for (const l of layers) {
    push(0, 'LAYER');
    push(2, l.name);
    push(70, 0);
    push(62, l.color);
    push(6, 'CONTINUOUS');
  }
  push(0, 'ENDTAB');
  push(0, 'ENDSEC');

  const writeClosedPoly = (layer: string, pts: { x: number; y: number }[]) => {
    push(0, 'POLYLINE');
    push(8, layer);
    push(66, 1);
    push(70, 1); // Closed
    for (const p of pts) {
      push(0, 'VERTEX');
      push(8, layer);
      push(10, p.x.toFixed(4));
      push(20, cadY(p.y).toFixed(4));
    }
    push(0, 'SEQEND');
  };

  // ENTITIES
  push(0, 'SECTION');
  push(2, 'ENTITIES');

  // Slab outline
  writeClosedPoly('SLAB_OUTLINE', [
    { x: 0, y: 0 },
    { x: slab.widthMm, y: 0 },
    { x: slab.widthMm, y: slab.heightMm },
    { x: 0, y: slab.heightMm },
  ]);

  // Trim margin
  if (slab.marginMm > 0) {
    const m = slab.marginMm;
    writeClosedPoly('TRIM_MARGIN', [
      { x: m, y: m },
      { x: slab.widthMm - m, y: m },
      { x: slab.widthMm - m, y: slab.heightMm - m },
      { x: m, y: slab.heightMm - m },
    ]);
  }

  // All usable remnants (>= 10cm x 10cm)
  const allRemnants = [
    ...(strategy.largestRemnant ? [strategy.largestRemnant] : []),
    ...strategy.secondaryRemnants,
  ];
  for (const r of allRemnants) {
    writeClosedPoly('USABLE_REMNANT', [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
    ]);
  }

  // Cut parts
  for (const part of strategy.placed) {
    if (part.subContours && part.subContours.length > 0) {
      for (const sc of part.subContours) {
        if (sc.circleRadiusMm !== undefined && sc.circleCenter) {
          push(0, 'CIRCLE');
          push(8, 'CUT_PARTS');
          push(10, sc.circleCenter.x.toFixed(4));
          push(20, cadY(sc.circleCenter.y).toFixed(4));
          push(40, sc.circleRadiusMm.toFixed(4));
        } else {
          writeClosedPoly('CUT_PARTS', sc.vertices);
          if (sc.holes) {
            for (const hole of sc.holes) {
              writeClosedPoly('CUT_PARTS', hole);
            }
          }
        }
      }
    } else if (part.circleRadiusMm !== undefined) {
      push(0, 'CIRCLE');
      push(8, 'CUT_PARTS');
      push(10, part.center.x.toFixed(4));
      push(20, cadY(part.center.y).toFixed(4));
      push(40, part.circleRadiusMm.toFixed(4));
    } else {
      writeClosedPoly('CUT_PARTS', part.vertices);
      if (part.holes) {
        for (const hole of part.holes) {
          writeClosedPoly('CUT_PARTS', hole);
        }
      }
    }
  }

  push(0, 'ENDSEC');
  push(0, 'EOF');

  const slug = slab.materialName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  downloadBlob(lines.join('\n'), `opticut-${slug}-${Math.round(slab.widthMm)}x${Math.round(slab.heightMm)}mm.dxf`, 'application/dxf');
}

export function exportLayoutToSvg(slab: SlabConfig, strategy: StrategyCandidate) {
  const partsSvg = strategy.placed
    .map((part) => {
      if (part.subContours && part.subContours.length > 0) {
        return part.subContours
          .map((sc) => {
            if (sc.circleRadiusMm !== undefined && sc.circleCenter) {
              return `<circle cx="${sc.circleCenter.x.toFixed(2)}" cy="${sc.circleCenter.y.toFixed(2)}" r="${sc.circleRadiusMm.toFixed(2)}" fill="rgba(15,76,129,0.12)" stroke="#0F4C81" stroke-width="1" />`;
            }
            const sOut = `M ${sc.vertices.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ')} Z`;
            const sHoles = (sc.holes ?? [])
              .map((h) => `M ${h.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ')} Z`)
              .join(' ');
            return `<path d="${sOut} ${sHoles}" fill-rule="evenodd" fill="rgba(15,76,129,0.12)" stroke="#0F4C81" stroke-width="1" />`;
          })
          .join('\n    ');
      }
      if (part.circleRadiusMm !== undefined) {
        return `<circle cx="${part.center.x.toFixed(2)}" cy="${part.center.y.toFixed(2)}" r="${part.circleRadiusMm.toFixed(2)}" fill="rgba(15,76,129,0.12)" stroke="#0F4C81" stroke-width="1" />`;
      }
      const outer = `M ${part.vertices.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ')} Z`;
      const holes = (part.holes ?? [])
        .map((h) => `M ${h.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ')} Z`)
        .join(' ');
      return `<path d="${outer} ${holes}" fill-rule="evenodd" fill="rgba(15,76,129,0.12)" stroke="#0F4C81" stroke-width="1" />`;
    })
    .join('\n    ');

  const allRemnants = [
    ...(strategy.largestRemnant ? [strategy.largestRemnant] : []),
    ...strategy.secondaryRemnants,
  ];
  const remSvg = allRemnants
    .map(
      (rem, idx) =>
        `<rect x="${rem.x.toFixed(2)}" y="${rem.y.toFixed(2)}" width="${rem.width.toFixed(2)}" height="${rem.height.toFixed(2)}" fill="rgba(22,163,74,${idx === 0 ? '0.10' : '0.07'})" stroke="#16A34A" stroke-width="${idx === 0 ? '1.5' : '1.1'}" stroke-dasharray="12 8" />`
    )
    .join('\n    ');

  const margin = slab.marginMm;
  const marginSvg =
    margin > 0
      ? `<rect x="${margin}" y="${margin}" width="${slab.widthMm - 2 * margin}" height="${slab.heightMm - 2 * margin}" fill="none" stroke="#94A3B8" stroke-width="1" stroke-dasharray="8 6" />`
      : '';

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${slab.widthMm}mm" height="${slab.heightMm}mm" viewBox="0 0 ${slab.widthMm} ${slab.heightMm}">
  <rect x="0" y="0" width="${slab.widthMm}" height="${slab.heightMm}" fill="#FFFFFF" stroke="#0F172A" stroke-width="2" />
  ${marginSvg}
  <g id="usable-remnants">
    ${remSvg}
  </g>
  <g id="cut-parts">
    ${partsSvg}
  </g>
</svg>`;

  downloadBlob(svg, `opticut-layout-${Math.round(slab.widthMm)}x${Math.round(slab.heightMm)}mm.svg`, 'image/svg+xml');
}

export function exportCutSheetCsv(slab: SlabConfig, strategy: StrategyCandidate) {
  const header = [
    'Cut_Sequence',
    'Part_Name',
    'Shape_Type',
    'Origin_X_mm',
    'Origin_Y_mm',
    'Center_X_mm',
    'Center_Y_mm',
    'Rotation_Deg',
    'Width_mm',
    'Height_mm',
    'Area_cm2',
  ].join(',');

  const rows = strategy.placed.map((p) =>
    [
      p.sequence,
      `"${p.name.replace(/"/g, '""')}"`,
      p.kind,
      p.x.toFixed(2),
      p.y.toFixed(2),
      p.center.x.toFixed(2),
      p.center.y.toFixed(2),
      p.angleDeg.toFixed(1),
      p.bbox.width.toFixed(2),
      p.bbox.height.toFixed(2),
      (p.areaMm2 / 100).toFixed(2),
    ].join(',')
  );

  const slabAreaM2 = (slab.widthMm * slab.heightMm) / 1e6;
  const remM2 = strategy.totalRemnantAreaMm2 / 1e6;
  const unusableM2 = strategy.totalUnusableAreaMm2 / 1e6;
  const cutM2 = strategy.partsAreaMm2 / 1e6;

  const csv = [
    `# Slab: ${slab.materialName} (${slab.widthMm}mm x ${slab.heightMm}mm, ${slabAreaM2.toFixed(3)} m2) | Kerf: ${slab.kerfMm}mm | Trim: ${slab.marginMm}mm | Strategy: ${strategy.label}`,
    `# Cut Area: ${cutM2.toFixed(3)} m2 | Total Usable Remnant (>=10x10cm): ${remM2.toFixed(3)} m2 | Total Unusable Area: ${unusableM2.toFixed(3)} m2`,
    header,
    ...rows,
  ].join('\n');

  downloadBlob(csv, `opticut-cut-sheet-${Math.round(slab.widthMm)}x${Math.round(slab.heightMm)}mm.csv`, 'text/csv');
}
