import React, { useState } from 'react';
import { Smartphone, Download, Share, PlusSquare, ExternalLink, X } from 'lucide-react';
import { usePWAInstall, IOS_APP_STORE_URL } from '../hooks/usePWAInstall';

export const PWAInstallBanner: React.FC = () => {
  const { isInstallable, isInstalled, isAndroid, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState<boolean>(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return (
        sessionStorage.getItem('pb_pwa_install_dismissed') === '1' ||
        sessionStorage.getItem('pb_android_install_dismissed') === '1'
      );
    } catch {
      return false;
    }
  });

  if (isInstalled || dismissed) return null;
  if (!isInstallable && !isIOS) return null;

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem('pb_pwa_install_dismissed', '1');
      sessionStorage.setItem('pb_android_install_dismissed', '1');
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <>
      <div className="rounded-xl px-3.5 py-2.5 bg-gradient-to-r from-emerald-950/60 to-[#0c1426] border border-emerald-500/40 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
            <Smartphone size={18} className="text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">
              {isIOS
                ? 'Get Profit Bull on iPhone & iPad'
                : isAndroid
                ? 'Install Profit Bull Android App'
                : 'Install Profit Bull App'}
            </div>
            <div className="text-[11px] text-slate-300 truncate">
              {isIOS
                ? 'Download from the Apple App Store or add to your iPhone Home Screen'
                : 'Full-screen trading terminal with instant breakout alerts & home-screen icon'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0">
          {isIOS && (
            <>
              <a
                href={IOS_APP_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Download size={13} />
                <span>Download for iOS</span>
              </a>
              <button
                type="button"
                onClick={() => setShowIOSGuide(true)}
                className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <PlusSquare size={13} className="text-emerald-400" />
                <span className="hidden sm:inline">Add to Home</span>
              </button>
            </>
          )}

          {!isIOS && isInstallable && (
            <button
              type="button"
              onClick={install}
              className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Download size={13} />
              <span>Install</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss install banner"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {isIOS && showIOSGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="bg-[#0c1426] border border-slate-700 rounded-2xl max-w-sm w-full p-5 space-y-4 text-slate-200 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Smartphone size={16} className="text-emerald-400 shrink-0" />
                <span>Install Profit Bull on iOS</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close iOS install instructions"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <a
              href={IOS_APP_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full min-h-[40px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition-colors"
            >
              <Download size={14} />
              <span>Download for iOS (App Store)</span>
              <ExternalLink size={12} />
            </a>

            <div className="border-t border-slate-800 pt-3 space-y-2.5">
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Or install instant iOS Web App via Safari
              </div>
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">1.</span>
                  <span>
                    Tap the <strong className="text-white inline-flex items-center gap-1"><Share size={12} className="text-cyan-400" /> Share</strong> icon in the Safari toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">2.</span>
                  <span>
                    Scroll down and select <strong className="text-emerald-300">Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">3.</span>
                  <span>
                    Tap <strong className="text-white">Add</strong> to launch Profit Bull full-screen from your iPhone.
                  </span>
                </li>
              </ol>
            </div>

            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full min-h-[36px] rounded-xl bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
};
