"use client";

import React from "react";
import { X, Cpu, Server, ShieldCheck, Layers } from "lucide-react";
import { SystemCapabilitiesResponse } from "@/lib/types";

interface HostingAndEnginesModalProps {
  isOpen: boolean;
  capabilities: SystemCapabilitiesResponse | null;
  onClose: () => void;
}

export const HostingAndEnginesModal: React.FC<HostingAndEnginesModalProps> = ({
  isOpen,
  capabilities,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-700 bg-studio-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-bold text-white">
                Soundbirdy V1 — Engine Hardware Specs & Free/Self-Hosting Guide
              </h2>
              <p className="text-xs text-slate-400">
                100% Open-Source Models · Zero User Database · Zero Paid AI APIs
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs text-slate-300">
          {/* Architectural Guarantee */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
              <div className="flex items-center gap-2 font-semibold text-emerald-300">
                <ShieldCheck className="h-4 w-4" />
                Zero Accounts or DB
              </div>
              <p className="mt-1 text-slate-300">
                No PostgreSQL, MySQL, sign-up, or billing. Projects live in browser IndexedDB with `.json` export/import.
              </p>
            </div>
            <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3.5">
              <div className="flex items-center gap-2 font-semibold text-cyan-300">
                <Cpu className="h-4 w-4" />
                Replaceable AI Engines
              </div>
              <p className="mt-1 text-slate-300">
                Runs out-of-the-box on 2-vCPU hosts via STFT Wiener HPSS + REPET-SIM, and upgrades automatically to Demucs / BS-RoFormer + Faster-Whisper on GPU servers.
              </p>
            </div>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <Layers className="h-4 w-4" />
                Auto-Purging Temp Files
              </div>
              <p className="mt-1 text-slate-300">
                Uploads & stems are stored ephemerally and automatically purged after{" "}
                <strong>{Math.round((capabilities?.retention_seconds || 3600) / 60)} minutes</strong>.
              </p>
            </div>
          </div>

          {/* Live Component Hardware Table */}
          <div>
            <h3 className="mb-2.5 text-sm font-semibold text-white">
              Active Processing Pipeline & Hardware Requirements
            </h3>
            <div className="space-y-2.5">
              {(capabilities?.components || []).map((comp, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-800 bg-studio-950/90 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-white">{comp.component}</span>
                    <span className="rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
                      Active: {comp.active_provider}
                    </span>
                  </div>
                  <div className="mt-2 grid gap-2 text-[11px] sm:grid-cols-3">
                    <div>
                      <span className="text-slate-500">Minimum CPU / RAM:</span>
                      <div className="font-medium text-slate-200">{comp.min_cpu_ram}</div>
                    </div>
                    <div>
                      <span className="text-slate-500">Recommended GPU (Neural Tier):</span>
                      <div className="font-medium text-slate-200">{comp.recommended_gpu}</div>
                    </div>
                    <div>
                      <span className="text-slate-500">Open-Source License:</span>
                      <div className="font-medium text-emerald-300">{comp.license}</div>
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-400">{comp.notes}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Ready-to-Deploy Hosting Blueprint */}
          <div className="rounded-xl border border-slate-800 bg-studio-950 p-4">
            <h3 className="text-sm font-semibold text-white">
              Ready-to-Host Deployment Options (Included in Repository)
            </h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-slate-300">
              <li>
                <strong>Option A — Cheapest Single-Server / VPS (`docker compose up -d`):</strong>{" "}
                Runs both Next.js frontend and FastAPI CPU engine in ~2 GB RAM ($0 on Oracle Cloud Free Tier ARM/AMD, or $4–$6/mo Hetzner/DigitalOcean).
              </li>
              <li>
                <strong>Option B — Split Free Frontend + Processing Worker:</strong> Deploy{" "}
                <code>frontend/</code> on Vercel Free Plan (set{" "}
                <code>BACKEND_INTERNAL_URL=https://your-engine.example.com</code>) and deploy{" "}
                <code>backend/</code> on Hugging Face Spaces (16 GB RAM free CPU tier!), Railway, Render, or Fly.io.
              </li>
              <li>
                <strong>Option C — Full Neural GPU Studio (`docker compose --profile gpu up -d`):</strong>{" "}
                Enables Meta <strong>HTDemucs / BS-RoFormer</strong> +{" "}
                <strong>Faster-Whisper</strong> on any NVIDIA GPU host (RunPod, Modal, AWS g4dn.xlarge, or home RTX PC).
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
