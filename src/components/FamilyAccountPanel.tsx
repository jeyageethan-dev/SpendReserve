import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Users, ShieldCheck, Loader2 } from 'lucide-react';
import {
  FAMILY_ACCESS_ENABLED,
  FamilyConnection,
  listFamilyConnections,
} from '../lib/familyAccess';

type Props = {
  currentUserId?: string | null;
  activeOwnerId?: string | null;
  onSwitch: (ownerId: string) => void;
  onExit: () => void;
};

export const FamilyAccountPanel: React.FC<Props> = ({
  currentUserId,
  activeOwnerId,
  onSwitch,
  onExit,
}) => {
  const [connections, setConnections] = useState<FamilyConnection[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!FAMILY_ACCESS_ENABLED || !currentUserId) return;
    setLoading(true);
    void listFamilyConnections()
      .then((result) => setConnections(result.connections || []))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Could not load connected accounts.'))
      .finally(() => setLoading(false));
  }, [currentUserId]);

  if (!FAMILY_ACCESS_ENABLED || !currentUserId) return null;

  const activeConnections = connections.filter((connection) => connection.status === 'active' && connection.member_id === currentUserId);
  const active = activeConnections.find((connection) =>
    activeOwnerId && connection.owner_id === activeOwnerId
  );

  return (
    <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Users className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Connected accounts</h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              View an approved account without changing your own data.
            </p>
          </div>
        </div>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-emerald-700" aria-label="Loading connected accounts" />}
      </div>

      {error && <p className="mt-3 text-xs text-rose-600">{error}</p>}

      {!loading && !error && activeConnections.length === 0 && (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No connected accounts yet.</p>
      )}

      <div className="mt-3 space-y-2">
        {activeConnections.map((connection) => {
          const isActive = connection.owner_id === activeOwnerId;
          const label = connection.display_name || connection.relationship_label || 'Connected account';
          return (
            <button
              key={connection.id}
              type="button"
              onClick={() => onSwitch(connection.owner_id)}
              className="flex w-full items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 text-left transition hover:border-emerald-300 hover:bg-emerald-50/50 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-emerald-700"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{label}</span>
                <span className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <ShieldCheck className="h-3 w-3" /> Read-only access
                </span>
              </span>
              {isActive ? <Check className="h-4 w-4 text-emerald-700" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
            </button>
          );
        })}
      </div>

      {active && (
        <button type="button" onClick={onExit} className="mt-3 text-xs font-semibold text-emerald-700 hover:text-emerald-800 dark:text-emerald-300">
          Return to my account
        </button>
      )}
    </section>
  );
};
