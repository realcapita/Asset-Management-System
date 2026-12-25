"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Boxes, Eye, EyeOff, Loader2, Lock } from "lucide-react";
import { btnPrimary, inputCls, normalizeDb } from "./InventoryManagement";
import type { Db } from "./InventoryManagement";

export type Session = { id: string; name: string; role: string };
export type Initial = { state: Db; version: number };

type Phase =
  | { kind: "loading" }
  | { kind: "setup" }
  | { kind: "login" }
  | { kind: "password-change"; session: Session }
  | { kind: "ready"; session: Session; initial: Initial }
  | { kind: "error"; message: string };

type ApiResult = { ok: boolean; data: Record<string, unknown> };

async function post(url: string, body?: unknown): Promise<ApiResult> {
  const res = await fetch(url, body === undefined
    ? { method: "POST" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data: data as Record<string, unknown> };
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-semibold text-slate-700">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

function PasswordField({
  id, label, value, onChange, autoComplete, hint, required = true,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  hint?: string;
  required?: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <Field id={id} label={label} hint={hint}>
      <div className="relative">
        <input
          id={id}
          className={`${inputCls} pr-11`}
          type={revealed ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-describedby={hint ? `${id}-hint` : undefined}
          required={required}
          minLength={required ? 8 : undefined}
        />
        <button
          type="button"
          className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
          aria-label="Show or hide password"
          aria-pressed={revealed}
          onClick={() => setRevealed((v) => !v)}
        >
          {revealed ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
    </Field>
  );
}

export default function AuthGate({ children }: { children: (session: Session, initial: Initial, logout: () => void) => ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState({ companyName: "", fullName: "", username: "", email: "" });
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [changeConfirm, setChangeConfirm] = useState("");

  const load = useCallback(async () => {
    try {
      const s = await (await fetch("/api/auth/session", { cache: "no-store" })).json() as {
        user?: Session | null;
        setupNeeded?: boolean;
        passwordChangeRequired?: boolean;
      };
      if (s.setupNeeded) {
        setPhase({ kind: "setup" });
        return;
      }
      if (s.user && s.passwordChangeRequired) {
        setPhase({ kind: "password-change", session: s.user });
        return;
      }
      if (!s.user) {
        setPhase({ kind: "login" });
        return;
      }
      const res = await fetch("/api/db", { cache: "no-store" });
      if (!res.ok) {
        setPhase({ kind: "error", message: "Could not load data from the server." });
        return;
      }
      const d = await res.json();
      const state = normalizeDb(d.state);
      if (!state) {
        setPhase({ kind: "error", message: "Saved data is invalid." });
        return;
      }
      setPhase({ kind: "ready", session: s.user, initial: { state, version: d.version } });
    } catch {
      setPhase({ kind: "error", message: "The server is not reachable. Check your connection and try again." });
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function submitSetup(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (setupPassword.length < 8) return setError("Password must be at least 8 characters.");
    if (setupPassword !== setupConfirm) return setError("The two passwords do not match.");
    setBusy(true);
    const r = await post("/api/auth/setup", { ...setup, password: setupPassword, setupCode });
    setBusy(false);
    if (!r.ok) return setError(String(r.data.error ?? "Setup failed."));
    setSetupCode("");
    setSetupPassword("");
    setSetupConfirm("");
    await load();
  }

  async function submitLogin(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const r = await post("/api/auth/login", { identifier: identifier, password: loginPassword });
    setBusy(false);
    if (!r.ok) return setError(String(r.data.error ?? "Sign in failed."));
    setLoginPassword("");
    const user = r.data.user as Session | undefined;
    if (r.data.passwordChangeRequired === true && user) {
      setPhase({ kind: "password-change", session: user });
      return;
    }
    await load();
  }

  async function submitPasswordChange(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (newPassword.length < 8) return setError("Password must be at least 8 characters.");
    if (newPassword !== changeConfirm) return setError("The two passwords do not match.");
    setBusy(true);
    const r = await post("/api/auth/password-change", { currentPassword, newPassword });
    setBusy(false);
    if (!r.ok) return setError(String(r.data.error ?? "Could not change the password."));
    setCurrentPassword("");
    setNewPassword("");
    setChangeConfirm("");
    setPhase({ kind: "loading" });
    await load();
  }

  const logout = useCallback(async () => {
    await post("/api/auth/logout");
    setPhase({ kind: "loading" });
    await load();
  }, [load]);

  if (phase.kind === "ready") return <div key={phase.session.id}>{children(phase.session, phase.initial, () => void logout())}</div>;

  return (
    <div className="rc-auth flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="rc-auth-card w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="rc-brand-mark flex h-11 w-11 items-center justify-center rounded-xl bg-[#2563EB] text-white"><Boxes size={24} /></div>
          <div>
            <p className="text-lg font-bold tracking-tight text-slate-900">REAL CAPITA</p>
            <p className="text-[11px] font-semibold tracking-[0.16em] text-slate-500">PRODUCT INVENTORY &amp; DISTRIBUTION</p>
          </div>
        </div>

        {phase.kind === "loading" && (
          <div className="rc-loading flex items-center gap-2 py-10 text-sm text-slate-500"><Loader2 size={18} className="animate-spin" /> Loading...</div>
        )}

        {phase.kind === "error" && (
          <div className="space-y-4">
            <p role="alert" className="rounded-lg bg-[#FEF2F2] p-3 text-sm text-[#DC2626]">{phase.message}</p>
            <button className={btnPrimary} onClick={() => { setPhase({ kind: "loading" }); void load(); }}>Try again</button>
          </div>
        )}

        {phase.kind === "setup" && (
          <form onSubmit={submitSetup} className="space-y-4" noValidate>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Set up your company</h1>
              <p className="mt-1 text-sm text-slate-500">Create the Super Admin account and start with an empty workspace.</p>
            </div>
            <Field id="setup-companyName" label="Company name">
              <input id="setup-companyName" className={inputCls} value={setup.companyName} onChange={(e) => setSetup({ ...setup, companyName: e.target.value })} autoComplete="organization" required />
            </Field>
            <Field id="setup-fullName" label="Administrator full name">
              <input id="setup-fullName" className={inputCls} value={setup.fullName} onChange={(e) => setSetup({ ...setup, fullName: e.target.value })} autoComplete="name" required />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="setup-username" label="Username" hint="3–32 letters, numbers, dot, dash or underscore.">
                <input id="setup-username" className={inputCls} value={setup.username} onChange={(e) => setSetup({ ...setup, username: e.target.value })} autoComplete="username" required />
              </Field>
              <Field id="setup-email" label="Email address">
                <input id="setup-email" type="email" className={inputCls} value={setup.email} onChange={(e) => setSetup({ ...setup, email: e.target.value })} autoComplete="email" required />
              </Field>
            </div>
            <PasswordField id="setup-password" label="Password" value={setupPassword} onChange={setSetupPassword} autoComplete="new-password" hint="At least 8 characters." />
            <PasswordField id="setup-confirm" label="Confirm password" value={setupConfirm} onChange={setSetupConfirm} autoComplete="new-password" />
            <PasswordField id="setup-code" label="Setup code" value={setupCode} onChange={setSetupCode} autoComplete="off" hint="The one-time code from the server's .env file (SETUP_CODE)." />
            {error && <p role="alert" className="text-sm font-medium text-[#EF4444]">{error}</p>}
            <button className={`${btnPrimary} w-full`} type="submit" disabled={busy}><Lock size={16} /> {busy ? "Creating..." : "Create administrator"}</button>
          </form>
        )}

        {phase.kind === "login" && (
          <form onSubmit={submitLogin} className="space-y-4" noValidate>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Sign in</h1>
              <p className="mt-1 text-sm text-slate-500">Use the username or email address assigned to your account.</p>
            </div>
            <Field id="login-identifier" label="Username or email">
              <input id="login-identifier" className={inputCls} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" required autoFocus />
            </Field>
            <PasswordField id="login-password" label="Password" value={loginPassword} onChange={setLoginPassword} autoComplete="current-password" />
            {error && <p role="alert" className="text-sm font-medium text-[#EF4444]">{error}</p>}
            <button className={`${btnPrimary} w-full`} type="submit" disabled={busy}><Lock size={16} /> {busy ? "Signing in..." : "Sign in"}</button>
          </form>
        )}

        {phase.kind === "password-change" && (
          <form onSubmit={submitPasswordChange} className="space-y-4" noValidate>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Set your password</h1>
              <p className="mt-1 text-sm text-slate-500">Signed in as {phase.session.name}. Choose a permanent password to continue.</p>
            </div>
            <PasswordField id="change-current" label="Current password" value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" />
            <PasswordField id="change-password" label="New password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" hint="At least 8 characters." />
            <PasswordField id="change-confirm" label="Confirm new password" value={changeConfirm} onChange={setChangeConfirm} autoComplete="new-password" />
            {error && <p role="alert" className="text-sm font-medium text-[#EF4444]">{error}</p>}
            <button className={`${btnPrimary} w-full`} type="submit" disabled={busy}><Lock size={16} /> {busy ? "Saving..." : "Save password"}</button>
            <button type="button" className="w-full text-sm font-semibold text-slate-600 hover:text-slate-900" onClick={() => void logout()}>Sign out</button>
          </form>
        )}
      </div>
    </div>
  );
}
