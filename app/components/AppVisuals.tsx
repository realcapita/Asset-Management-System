"use client";

import { useId } from "react";
import type { ReactNode } from "react";

export type WorkspaceArtVariant =
  | "dashboard"
  | "organization"
  | "employees"
  | "inventory"
  | "receiving"
  | "distribution"
  | "returns"
  | "vendors"
  | "history"
  | "stocktake"
  | "reports"
  | "approvals"
  | "access"
  | "audit"
  | "backup";

type Palette = {
  from: string;
  to: string;
  accent: string;
  accentSoft: string;
  ink: string;
  glow: string;
};

const PALETTES: Record<WorkspaceArtVariant, Palette> = {
  dashboard: { from: "#0B2037", to: "#103A47", accent: "#5EEAD4", accentSoft: "#B7F7EA", ink: "#071827", glow: "#3B82F6" },
  organization: { from: "#102A43", to: "#244A70", accent: "#8FB8FF", accentSoft: "#D6E5FF", ink: "#081B2E", glow: "#38BDF8" },
  employees: { from: "#14263F", to: "#3B3265", accent: "#C4B5FD", accentSoft: "#E9E2FF", ink: "#0B1830", glow: "#818CF8" },
  inventory: { from: "#0D2C3B", to: "#155C60", accent: "#7DD3C0", accentSoft: "#CFF7ED", ink: "#061C26", glow: "#2DD4BF" },
  receiving: { from: "#16304A", to: "#1D5A70", accent: "#7DD3FC", accentSoft: "#D6F1FF", ink: "#081D2D", glow: "#38BDF8" },
  distribution: { from: "#16244A", to: "#334A8B", accent: "#A5B4FC", accentSoft: "#E0E7FF", ink: "#0A1633", glow: "#6366F1" },
  returns: { from: "#382641", to: "#6D3D55", accent: "#F0AFC1", accentSoft: "#FCE4EB", ink: "#241328", glow: "#FB7185" },
  vendors: { from: "#153141", to: "#2C5A5A", accent: "#A7E8D0", accentSoft: "#DDF8EC", ink: "#08212B", glow: "#34D399" },
  history: { from: "#132A3A", to: "#24506A", accent: "#93C5FD", accentSoft: "#DCEBFF", ink: "#071D2B", glow: "#60A5FA" },
  stocktake: { from: "#1A2D3D", to: "#2C4A5B", accent: "#F7C978", accentSoft: "#FFEBC6", ink: "#0D1B26", glow: "#F59E0B" },
  reports: { from: "#112C3B", to: "#174F57", accent: "#5EEAD4", accentSoft: "#C9F5EC", ink: "#061C24", glow: "#14B8A6" },
  approvals: { from: "#3A2A1B", to: "#6B4A25", accent: "#F7C978", accentSoft: "#FFEFD0", ink: "#241809", glow: "#F59E0B" },
  access: { from: "#182449", to: "#36306B", accent: "#C4B5FD", accentSoft: "#E8E2FF", ink: "#0B1330", glow: "#8B5CF6" },
  audit: { from: "#122A3A", to: "#274B66", accent: "#B6D8F8", accentSoft: "#E3F1FF", ink: "#071B27", glow: "#60A5FA" },
  backup: { from: "#0F2E36", to: "#175A5A", accent: "#8FE3D2", accentSoft: "#D5F6EF", ink: "#061F24", glow: "#2DD4BF" },
};

function DashboardGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="58" y="56" width="182" height="126" rx="14" fill={p.ink} opacity="0.72" />
      <rect x="70" y="68" width="72" height="7" rx="3.5" fill={p.accentSoft} opacity="0.72" />
      <rect x="70" y="86" width="158" height="68" rx="9" fill={p.accentSoft} opacity="0.12" />
      <path d="M84 140l24-25 22 16 27-34 25 21 22-29 24 24" stroke={p.accent} strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="84" cy="140" r="4" fill={p.glow} />
      <circle cx="157" cy="97" r="4" fill={p.glow} />
      <rect x="254" y="56" width="104" height="58" rx="12" fill={p.accentSoft} opacity="0.92" />
      <rect x="268" y="72" width="34" height="5" rx="2.5" fill={p.ink} opacity="0.45" />
      <rect x="268" y="86" width="62" height="14" rx="7" fill={p.ink} opacity="0.12" />
      <rect x="254" y="124" width="104" height="58" rx="12" fill={p.ink} opacity="0.66" />
      <circle cx="282" cy="153" r="16" fill={p.accent} opacity="0.2" />
      <path d="M276 153l4 4 9-10" stroke={p.accent} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="308" y="144" width="36" height="5" rx="2.5" fill={p.accentSoft} opacity="0.55" />
    </>
  );
}

function OrganizationGlyph({ p }: { p: Palette }) {
  return (
    <>
      <path d="M66 158h182" stroke={p.accentSoft} strokeWidth="3" opacity="0.4" />
      <rect x="82" y="80" width="62" height="78" rx="8" fill={p.ink} opacity="0.68" />
      <rect x="156" y="54" width="74" height="104" rx="8" fill={p.accentSoft} opacity="0.9" />
      <rect x="242" y="92" width="58" height="66" rx="8" fill={p.ink} opacity="0.55" />
      {[0, 1, 2].map((r) =>
        [0, 1].map((c) => (
          <rect key={`${r}-${c}`} x={92 + c * 22} y={94 + r * 18} width="13" height="10" rx="2" fill={p.accent} opacity={0.3 + c * 0.18} />
        ))
      )}
      {[0, 1, 2].map((r) =>
        [0, 1].map((c) => (
          <rect key={`${r}-${c}`} x={168 + c * 25} y={68 + r * 19} width="15" height="11" rx="2" fill={p.ink} opacity={0.22 + c * 0.12} />
        ))
      )}
      <circle cx="271" cy="114" r="10" fill={p.accent} opacity="0.36" />
      <path d="M256 138h30" stroke={p.accentSoft} strokeWidth="4" opacity="0.5" strokeLinecap="round" />
    </>
  );
}

function PeopleGlyph({ p }: { p: Palette }) {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(${64 + i * 78} ${58 + (i === 1 ? -12 : 0)})`}>
          <rect width="64" height="104" rx="14" fill={i === 1 ? p.accentSoft : p.ink} opacity={i === 1 ? 0.94 : 0.66} />
          <circle cx="32" cy="35" r="13" fill={i === 1 ? p.ink : p.accent} opacity={i === 1 ? 0.45 : 0.55} />
          <path d="M13 78c2-14 9-21 19-21s17 7 19 21" fill={i === 1 ? p.ink : p.accent} opacity={i === 1 ? 0.25 : 0.32} />
          <rect x="17" y="86" width="30" height="4" rx="2" fill={i === 1 ? p.ink : p.accentSoft} opacity="0.42" />
        </g>
      ))}
      <path d="M88 172h150" stroke={p.accent} strokeWidth="3" opacity="0.35" strokeLinecap="round" />
    </>
  );
}

function BoxGlyph({ p }: { p: Palette }) {
  return (
    <>
      <g transform="translate(76 62)">
        <path d="M48 0l46 24v58L48 106 2 82V24z" fill={p.ink} opacity="0.62" />
        <path d="M48 0l46 24-46 24L2 24z" fill={p.accentSoft} opacity="0.88" />
        <path d="M48 48v58L2 82V24z" fill={p.accent} opacity="0.2" />
        <path d="M48 48v58l46-24V24z" fill={p.glow} opacity="0.16" />
      </g>
      <g transform="translate(206 88)">
        <path d="M38 0l38 19v48L38 86 0 67V19z" fill={p.ink} opacity="0.52" />
        <path d="M38 0l38 19-38 19L0 19z" fill={p.accent} opacity="0.68" />
        <path d="M38 38v48L0 67V19z" fill={p.accentSoft} opacity="0.14" />
      </g>
      <circle cx="288" cy="152" r="15" fill={p.accent} opacity="0.22" />
      <path d="M282 152l4 4 9-10" stroke={p.accent} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

function ReceiptGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="86" y="52" width="150" height="124" rx="12" fill={p.accentSoft} opacity="0.94" />
      <rect x="102" y="70" width="64" height="7" rx="3.5" fill={p.ink} opacity="0.42" />
      <rect x="102" y="88" width="118" height="5" rx="2.5" fill={p.ink} opacity="0.18" />
      <rect x="102" y="102" width="96" height="5" rx="2.5" fill={p.ink} opacity="0.16" />
      <rect x="102" y="116" width="112" height="5" rx="2.5" fill={p.ink} opacity="0.16" />
      <path d="M102 150h118" stroke={p.ink} strokeWidth="2" opacity="0.22" />
      <rect x="212" y="142" width="62" height="30" rx="8" fill={p.accent} opacity="0.34" />
      <path d="M226 157l7 7 16-17" stroke={p.accentSoft} strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

function DistributionGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="60" y="70" width="112" height="94" rx="12" fill={p.ink} opacity="0.62" />
      <path d="M82 98h68M82 116h46M82 134h58" stroke={p.accentSoft} strokeWidth="5" strokeLinecap="round" opacity="0.55" />
      <path d="M186 118h74" stroke={p.accent} strokeWidth="5" strokeLinecap="round" />
      <path d="M246 103l17 15-17 15" stroke={p.accent} strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="272" y="84" width="54" height="70" rx="12" fill={p.accentSoft} opacity="0.9" />
      <circle cx="299" cy="108" r="10" fill={p.ink} opacity="0.4" />
      <path d="M282 137c3-10 9-15 17-15s14 5 17 15" fill={p.ink} opacity="0.24" />
    </>
  );
}

function ReturnsGlyph({ p }: { p: Palette }) {
  return (
    <>
      <path d="M106 88a54 54 0 1 1 8 66" stroke={p.accentSoft} strokeWidth="9" fill="none" strokeLinecap="round" opacity="0.82" />
      <path d="M96 128l17 27 25-12" stroke={p.accent} strokeWidth="8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="204" y="62" width="112" height="112" rx="16" fill={p.ink} opacity="0.58" />
      <path d="M226 92h68M226 110h52M226 128h62" stroke={p.accentSoft} strokeWidth="5" strokeLinecap="round" opacity="0.48" />
      <circle cx="284" cy="151" r="12" fill={p.accent} opacity="0.34" />
    </>
  );
}

function VendorGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="66" y="84" width="186" height="90" rx="12" fill={p.ink} opacity="0.64" />
      <path d="M88 84V62h142v22" stroke={p.accentSoft} strokeWidth="5" fill="none" opacity="0.6" />
      <rect x="92" y="100" width="54" height="58" rx="8" fill={p.accent} opacity="0.28" />
      <rect x="160" y="100" width="78" height="12" rx="6" fill={p.accentSoft} opacity="0.62" />
      <rect x="160" y="122" width="58" height="8" rx="4" fill={p.accentSoft} opacity="0.32" />
      <rect x="160" y="138" width="70" height="8" rx="4" fill={p.accentSoft} opacity="0.22" />
      <circle cx="282" cy="130" r="18" fill={p.accentSoft} opacity="0.9" />
      <path d="M274 130h16M282 122v16" stroke={p.ink} strokeWidth="3" strokeLinecap="round" opacity="0.5" />
    </>
  );
}

function HistoryGlyph({ p }: { p: Palette }) {
  return (
    <>
      <path d="M76 158c42-4 48-64 88-64s42 60 84 54 40-58 74-58" stroke={p.accent} strokeWidth="5" fill="none" strokeLinecap="round" opacity="0.72" />
      {[
        [76, 158], [164, 94], [248, 148], [322, 90],
      ].map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r="13" fill={p.accentSoft} opacity="0.94" />
          <circle cx={x} cy={y} r="5" fill={p.ink} opacity="0.55" />
        </g>
      ))}
      <path d="M70 62h82M70 78h58" stroke={p.accentSoft} strokeWidth="5" strokeLinecap="round" opacity="0.32" />
    </>
  );
}

function StocktakeGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="74" y="62" width="182" height="114" rx="14" fill={p.accentSoft} opacity="0.94" />
      <rect x="90" y="80" width="150" height="10" rx="5" fill={p.ink} opacity="0.36" />
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(90 ${104 + i * 22})`}>
          <rect width="120" height="8" rx="4" fill={p.ink} opacity="0.2" />
          <rect x="132" width="18" height="8" rx="4" fill={p.glow} opacity="0.55" />
        </g>
      ))}
      <circle cx="278" cy="144" r="30" fill={p.ink} opacity="0.62" />
      <path d="M266 144l9 9 18-20" stroke={p.accentSoft} strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

function ReportGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="68" y="56" width="210" height="122" rx="14" fill={p.ink} opacity="0.66" />
      <path d="M88 158h168M88 158V78" stroke={p.accentSoft} strokeWidth="3" opacity="0.42" />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={104 + i * 38} y={138 - [20, 48, 32, 64][i]} width="22" height={[20, 48, 32, 64][i]} rx="6" fill={i === 3 ? p.accent : p.accentSoft} opacity={i === 3 ? 0.92 : 0.28} />
      ))}
      <path d="M104 100l38-18 38 12 38-28" stroke={p.glow} strokeWidth="3" fill="none" opacity="0.72" strokeLinecap="round" />
    </>
  );
}

function ApprovalGlyph({ p }: { p: Palette }) {
  return (
    <>
      <rect x="82" y="58" width="172" height="118" rx="14" fill={p.accentSoft} opacity="0.94" />
      <rect x="102" y="78" width="86" height="8" rx="4" fill={p.ink} opacity="0.4" />
      <rect x="102" y="98" width="128" height="6" rx="3" fill={p.ink} opacity="0.18" />
      <rect x="102" y="114" width="104" height="6" rx="3" fill={p.ink} opacity="0.18" />
      <circle cx="278" cy="144" r="27" fill={p.accent} opacity="0.3" />
      <path d="M266 144l9 9 17-20" stroke={p.accentSoft} strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

function AccessGlyph({ p }: { p: Palette }) {
  return (
    <>
      <path d="M132 84V66a38 38 0 0 1 76 0v18" stroke={p.accentSoft} strokeWidth="7" fill="none" strokeLinecap="round" opacity="0.72" />
      <rect x="108" y="84" width="124" height="92" rx="16" fill={p.ink} opacity="0.68" />
      <circle cx="170" cy="126" r="11" fill={p.accent} />
      <path d="M170 134v16" stroke={p.accentSoft} strokeWidth="5" strokeLinecap="round" />
      <rect x="250" y="102" width="58" height="18" rx="9" fill={p.accentSoft} opacity="0.86" />
      <rect x="250" y="134" width="58" height="18" rx="9" fill={p.accent} opacity="0.32" />
    </>
  );
}

function AuditGlyph({ p }: { p: Palette }) {
  return (
    <>
      <path d="M78 64h182v120H78z" fill={p.accentSoft} opacity="0.92" />
      <path d="M78 92h182M78 122h182M78 152h182" stroke={p.ink} strokeWidth="2" opacity="0.16" />
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <circle cx={102} cy={108 + i * 30} r="8" fill={i === 0 ? p.glow : p.accent} opacity="0.72" />
          <rect x={122} y={104 + i * 30} width={i === 1 ? 88 : 118} height="7" rx="3.5" fill={p.ink} opacity="0.28" />
        </g>
      ))}
      <circle cx="286" cy="70" r="18" fill={p.ink} opacity="0.62" />
      <path d="M280 70h12M286 64v12" stroke={p.accentSoft} strokeWidth="3" strokeLinecap="round" />
    </>
  );
}

function BackupGlyph({ p }: { p: Palette }) {
  return (
    <>
      <ellipse cx="170" cy="74" rx="86" ry="24" fill={p.accentSoft} opacity="0.9" />
      <path d="M84 74v84c0 13 38 24 86 24s86-11 86-24V74" fill={p.ink} opacity="0.58" />
      <ellipse cx="170" cy="158" rx="86" ry="24" fill={p.accent} opacity="0.22" />
      <ellipse cx="170" cy="74" rx="60" ry="15" fill={p.glow} opacity="0.22" />
      <path d="M170 106v56M148 132h44" stroke={p.accentSoft} strokeWidth="7" strokeLinecap="round" />
      <circle cx="288" cy="92" r="18" fill={p.accentSoft} opacity="0.82" />
      <path d="M282 92l5 5 10-12" stroke={p.ink} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

const GLYPHS: Record<WorkspaceArtVariant, (props: { p: Palette }) => ReactNode> = {
  dashboard: DashboardGlyph,
  organization: OrganizationGlyph,
  employees: PeopleGlyph,
  inventory: BoxGlyph,
  receiving: ReceiptGlyph,
  distribution: DistributionGlyph,
  returns: ReturnsGlyph,
  vendors: VendorGlyph,
  history: HistoryGlyph,
  stocktake: StocktakeGlyph,
  reports: ReportGlyph,
  approvals: ApprovalGlyph,
  access: AccessGlyph,
  audit: AuditGlyph,
  backup: BackupGlyph,
};

/** Locally drawn, module-specific hero artwork. No external images or dependencies. */
export function WorkspaceArtwork({
  variant,
  className = "h-full w-full",
}: {
  variant: WorkspaceArtVariant;
  className?: string;
}) {
  const rawId = useId().replace(/:/g, "");
  const bg = `ws-bg-${rawId}`;
  const glow = `ws-glow-${rawId}`;
  const p = PALETTES[variant];
  const Glyph = GLYPHS[variant];
  return (
    <svg viewBox="0 0 380 240" className={className} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={bg} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={p.from} />
          <stop offset="100%" stopColor={p.to} />
        </linearGradient>
        <radialGradient id={glow} cx="68%" cy="22%" r="58%">
          <stop offset="0%" stopColor={p.glow} stopOpacity="0.4" />
          <stop offset="100%" stopColor={p.glow} stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="380" height="240" rx="20" fill={`url(#${bg})`} />
      <circle cx="286" cy="52" r="118" fill={`url(#${glow})`} />
      <g stroke={p.accentSoft} strokeWidth="0.7" opacity="0.13">
        {Array.from({ length: 8 }, (_, i) => <path key={`v-${i}`} d={`M${28 + i * 46} 0v240`} />)}
        {Array.from({ length: 6 }, (_, i) => <path key={`h-${i}`} d={`M0 ${28 + i * 42}h380`} />)}
      </g>
      <Glyph p={p} />
    </svg>
  );
}

/** Lightweight abstract illustration for empty states. */
export function EmptyIllustration({
  tone = "blue",
  className = "h-16 w-16",
}: {
  tone?: "blue" | "amber" | "rose" | "emerald" | "violet";
  className?: string;
}) {
  const id = `empty-${useId().replace(/:/g, "")}`;
  const colors: Record<typeof tone, [string, string, string]> = {
    blue: ["#E8F1FF", "#8FB8F8", "#1D4ED8"],
    amber: ["#FFF3DC", "#F5C878", "#B45309"],
    rose: ["#FFEAF0", "#F7A8BC", "#BE123C"],
    emerald: ["#E4F8EF", "#8ED9B7", "#047857"],
    violet: ["#EEE9FF", "#BBAEF7", "#5B21B6"],
  };
  const [wash, mid, deep] = colors[tone];
  return (
    <svg viewBox="0 0 96 96" className={className} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={wash} />
          <stop offset="100%" stopColor={mid} />
        </linearGradient>
      </defs>
      <circle cx="48" cy="48" r="42" fill={`url(#${id})`} opacity="0.78" />
      <rect x="24" y="35" width="48" height="37" rx="9" fill="#FFFFFF" opacity="0.94" />
      <path d="M32 47h32M32 56h22" stroke={deep} strokeWidth="3" strokeLinecap="round" opacity="0.42" />
      <circle cx="61" cy="65" r="9" fill={deep} opacity="0.15" />
      <path d="M55 65h12M61 59v12" stroke={deep} strokeWidth="2.6" strokeLinecap="round" opacity="0.58" />
    </svg>
  );
}

/**
 * Shared editorial header used by every redesigned workspace. It is intentionally
 * compact enough for operational pages and rich enough to establish identity.
 */
export function ModuleHero({
  eyebrow,
  title,
  description,
  artVariant = "dashboard",
  art,
  tags = [],
  actions,
  tone = "navy",
  className = "",
}: {
  eyebrow: string;
  title: string;
  description: string;
  artVariant?: WorkspaceArtVariant;
  art?: ReactNode;
  tags?: string[];
  actions?: ReactNode;
  tone?: "navy" | "blue" | "teal" | "violet" | "amber" | "rose";
  className?: string;
}) {
  return (
    <section className={`rc-module-hero ${className}`} data-tone={tone}>
      <div className="rc-module-hero-copy">
        <p className="rc-module-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="rc-module-lede">{description}</p>
        {tags.length > 0 && (
          <div className="rc-module-tags">
            {tags.map((tag) => <span key={tag}>{tag}</span>)}
          </div>
        )}
        {actions && <div className="rc-module-actions">{actions}</div>}
      </div>
      <div className="rc-module-hero-art" aria-hidden="true">
        {art ?? <WorkspaceArtwork variant={artVariant} />}
      </div>
    </section>
  );
}
