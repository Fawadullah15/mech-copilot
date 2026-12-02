import React, { useMemo, useState } from 'react';
import { Eye, EyeOff, Layers, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { ViewerDxfPayload } from '../../services/cadFilesApi';

interface DxfDrawingViewer2DProps {
  payload: ViewerDxfPayload;
  filename: string;
}

const ACI_COLORS: Record<number, string> = {
  1: '#EF4444',
  2: '#FACC15',
  3: '#22C55E',
  4: '#06B6D4',
  5: '#3B82F6',
  6: '#EC4899',
  7: '#E2E8F0',
};

function arcToSvgPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const s = toRad(startDeg);
  let sweep = endDeg - startDeg;
  if (sweep <= 0) sweep += 360;
  const e = toRad(startDeg + sweep);
  const x1 = cx + r * Math.cos(s);
  const y1 = cy + r * Math.sin(s);
  const x2 = cx + r * Math.cos(e);
  const y2 = cy + r * Math.sin(e);
  const largeArc = sweep > 180 ? 1 : 0;
  return `M ${x1} ${-y1} A ${r} ${r} 0 ${largeArc} 0 ${x2} ${-y2}`;
}

export const DxfDrawingViewer2D: React.FC<DxfDrawingViewer2DProps> = ({ payload, filename }) => {
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(
    () => new Set(payload.layers.filter((l) => !l.visible || l.frozen).map((l) => l.name))
  );
  const [zoom, setZoom] = useState(1);

  const toggleLayer = (name: string) => {
    setHiddenLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const layerColorMap = useMemo(() => {
    const m = new Map<string, string>();
    payload.layers.forEach((l) => m.set(l.name, ACI_COLORS[l.colorIndex] || '#E2E8F0'));
    return m;
  }, [payload.layers]);

  const width = Math.max(payload.extents.width, 10);
  const height = Math.max(payload.extents.height, 10);
  const pad = Math.max(width, height) * 0.1;
  const vbW = (width + pad * 2) / zoom;
  const vbH = (height + pad * 2) / zoom;
  const cx = payload.extents.minX + width / 2;
  const cy = -(payload.extents.minY + height / 2);
  const viewBox = `${cx - vbW / 2} ${cy - vbH / 2} ${vbW} ${vbH}`;
  const strokeW = Math.max(Math.max(width, height) * 0.003, 0.25) / zoom;

  const unsupportedTotal = Object.values(payload.unsupportedEntityCounts || {}).reduce((a, b) => a + b, 0);

  return (
    <div className="rounded-[10px] border border-[#1E2D45] bg-[#0B1120] overflow-hidden flex flex-col">
      <div className="px-3 py-2 bg-[#162236] border-b border-[#1E2D45] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-white">
        <div className="flex items-center gap-2">
          <Layers size={14} className="text-[#38BDF8]" />
          <span className="font-bold">{filename}</span>
          <span className="text-[#94A3B8]">
            {payload.extents.width} × {payload.extents.height} {payload.units || 'mm'} · {payload.entities.length} entities
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={() => setZoom((z) => Math.min(8, z * 1.25))} className="px-2 py-0.5 rounded bg-[#1E293B] hover:bg-[#334155]">
            <ZoomIn size={12} />
          </button>
          <button onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))} className="px-2 py-0.5 rounded bg-[#1E293B] hover:bg-[#334155]">
            <ZoomOut size={12} />
          </button>
          <button onClick={() => setZoom(1)} className="px-2 py-0.5 rounded bg-[#1E293B] hover:bg-[#334155] flex items-center gap-1 text-[10px]">
            <Maximize2 size={11} /> Fit
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12">
        <div className="lg:col-span-9 bg-[#090F1D] p-2">
          <svg viewBox={viewBox} className="w-full h-[340px]">
            {payload.entities.map((ent, idx) => {
              if (hiddenLayers.has(ent.layer)) return null;
              const stroke = (ent.colorIndex && ACI_COLORS[ent.colorIndex]) || layerColorMap.get(ent.layer) || '#E2E8F0';

              if (ent.type === 'LINE' || ent.type === 'DIMENSION') {
                return (
                  <line
                    key={idx}
                    x1={ent.x1}
                    y1={-(ent.y1 || 0)}
                    x2={ent.x2}
                    y2={-(ent.y2 || 0)}
                    stroke={ent.type === 'DIMENSION' ? '#F59E0B' : stroke}
                    strokeWidth={strokeW}
                    strokeDasharray={ent.type === 'DIMENSION' ? `${strokeW * 3} ${strokeW * 2}` : undefined}
                  />
                );
              }
              if (ent.type === 'CIRCLE') {
                return (
                  <circle
                    key={idx}
                    cx={ent.cx}
                    cy={-(ent.cy || 0)}
                    r={ent.r}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={strokeW}
                  />
                );
              }
              if (ent.type === 'ARC') {
                return (
                  <path
                    key={idx}
                    d={arcToSvgPath(ent.cx || 0, ent.cy || 0, ent.r || 1, ent.startAngle || 0, ent.endAngle || 180)}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={strokeW}
                  />
                );
              }
              if ((ent.type === 'LWPOLYLINE' || ent.type === 'POLYLINE' || ent.type === 'SPLINE') && ent.points && ent.points.length > 1) {
                const pts = ent.points.map(([px, py]) => `${px},${-py}`).join(' ');
                return ent.closed ? (
                  <polygon key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />
                ) : (
                  <polyline key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />
                );
              }
              if (ent.type === 'TEXT' || ent.type === 'MTEXT') {
                return (
                  <text
                    key={idx}
                    x={ent.x1}
                    y={-(ent.y1 || 0)}
                    fill="#93C5FD"
                    fontSize={Math.max(ent.height || strokeW * 8, strokeW * 6)}
                    fontFamily="monospace"
                  >
                    {ent.text}
                  </text>
                );
              }
              return null;
            })}
          </svg>
        </div>

        <div className="lg:col-span-3 border-t lg:border-t-0 lg:border-l border-[#1E2D45] bg-[#101A2B] p-3 space-y-2 text-[11px] font-mono text-white max-h-[360px] overflow-y-auto">
          <div className="text-[10px] uppercase text-[#94A3B8] font-bold">DXF Layers ({payload.layers.length})</div>
          {payload.layers.map((layer) => {
            const hidden = hiddenLayers.has(layer.name);
            return (
              <button
                key={layer.name}
                onClick={() => toggleLayer(layer.name)}
                className="w-full px-2 py-1 rounded bg-[#162236] hover:bg-[#1E2D45] flex items-center justify-between text-left"
              >
                <span className={`truncate ${hidden ? 'line-through text-[#64748B]' : ''}`}>{layer.name}</span>
                {hidden ? <EyeOff size={12} className="text-[#64748B]" /> : <Eye size={12} className="text-[#38BDF8]" />}
              </button>
            );
          })}
          {unsupportedTotal > 0 && (
            <div className="p-2 rounded bg-[#2E2212] border border-[#92400E] text-[10px] text-[#FDE68A]">
              {unsupportedTotal} unsupported DXF entity record(s) preserved in metadata.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
