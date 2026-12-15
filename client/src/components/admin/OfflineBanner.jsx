import { useEffect, useState } from "react";
import { WifiOff, CloudUpload, CheckCircle2 } from "lucide-react";
import toast from "react-hot-toast";

import { isOnline, queueLength, subscribe, syncQueue } from "../../lib/offline";

/**
 * Connectivity strip for the counter.
 *
 * It has to be visible without being noisy: when everything is fine it renders
 * nothing at all, so it never competes with the bill for attention.
 */
export default function OfflineBanner() {
  const [online, setOnline] = useState(isOnline);
  const [queued, setQueued] = useState(queueLength);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribe(() => {
      setOnline(isOnline());
      setQueued(queueLength());
    });
    return unsubscribe;
  }, []);

  if (online && queued === 0) return null;

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await syncQueue();
      if (result.synced > 0) toast.success(`${result.synced} order(s) synced`);
      if (result.failed > 0) toast.error(`${result.failed} order(s) could not be synced`);
      if (result.remaining > 0) toast.error(`${result.remaining} still queued`);
      setQueued(queueLength());
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className={`mb-4 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-sm ${
        online ? "bg-amber-50 border border-amber-200 text-amber-800" : "bg-rose-50 border border-rose-200 text-rose-800"
      }`}
    >
      {online ? <CloudUpload className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}

      <span className="font-medium">
        {online ? "Not yet synced" : "Offline"}
      </span>

      <span className="text-[12px] opacity-80">
        {queued > 0
          ? `${queued} order${queued === 1 ? "" : "s"} queued on this device. They will be sent automatically.`
          : "Bills will be queued on this device until the connection returns."}
      </span>

      {queued > 0 && (
        <button
          onClick={sync}
          disabled={syncing || !online}
          className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/70 hover:bg-white text-[12px] font-medium disabled:opacity-50"
        >
          <CheckCircle2 className="w-3.5 h-3.5" /> {syncing ? "Syncing…" : "Sync now"}
        </button>
      )}
    </div>
  );
}
