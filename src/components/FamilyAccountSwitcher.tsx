import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Loader2, Users } from 'lucide-react';
import { FAMILY_ACCESS_ENABLED, type FamilyConnection, listFamilyConnections } from '../lib/familyAccess';

const legacyFamilyAccess = FAMILY_ACCESS_ENABLED && import.meta.env.MODE !== 'production-rollout';

type Props = {
  userId?: string | null;
  activeOwnerId?: string | null;
  onSwitch: (ownerId: string) => void;
  onExit: () => void;
  onClose: () => void;
};

export const FamilyAccountSwitcher: React.FC<Props> = ({
  userId,
  activeOwnerId,
  onSwitch,
  onExit,
  onClose,
}) => {
  const [connections, setConnections] = useState<FamilyConnection[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!legacyFamilyAccess || !userId) return;
    let current = true;
    setConnections([]);
    setLoading(true);
    void listFamilyConnections()
      .then((result) => { if (current) setConnections(result.connections || []); })
      .catch(() => { if (current) setConnections([]); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [userId]);

  if (!legacyFamilyAccess || !userId) return null;

  const available = connections.filter(
    (connection) => connection.status === 'active' && connection.member_id === userId && connection.permissions.read === true,
  );
  const active = available.find((connection) => connection.owner_id === activeOwnerId);

  return (
    <div className="my-1 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-2 dark:border-emerald-900/60 dark:bg-emerald-950/30">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-200">
          <Users className="h-3.5 w-3.5" /> Connected accounts
        </span>
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" />}
      </div>
      {!loading && available.length === 0 && (
        <p className="px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400">No approved connections</p>
      )}
      {available.map((connection) => {
        const label = connection.display_name || connection.relationship_label || 'Connected account';
        const selected = connection.owner_id === activeOwnerId;
        return (
          <button
            key={connection.id}
            type="button"
            onClick={() => {
              onSwitch(connection.owner_id);
              onClose();
            }}
            className="flex w-full items-center justify-between rounded-xl px-2 py-2 text-left text-xs hover:bg-white/80 dark:hover:bg-slate-900/80"
          >
            <span className="min-w-0 truncate font-semibold text-slate-800 dark:text-slate-100">{label}</span>
            {selected ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}
          </button>
        );
      })}
      {active && (
        <button
          type="button"
          onClick={() => {
            onExit();
            onClose();
          }}
          className="w-full px-2 py-2 text-left text-[11px] font-semibold text-emerald-800 hover:underline dark:text-emerald-200"
        >
          Return to my account
        </button>
      )}
    </div>
  );
};
