"use client";

import { useEffect, useRef } from "react";
import { suggestAssetCodes } from "../../lib/org-rules";

/**
 * One Asset Code box per item. Typing the first code suggests the next ones
 * (LAP-0001 → LAP-0002…); any box can be edited, and an edited box is no
 * longer overwritten by suggestions. Duplicates are flagged under the box.
 */
export default function AssetCodeBoxes({ count, codes, onChange, usedCodes, inputCls }: {
  count: number;
  /** The app's input style (passed in to avoid an import cycle). */
  inputCls: string;
  codes: string[];
  onChange: (codes: string[]) => void;
  /** Codes already in the register (any case), for instant duplicate messages. */
  usedCodes: string[];
}) {
  const edited = useRef<boolean[]>([]);
  const used = new Set(usedCodes.map((c) => c.trim().toLowerCase()).filter(Boolean));

  // Keep exactly one box per item when the quantity changes.
  useEffect(() => {
    if (codes.length === count) return;
    const suggested = suggestAssetCodes(codes[0] ?? "", count);
    onChange(Array.from({ length: count }, (_, i) => (i < codes.length && (i === 0 || edited.current[i]) ? codes[i] : suggested[i] ?? "")));
    edited.current = edited.current.slice(0, count);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the item count drives resizing
  }, [count]);

  function set(i: number, value: string) {
    if (i === 0) {
      const suggested = suggestAssetCodes(value, count);
      onChange(codes.map((c, j) => (j === 0 ? value : edited.current[j] ? c : suggested[j] ?? "")));
      return;
    }
    edited.current[i] = true;
    onChange(codes.map((c, j) => (j === i ? value : c)));
  }

  function problem(i: number): string {
    const c = (codes[i] ?? "").trim().toLowerCase();
    if (!c) return "";
    if (used.has(c)) return "This code is already used by another asset.";
    if (codes.some((x, j) => j !== i && x.trim().toLowerCase() === c)) return "This code is entered twice.";
    return "";
  }

  return (
    <div className={count > 1 ? "grid max-h-72 gap-3 overflow-y-auto pr-1 sm:grid-cols-2" : "max-w-md"}>
      {Array.from({ length: count }, (_, i) => {
        const err = problem(i);
        const id = `asset-code-${i}`;
        return (
          <div key={i}>
            <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-700">{count > 1 ? `Asset Code ${i + 1} *` : "Asset Code *"}</label>
            <input
              id={id}
              required
              maxLength={80}
              autoComplete="off"
              aria-invalid={Boolean(err)}
              aria-describedby={err ? `${id}-error` : undefined}
              className={`${inputCls} ${err ? "rc-input-invalid" : ""}`}
              placeholder={i === 0 ? "e.g. LAP-0001" : ""}
              value={codes[i] ?? ""}
              onChange={(e) => set(i, e.target.value)}
            />
            {err && <p id={`${id}-error`} role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">{err}</p>}
          </div>
        );
      })}
    </div>
  );
}
