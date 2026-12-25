"use client";

import { useId } from "react";
import type { ReactNode } from "react";

export type AssetVisualKind = "laptop" | "monitor" | "printer" | "chair" | "network" | "general";

type Palette = {
  bgFrom: string;
  bgTo: string;
  accent: string;
  deep: string;
  glow: string;
};

const PALETTES: Record<AssetVisualKind, Palette> = {
  laptop: { bgFrom: "#E7F4F0", bgTo: "#D3E9E3", accent: "#0F766E", deep: "#123B39", glow: "#7DD3C0" },
  monitor: { bgFrom: "#E9EEF8", bgTo: "#D8E2F2", accent: "#3B5B9B", deep: "#1D2E50", glow: "#A9C2EE" },
  printer: { bgFrom: "#F7EFE3", bgTo: "#EBDCC5", accent: "#A96B32", deep: "#4A3623", glow: "#E8C48E" },
  chair: { bgFrom: "#F3ECEC", bgTo: "#E4D5D7", accent: "#9B5560", deep: "#432B32", glow: "#DCA6AE" },
  network: { bgFrom: "#E6F0F4", bgTo: "#D3E4EC", accent: "#256C82", deep: "#153541", glow: "#93D0E2" },
  general: { bgFrom: "#EEF0F3", bgTo: "#DDE2E9", accent: "#5A6474", deep: "#26303D", glow: "#AAB4C2" },
};

/** Maps arbitrary saved category/name text to an intentional visual family. */
export function assetVisualKind(value?: string | null): AssetVisualKind {
  const text = (value ?? "").toLowerCase();
  if (/chair|furniture|desk|table|cabinet|seat|sofa/.test(text)) return "chair";
  if (/printer|scanner|copier|fax|plotter/.test(text)) return "printer";
  if (/network|router|switch|server|rack|modem|cable/.test(text)) return "network";
  if (/monitor|display|screen|workstation|panel/.test(text)) return "monitor";
  if (/laptop|notebook|macbook|computer|\bpc\b|it equipment/.test(text)) return "laptop";
  return "general";
}

function ArtFrame({
  kind,
  gradientId,
  children,
  className,
}: {
  kind: AssetVisualKind;
  gradientId: string;
  children: ReactNode;
  className?: string;
}) {
  const p = PALETTES[kind];
  return (
    <svg viewBox="0 0 96 96" className={className} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={p.bgFrom} />
          <stop offset="100%" stopColor={p.bgTo} />
        </linearGradient>
      </defs>
      <rect width="96" height="96" rx="22" fill={`url(#${gradientId})`} />
      <g opacity="0.32" stroke={p.accent} strokeWidth="0.6">
        <path d="M14 0v96M38 0v96M62 0v96M86 0v96" opacity="0.18" />
        <path d="M0 18h96M0 42h96M0 66h96M0 90h96" opacity="0.14" />
      </g>
      {children}
    </svg>
  );
}

function LaptopShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="74" rx="31" ry="5" fill={p.deep} opacity="0.12" />
      <rect x="18" y="18" width="60" height="42" rx="6" fill={p.deep} />
      <rect x="21.5" y="21.5" width="53" height="35" rx="3.5" fill={p.glow} opacity="0.75" />
      <rect x="25" y="26" width="22" height="3" rx="1.5" fill="#FFFFFF" opacity="0.82" />
      <rect x="25" y="33" width="36" height="2.5" rx="1.25" fill={p.deep} opacity="0.42" />
      <rect x="25" y="39" width="28" height="2.5" rx="1.25" fill={p.deep} opacity="0.3" />
      <rect x="25" y="45" width="18" height="2.5" rx="1.25" fill={p.accent} opacity="0.6" />
      <path d="M12 61h72l-6 10H18z" fill={p.deep} />
      <path d="M18 61h60l-2 3H20z" fill="#FFFFFF" opacity="0.2" />
      <rect x="41" y="61" width="14" height="2.5" rx="1.25" fill={p.glow} opacity="0.75" />
    </>
  );
}

function MonitorShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="76" rx="28" ry="4.5" fill={p.deep} opacity="0.12" />
      <rect x="45" y="58" width="6" height="13" rx="2" fill={p.deep} />
      <rect x="35" y="70" width="26" height="4" rx="2" fill={p.deep} />
      <rect x="14" y="16" width="68" height="45" rx="6" fill={p.deep} />
      <rect x="17.5" y="19.5" width="61" height="38" rx="3.5" fill={p.glow} opacity="0.7" />
      <rect x="22" y="46" width="8" height="8" rx="1.5" fill={p.accent} opacity="0.75" />
      <rect x="33" y="39" width="8" height="15" rx="1.5" fill={p.deep} opacity="0.42" />
      <rect x="44" y="32" width="8" height="22" rx="1.5" fill={p.accent} opacity="0.6" />
      <rect x="55" y="26" width="8" height="28" rx="1.5" fill={p.deep} opacity="0.56" />
      <rect x="22" y="23" width="25" height="3" rx="1.5" fill="#FFFFFF" opacity="0.85" />
    </>
  );
}

function PrinterShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="76" rx="30" ry="4.5" fill={p.deep} opacity="0.12" />
      <rect x="25" y="16" width="46" height="30" rx="3" fill="#FFFFFF" opacity="0.9" />
      <rect x="28" y="19" width="40" height="2" rx="1" fill={p.accent} opacity="0.35" />
      <rect x="28" y="25" width="31" height="2" rx="1" fill={p.deep} opacity="0.2" />
      <rect x="28" y="31" width="36" height="2" rx="1" fill={p.deep} opacity="0.16" />
      <path d="M18 43h60v22a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4z" fill={p.deep} />
      <path d="M18 43h60v5H18z" fill={p.glow} opacity="0.58" />
      <rect x="26" y="54" width="44" height="9" rx="2" fill="#FFFFFF" opacity="0.82" />
      <rect x="31" y="57" width="22" height="2" rx="1" fill={p.deep} opacity="0.28" />
      <circle cx="70" cy="49" r="2" fill={p.accent} />
      <circle cx="64" cy="49" r="1.4" fill={p.glow} />
    </>
  );
}

function ChairShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="78" rx="27" ry="4" fill={p.deep} opacity="0.12" />
      <path d="M31 16c0-3 2.5-5 5.5-5h23c3 0 5.5 2 5.5 5v34H31z" fill={p.deep} />
      <path d="M35 19h26v27H35z" fill={p.glow} opacity="0.58" />
      <path d="M36 24h24M36 31h24M36 38h18" stroke={p.accent} strokeWidth="1.4" opacity="0.5" />
      <rect x="25" y="50" width="46" height="12" rx="5" fill={p.deep} />
      <rect x="29" y="52" width="38" height="5" rx="2.5" fill={p.glow} opacity="0.5" />
      <path d="M24 48h8M64 48h8" stroke={p.deep} strokeWidth="3" strokeLinecap="round" />
      <path d="M48 62v10" stroke={p.deep} strokeWidth="4" strokeLinecap="round" />
      <path d="M33 74h30" stroke={p.deep} strokeWidth="3" strokeLinecap="round" />
      <circle cx="34" cy="75" r="2.5" fill={p.accent} />
      <circle cx="62" cy="75" r="2.5" fill={p.accent} />
    </>
  );
}

function NetworkShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="76" rx="30" ry="4.5" fill={p.deep} opacity="0.12" />
      <rect x="14" y="28" width="68" height="38" rx="5" fill={p.deep} />
      <rect x="17" y="31" width="62" height="7" rx="2" fill={p.glow} opacity="0.36" />
      <rect x="21" y="44" width="11" height="8" rx="2" fill="#FFFFFF" opacity="0.72" />
      <rect x="35" y="44" width="11" height="8" rx="2" fill="#FFFFFF" opacity="0.72" />
      <rect x="49" y="44" width="11" height="8" rx="2" fill="#FFFFFF" opacity="0.72" />
      <rect x="63" y="44" width="11" height="8" rx="2" fill="#FFFFFF" opacity="0.72" />
      <g fill={p.accent}>
        <circle cx="23" cy="34.5" r="1.3" />
        <circle cx="28" cy="34.5" r="1.3" />
        <circle cx="33" cy="34.5" r="1.3" />
        <circle cx="55" cy="34.5" r="1.3" />
        <circle cx="60" cy="34.5" r="1.3" />
      </g>
      <path d="M24 56c0 8 9 6 9 13M40 56c0 7-8 7-8 13M57 56c0 8 9 6 9 13" stroke={p.glow} strokeWidth="1.6" fill="none" opacity="0.75" />
    </>
  );
}

function GeneralShapes({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="48" cy="76" rx="30" ry="4.5" fill={p.deep} opacity="0.12" />
      <path d="M36 24h24v6H36z" fill="none" stroke={p.deep} strokeWidth="4" strokeLinecap="round" />
      <rect x="18" y="29" width="60" height="39" rx="6" fill={p.deep} />
      <path d="M18 46h60" stroke={p.glow} strokeWidth="2" opacity="0.6" />
      <rect x="24" y="52" width="18" height="3" rx="1.5" fill="#FFFFFF" opacity="0.68" />
      <rect x="24" y="58" width="12" height="3" rx="1.5" fill={p.glow} opacity="0.55" />
      <rect x="61" y="52" width="11" height="11" rx="3" fill={p.accent} />
      <circle cx="66.5" cy="57.5" r="2" fill="#FFFFFF" opacity="0.86" />
    </>
  );
}

/** Intentional category artwork for assets without a saved photo. */
export function AssetCategoryArt({
  category,
  name,
  className = "h-12 w-12",
}: {
  category?: string | null;
  name?: string | null;
  className?: string;
}) {
  const kind = assetVisualKind(`${category ?? ""} ${name ?? ""}`);
  const gradientId = `asset-art-${useId().replace(/:/g, "")}`;
  const p = PALETTES[kind];
  const shapes = {
    laptop: <LaptopShapes p={p} />,
    monitor: <MonitorShapes p={p} />,
    printer: <PrinterShapes p={p} />,
    chair: <ChairShapes p={p} />,
    network: <NetworkShapes p={p} />,
    general: <GeneralShapes p={p} />,
  }[kind];
  return <ArtFrame kind={kind} gradientId={gradientId} className={className}>{shapes}</ArtFrame>;
}

/** Editorial centerpiece: a locally drawn asset workspace, not a stock image. */
export function AssetHeroArtwork() {
  const rawId = useId().replace(/:/g, "");
  const sky = `hero-sky-${rawId}`;
  const screen = `hero-screen-${rawId}`;
  const metal = `hero-metal-${rawId}`;
  const amber = `hero-amber-${rawId}`;
  return (
    <svg viewBox="0 0 560 300" className="h-full w-full" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={sky} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#162C48" />
          <stop offset="58%" stopColor="#102238" />
          <stop offset="100%" stopColor="#0A1728" />
        </linearGradient>
        <linearGradient id={screen} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#DFF6EF" />
          <stop offset="100%" stopColor="#A8D8CD" />
        </linearGradient>
        <linearGradient id={metal} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#F1F5F9" />
          <stop offset="100%" stopColor="#A8B6C8" />
        </linearGradient>
        <linearGradient id={amber} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#F7C978" />
          <stop offset="100%" stopColor="#D88A3D" />
        </linearGradient>
        <radialGradient id={`glow-${rawId}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#5EEAD4" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#5EEAD4" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect x="0" y="0" width="560" height="300" rx="26" fill={`url(#${sky})`} />
      <circle cx="410" cy="58" r="132" fill={`url(#glow-${rawId})`} />
      <circle cx="96" cy="244" r="112" fill={`url(#glow-${rawId})`} opacity="0.48" />
      <g stroke="#93C5FD" strokeWidth="0.7" opacity="0.13">
        {Array.from({ length: 9 }, (_, i) => <path key={`v${i}`} d={`M${40 + i * 60} 0v300`} />)}
        {Array.from({ length: 6 }, (_, i) => <path key={`h${i}`} d={`M0 ${36 + i * 52}h560`} />)}
      </g>

      {/* Floating identity card */}
      <g transform="translate(36 42)">
        <rect width="164" height="70" rx="14" fill="#F8FAFC" opacity="0.97" />
        <rect x="0" y="0" width="5" height="70" rx="2.5" fill={`url(#${amber})`} />
        <text x="20" y="25" fill="#64748B" fontSize="9" fontWeight="700" letterSpacing="1.7">ASSET ID</text>
        <text x="20" y="51" fill="#14243A" fontSize="20" fontWeight="700" fontFamily="ui-monospace, monospace">RC-FA-0001</text>
        <circle cx="143" cy="22" r="7" fill="#D1FAE5" />
        <path d="M139.5 22l2.4 2.4 4.2-4.8" stroke="#047857" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* Verification card */}
      <g transform="translate(386 36)">
        <rect width="138" height="62" rx="13" fill="#0F3440" stroke="#2F6B76" />
        <circle cx="24" cy="31" r="10" fill="#5EEAD4" opacity="0.18" />
        <path d="M19.5 31l3.1 3.2 6-6.4" stroke="#5EEAD4" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <text x="43" y="27" fill="#E2F7F2" fontSize="10" fontWeight="700" letterSpacing="0.8">VERIFIED</text>
        <text x="43" y="43" fill="#8FB8BE" fontSize="9">Condition · Good</text>
      </g>

      {/* Main workstation */}
      <g transform="translate(146 74)">
        <ellipse cx="126" cy="180" rx="126" ry="14" fill="#020617" opacity="0.32" />
        <rect x="18" y="0" width="218" height="140" rx="12" fill="#0B1422" stroke="#3C5570" />
        <rect x="25" y="7" width="204" height="125" rx="7" fill={`url(#${screen})`} />
        <rect x="25" y="7" width="204" height="25" rx="7" fill="#12364A" opacity="0.94" />
        <circle cx="39" cy="19.5" r="3" fill="#F7C978" />
        <circle cx="50" cy="19.5" r="3" fill="#5EEAD4" opacity="0.8" />
        <circle cx="61" cy="19.5" r="3" fill="#FFFFFF" opacity="0.3" />
        <text x="78" y="23" fill="#D7E7EE" fontSize="9" fontWeight="700" letterSpacing="1.2">FIXED ASSET REGISTER</text>
        <rect x="39" y="43" width="84" height="7" rx="3.5" fill="#12364A" opacity="0.7" />
        <rect x="39" y="57" width="59" height="5" rx="2.5" fill="#12364A" opacity="0.32" />
        <rect x="39" y="72" width="10" height="42" rx="3" fill="#0F766E" opacity="0.72" />
        <rect x="54" y="82" width="10" height="32" rx="3" fill="#0F766E" opacity="0.5" />
        <rect x="69" y="63" width="10" height="51" rx="3" fill="#0F766E" opacity="0.82" />
        <rect x="84" y="76" width="10" height="38" rx="3" fill="#0F766E" opacity="0.42" />
        <rect x="112" y="43" width="101" height="72" rx="7" fill="#FFFFFF" opacity="0.68" />
        <rect x="122" y="54" width="42" height="5" rx="2.5" fill="#12364A" opacity="0.6" />
        <rect x="122" y="66" width="76" height="4" rx="2" fill="#12364A" opacity="0.24" />
        <rect x="122" y="76" width="64" height="4" rx="2" fill="#12364A" opacity="0.2" />
        <rect x="122" y="92" width="54" height="12" rx="6" fill={`url(#${amber})`} />
        <text x="132" y="100.5" fill="#3A2510" fontSize="7" fontWeight="800" letterSpacing="0.6">IN CUSTODY</text>
        <path d="M102 140h50l8 18H94z" fill={`url(#${metal})`} />
        <rect x="88" y="157" width="78" height="8" rx="4" fill="#E2E8F0" />
        <rect x="113" y="140" width="28" height="4" rx="2" fill="#5EEAD4" opacity="0.7" />
      </g>

      {/* Peripheral asset silhouettes */}
      <g transform="translate(38 188)">
        <rect x="0" y="18" width="92" height="46" rx="8" fill="#1B3248" stroke="#4A6A82" />
        <rect x="10" y="8" width="72" height="22" rx="4" fill="#F1F5F9" opacity="0.82" />
        <rect x="14" y="13" width="46" height="3" rx="1.5" fill="#1B3248" opacity="0.32" />
        <rect x="14" y="20" width="61" height="2.5" rx="1.25" fill="#1B3248" opacity="0.2" />
        <rect x="12" y="44" width="68" height="9" rx="3" fill="#0E2134" />
        <circle cx="76" cy="34" r="2.5" fill="#F7C978" />
      </g>
      <g transform="translate(452 168)">
        <rect x="0" y="22" width="72" height="42" rx="7" fill="#173348" stroke="#437082" />
        <rect x="8" y="29" width="56" height="8" rx="2" fill="#5EEAD4" opacity="0.22" />
        <g fill="#8FD3E4">
          <rect x="10" y="45" width="10" height="7" rx="2" />
          <rect x="23" y="45" width="10" height="7" rx="2" />
          <rect x="36" y="45" width="10" height="7" rx="2" />
          <rect x="49" y="45" width="10" height="7" rx="2" />
        </g>
        <path d="M14 65c0 10 12 8 12 18M34 65c0 9-10 9-10 18M54 65c0 10 12 8 12 18" stroke="#5EEAD4" strokeWidth="1.5" fill="none" opacity="0.5" />
      </g>
    </svg>
  );
}

/** Small editorial mark used by the report studio. */
export function AssetReportMark() {
  const id = `report-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 48 48" className="h-12 w-12" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#12364A" />
          <stop offset="100%" stopColor="#0F766E" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="13" fill={`url(#${id})`} />
      <path d="M14 32V21M22 32V15M30 32V24M38 32V18" stroke="#D7F5EE" strokeWidth="3" strokeLinecap="round" />
      <path d="M12 36h25" stroke="#F7C978" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}
