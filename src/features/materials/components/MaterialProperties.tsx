import React from 'react';
import type { Material } from '../../../types';

interface MaterialPropertiesProps {
  material: Material;
}

function formatProp(value: number | null | undefined, unit: string, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return 'Not specified';
  }
  const num = Number(value);
  return `${Number.isInteger(num) ? num : num.toFixed(digits)} ${unit}`;
}

export default function MaterialProperties({ material }: MaterialPropertiesProps) {
  const rows: Array<{ label: string; value: string; note?: string }> = [
    {
      label: 'Yield Strength (Sy)',
      value: formatProp(material.yieldStrength, 'MPa', 1),
      note: 'Tensile 0.2% offset basis',
    },
    {
      label: 'Ultimate Tensile Strength (Su)',
      value: formatProp(material.tensileStrength, 'MPa', 1),
    },
    {
      label: 'Elastic Modulus (E)',
      value: formatProp(material.elasticModulus, 'GPa', 1),
    },
    {
      label: "Poisson's Ratio (ν)",
      value:
        material.poissonsRatio !== null && material.poissonsRatio !== undefined
          ? String(material.poissonsRatio)
          : 'Not specified',
    },
    {
      label: 'Density (ρ)',
      value: formatProp(material.density, 'kg/m³', 0),
    },
    {
      label: 'Brinell Hardness (HBW)',
      value: formatProp(material.hardnessHB, 'HBW', 0),
    },
    {
      label: 'Thermal Conductivity (k)',
      value: formatProp(material.thermalConductivityWmK, 'W/(m·K)', 1),
    },
    {
      label: 'Max Operating Temp',
      value: formatProp(material.maxOperatingTempC, '°C', 0),
    },
  ];

  return (
    <div data-testid="material-properties-table" className="space-y-2">
      <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748B] font-semibold">
        Mechanical &amp; Physical Properties (SI)
      </div>
      <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] overflow-hidden">
        <table className="w-full text-xs">
          <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
            {rows.map((row) => (
              <tr key={row.label} className="bg-white dark:bg-[#0D1526]">
                <td className="px-3 py-2 font-medium text-[#334155] dark:text-[#CBD5E1]">
                  {row.label}
                  {row.note && (
                    <span className="block text-[10px] text-[#64748B] font-normal">{row.note}</span>
                  )}
                </td>
                <td
                  className={`px-3 py-2 text-right font-mono font-semibold ${
                    row.value === 'Not specified'
                      ? 'text-[#94A3B8] font-normal italic'
                      : 'text-[#0F172A] dark:text-white'
                  }`}
                >
                  {row.value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
