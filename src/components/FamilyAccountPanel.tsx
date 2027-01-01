import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Users, ShieldCheck, Loader2 } from 'lucide-react';
import {
  FAMILY_ACCESS_ENABLED,
  FamilyConnection,
  listFamilyConnections,
  createFamilyInvitation,
  createFamilyConnectionRequest,
  listFamilyConnectionRequests,
  decideFamilyConnectionRequest,
  revokeFamilyConnection,
  type FamilyConnectionRequest,
  fetchFamilyOverview,
  type FamilyOverviewMember,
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
  const [requestEmail, setRequestEmail] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [requests, setRequests] = useState<FamilyConnectionRequest[]>([]);
  const [overview, setOverview] = useState<FamilyOverviewMember[]>([]);
  const [overviewCoverage, setOverviewCoverage] = useState({ included: 0, available: 0 });

  useEffect(() => {
    if (!FAMILY_ACCESS_ENABLED || !currentUserId) return;
    setLoading(true);
    void Promise.all([listFamilyConnections(), listFamilyConnectionRequests()])
      .then(([connectionResult, requestResult]) => {
        setConnections(connectionResult.connections || []);
        setRequests(requestResult.requests || []);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Could not load connected accounts.'))
      .finally(() => setLoading(false));
  }, [currentUserId]);

  useEffect(() => {
    if (!FAMILY_ACCESS_ENABLED || !currentUserId) return;
    void fetchFamilyOverview()
      .then((result) => {
        setOverview(result.members || []);
        setOverviewCoverage(result.coverage || { included: 0, available: 0 });
      })
      .catch(() => {
        // Combined reporting is an explicit owner grant. A denied scope is
        // intentionally rendered as no overview, not as misleading zeroes.
        setOverview([]);
        setOverviewCoverage({ included: 0, available: 0 });
      });
  }, [currentUserId, connections.length]);

  if (!FAMILY_ACCESS_ENABLED || !currentUserId) return null;

  const activeConnections = connections.filter((connection) => connection.status === 'active');
  const sharedWithMe = activeConnections.filter((connection) => connection.member_id === currentUserId);
  const sharedByMe = activeConnections.filter((connection) => connection.owner_id === currentUserId);
  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!requestEmail.trim() || requesting) return;
    setRequesting(true);
    setError('');
    try {
      const result = await createFamilyConnectionRequest(null, undefined, undefined, requestEmail.trim());
      setRequests((current) => [result.request, ...current]);
      setRequestEmail('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send connection request.');
    } finally {
      setRequesting(false);
    }
  };

  const revokeConnection = async (connectionId: string) => {
    try {
      await revokeFamilyConnection(connectionId);
      setConnections((current) => current.map((connection) => connection.id === connectionId ? { ...connection, status: 'revoked' } : connection));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not revoke access.');
    }
  };

  const decideRequest = async (requestId: string, decision: 'approve' | 'decline') => {
    try {
      await decideFamilyConnectionRequest(requestId, decision);
      setRequests((current) => current.map((request) => request.id === requestId ? { ...request, status: decision === 'approve' ? 'approved' : 'declined' } : request));
      if (decision === 'approve') {
        const result = await listFamilyConnections();
        setConnections(result.connections || []);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update connection request.');
    }
  };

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
      {overview.length > 0 && (
        <div className="mt-4 rounded-xl border border-emerald-200/70 bg-emerald-50/60 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">Combined overview</p>
              <p className="mt-0.5 text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                Informational only · {overviewCoverage.included} of {overviewCoverage.available} authorized accounts
              </p>
            </div>
            <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">Owner-approved</span>
          </div>
          <div className="mt-2 divide-y divide-emerald-200/70 dark:divide-emerald-900/50">
            {overview.map((member) => (
              <div key={member.connection_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{member.display_name || 'Connected account'}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Today {member.currency} {Number(member.today_spending || 0).toLocaleString()} · Month {member.currency} {Number(member.month_spending || 0).toLocaleString()}
                  </p>
                </div>
                {member.alert && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-1 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">Important</span>}
              </div>
            ))}
          </div>
        </div>
      )}



      {!loading && !error && sharedWithMe.length === 0 && sharedByMe.length === 0 && (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No connected accounts yet.</p>
      )}

      {requests.filter((request) => request.owner_id === currentUserId && request.status === 'pending').map((request) => (
        <div key={request.id} className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-900/60 dark:bg-amber-950/30">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Connection request awaiting your approval</p>
          <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">Requested read-only access.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => void decideRequest(request.id, 'approve')} className="rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white">Approve</button>
            <button type="button" onClick={() => void decideRequest(request.id, 'decline')} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">Decline</button>
          </div>
        </div>
      ))}

      <form onSubmit={submitRequest} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input type="email" value={requestEmail} onChange={(event) => setRequestEmail(event.target.value)} placeholder="request access from owner email" className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-950" aria-label="Owner email for connection request" />
        <button type="submit" disabled={!requestEmail.trim() || requesting} className="rounded-xl border border-emerald-700 px-3 py-2 text-sm font-semibold text-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-emerald-200">
          {requesting ? 'Sending…' : 'Request access'}
        </button>
      </form>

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

      {sharedByMe.length > 0 && (
        <div className="mt-4 border-t border-slate-200/70 pt-3 dark:border-slate-700">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">People with access</p>
          {sharedByMe.map((connection) => (
            <div key={connection.id} className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-slate-50/70 px-3 py-2 dark:bg-slate-950/40">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">Read-only member</p>
                <p className="text-[11px] text-slate-500">Read permission enabled</p>
              </div>
              <button type="button" onClick={() => void revokeConnection(connection.id)} className="shrink-0 text-[11px] font-semibold text-rose-600 hover:underline">Revoke</button>
            </div>
          ))}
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
