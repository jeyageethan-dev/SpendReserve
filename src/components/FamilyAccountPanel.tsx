import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Users, ShieldCheck, Loader2 } from 'lucide-react';
import {
  FAMILY_ACCESS_ENABLED,
  FamilyConnection,
  listFamilyConnections,
  createFamilyInvitation,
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
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLink, setInviteLink] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!FAMILY_ACCESS_ENABLED || !currentUserId) return;
    setLoading(true);
    void listFamilyConnections()
      .then((result) => setConnections(result.connections || []))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Could not load connected accounts.'))
      .finally(() => setLoading(false));
  }, [currentUserId]);

  if (!FAMILY_ACCESS_ENABLED || !currentUserId) return null;

  const activeConnections = connections.filter((connection) => connection.status === 'active');
  const sharedWithMe = activeConnections.filter((connection) => connection.member_id === currentUserId);
  const sharedByMe = activeConnections.filter((connection) => connection.owner_id === currentUserId);
  const submitInvitation = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!inviteEmail.trim() || submitting) return;
    setSubmitting(true);
    setError('');
    setInviteLink('');
    try {
      const result = await createFamilyInvitation(inviteEmail.trim());
      const link = new URL('/SpendReserve/app/', window.location.origin);
      link.searchParams.set('family_invite', result.invite_token);
      setInviteLink(link.toString());
      setInviteEmail('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create invitation.');
    } finally {
      setSubmitting(false);
    }
  };
  const active = sharedWithMe.find((connection) =>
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

      {!loading && !error && sharedWithMe.length === 0 && sharedByMe.length === 0 && (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No connected accounts yet.</p>
      )}

      <form onSubmit={submitInvitation} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="email"
          value={inviteEmail}
          onChange={(event) => setInviteEmail(event.target.value)}
          placeholder="family member email"
          className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-950"
          aria-label="Family member email"
        />
        <button type="submit" disabled={!inviteEmail.trim() || submitting} className="rounded-xl bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
          {submitting ? 'Creating…' : 'Invite'}
        </button>
      </form>
      {inviteLink && (
        <div className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          Invitation ready. Share this one-time link with the invited account:
          <button type="button" className="mt-1 block max-w-full truncate font-semibold underline" onClick={() => void navigator.clipboard?.writeText(inviteLink)}>{inviteLink}</button>
        </div>
      )}

      <div className="mt-3 space-y-2">
        {sharedWithMe.map((connection) => {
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
