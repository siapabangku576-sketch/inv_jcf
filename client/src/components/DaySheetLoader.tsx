import React, { useEffect, useState } from 'react';

interface DaySheetLoaderProps {
  /** User's display name shown subtly during post-login preparation */
  userName?: string | null;
  /** Duration of the smooth 0 -> 100% loading bar animation in milliseconds */
  durationMs?: number;
  /** If true, stays active until unmounted (used during initial session bootstrap) */
  indeterminate?: boolean;
  /** Called after the progress bar reaches 100% and fade-out completes */
  onComplete?: () => void;
}

const LOADING_STAGES = [
  { threshold: 0, text: 'Memverifikasi kredensial & hak akses' },
  { threshold: 35, text: 'Menyiapkan ruang kerja CheeseOps WMS' },
  { threshold: 70, text: 'Menyinkronkan stok & transaksi realtime' },
  { threshold: 96, text: 'Ruang kerja siap digunakan' },
];

function getStageText(progress: number): string {
  for (let i = LOADING_STAGES.length - 1; i >= 0; i--) {
    if (progress >= LOADING_STAGES[i].threshold) {
      return LOADING_STAGES[i].text;
    }
  }
  return LOADING_STAGES[0].text;
}

export function DaySheetLoader({
  userName,
  durationMs = 1650,
  indeterminate = false,
  onComplete,
}: DaySheetLoaderProps) {
  const [progress, setProgress] = useState(indeterminate ? 18 : 0);
  const [dotCount, setDotCount] = useState(1);
  const [fadingOut, setFadingOut] = useState(false);

  // Subtle animated dots for "Loading..."
  useEffect(() => {
    const dotInterval = window.setInterval(() => {
      setDotCount((d) => (d >= 3 ? 1 : d + 1));
    }, 340);
    return () => window.clearInterval(dotInterval);
  }, []);

  // Silky 60fps progress curve (ease-out with realistic checkpoint cadence)
  useEffect(() => {
    if (indeterminate) {
      const id = window.setInterval(() => {
        setProgress((prev) => (prev >= 88 ? 88 : Math.min(88, prev + (90 - prev) * 0.14)));
      }, 120);
      return () => window.clearInterval(id);
    }

    let rafId = 0;
    let doneTimer: number | null = null;
    const start = performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(elapsed / durationMs, 1);
      // Cubic ease-out for crisp start and smooth finish at 100%
      const eased = 1 - Math.pow(1 - t, 2.6);
      const nextVal = Math.round(eased * 100);
      setProgress(nextVal);

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setProgress(100);
        doneTimer = window.setTimeout(() => {
          setFadingOut(true);
          window.setTimeout(() => {
            onComplete?.();
          }, 260);
        }, 160);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      if (doneTimer !== null) window.clearTimeout(doneTimer);
    };
  }, [durationMs, indeterminate, onComplete]);

  const dots = '.'.repeat(dotCount);
  const stageText = getStageText(progress);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Memuat sistem DaySheet CheeseOps"
      className={`fixed inset-0 z-[120] flex flex-col items-center justify-center bg-[#FAF7F2] px-6 transition-opacity duration-250 ${
        fadingOut ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
      style={{
        backgroundImage:
          'radial-gradient(#DDD4C7 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
    >
      <div className="flex w-full max-w-[380px] flex-col items-center rounded-2xl border border-[#DDD4C7] bg-white px-8 py-9 shadow-[0_24px_60px_-20px_rgba(26,22,19,0.16)]">
        {/* DaySheet Official Emblem Frame */}
        <div className="relative flex items-center justify-center">
          <div
            aria-hidden="true"
            className="ds-pulse-ring pointer-events-none absolute -inset-2.5 rounded-2xl border border-teal-500/25"
          />
          <div className="relative flex h-24 w-44 items-center justify-center rounded-xl border border-[#EAE2D7] bg-white px-5 py-3 shadow-[0_6px_20px_-8px_rgba(13,148,136,0.16)]">
            <img
              src="/daysheet-logo.png"
              alt="DaySheet.id"
              className="max-h-16 w-auto object-contain select-none"
            />
          </div>
        </div>

        {/* User greeting or workspace label */}
        <div className="mt-6 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-teal-700">
            Jakarta Cheese Factory · WMS
          </p>
          {userName && (
            <p className="mt-1 text-sm font-semibold text-[#1E1A16]">
              Selamat datang, {userName}
            </p>
          )}
        </div>

        {/* Sleek Animated DaySheet Loading Bar */}
        <div className="mt-6 w-full">
          <div className="relative h-2.5 w-full overflow-hidden rounded-full border border-[#DDD4C7] bg-[#EFEAE2]">
            <div
              className="relative h-full overflow-hidden rounded-full transition-[width] duration-75 ease-out"
              style={{
                width: `${progress}%`,
                background: 'linear-gradient(90deg, #58B4F6 0%, #14B8A6 55%, #0F766E 100%)',
              }}
            >
              <div
                aria-hidden="true"
                className="ds-shimmer absolute inset-y-0 w-1/2"
                style={{
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.55) 50%, transparent 100%)',
                }}
              />
            </div>
          </div>

          {/* Prominent "Loading..." label underneath the bar + live percentage */}
          <div className="mt-3 flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-[#1E1A16]">
              <span className="inline-block h-2 w-2 rounded-full bg-teal-600" />
              <span>
                Loading<span className="inline-block w-4 text-left">{dots}</span>
              </span>
            </span>
            <span className="font-mono text-xs font-semibold text-teal-800 tabular-nums">
              {Math.round(progress)}%
            </span>
          </div>

          <p className="mt-2 text-center text-[11px] font-medium text-[#5E564C]">
            {stageText}
          </p>
        </div>
      </div>

      <p className="mt-5 text-[11px] font-medium text-[#7A7065]">
        Powered by <strong className="font-semibold text-teal-800">DaySheet.id</strong>
      </p>
    </div>
  );
}
