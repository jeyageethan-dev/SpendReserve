import { DEFAULT_BUDGET_CONFIG, type CategoryDef } from '../lib/storage';
import { FamilyAccessError, fetchFamilyProjection, performDelegatedTransaction, type DelegatedTransactionOperation, type FamilyProjection } from '../lib/familyAccess';
import type { Transaction, LendItem, BudgetConfig } from '../types/finance';
import { SpendDeskApplicationEngine } from './application-engine';
import type { FamilyMember } from './family-connect-page';

export type FamilyWrite = (operation: DelegatedTransactionOperation, transaction?: Partial<Transaction>, id?: string) => Promise<boolean>;

/** Financial renderers consume a projection-only store when switched. Owner
 * sync, storage, settings, and provider controllers keep the original store. */
export function familyWorkspace(owner: SpendDeskApplicationEngine, changed: () => void, accessEnded: () => void) {
  const display = new SpendDeskApplicationEngine('dashboard');
  let target: FamilyMember | undefined;
  let projection: FamilyProjection | undefined;
  let generation = 0;
  let checking = false;
  let writing = false;
  let pending: { key: string; revision: number; requestId: string; payload?: Record<string, unknown> } | undefined;
  const base = () => owner.store.getState();

  const publish = () => {
    if (!target || !projection) {
      display.store.update(() => ({ ...base() }));
      return;
    }
    const { workspace } = projection;
    const own = base();
    display.store.update(() => ({
      ...own,
      identity: { ...own.identity, storageScope: `family:${own.identity.userId}:${target!.id}` },
      workspace: {
        profile: { name: workspace.profile.name.trim() || target!.name, email: '', avatar: null },
        activeSheet: null,
        transactions: workspace.transactions as Transaction[],
        lendItems: projection!.permissions?.lending ? workspace.lendItems as LendItem[] : [],
        categories: workspace.categories as CategoryDef[],
        budget: workspace.budgetConfig as BudgetConfig || { ...DEFAULT_BUDGET_CONFIG },
      },
      settings: { ...own.settings, currency: workspace.currency, alertPhone: '', dailyRefresh: false },
      integrations: { googleSheets: 'disconnected', googleDrive: 'disconnected', telegram: 'disconnected' },
      sync: { ...own.sync, phase: 'idle', pendingTransactionWrites: 0, pendingLendWrites: 0, settingsDirty: false, subscriptionOwner: null, lastError: null },
    }));
  };

  const stopMirroring = owner.store.subscribe(() => { if (!target) publish(); });
  const projectedController = display.workspace;
  projectedController.lockStageDraft(true, 'This action is unavailable for shared accounts.');
  const readOnly = new Proxy(projectedController, {
    get(controller, key, receiver) {
      if (key === 'isStageWorkspace') return () => true;
      if (key === 'isStageDraft') return () => false;
      if (key === 'isReadOnly') return () => true;
      if (key === 'getScope') return () => display.store.getState().identity.storageScope;
      // The projection controller can never hydrate, sync or save financial data.
      if (typeof Reflect.get(controller, key, receiver) === 'function') return () => { throw Error('This action is unavailable for shared accounts.'); };
      return Reflect.get(controller, key, receiver);
    },
  });
  const view = Object.create(owner, {
    store: { value: display.store },
    workspace: { get: () => target ? readOnly : owner.workspace },
    transactions: { get: () => target ? display.transactions : owner.transactions },
    settings: { get: () => target ? display.settings : owner.settings },
    lending: { get: () => target ? display.lending : owner.lending },
    integrations: { get: () => target ? display.integrations : owner.integrations },
  }) as SpendDeskApplicationEngine;
  const clear = () => {
    generation++;
    target = undefined;
    projection = undefined;
    pending = undefined;
    publish();
    changed();
  };
  const ensureProjection = (next: FamilyProjection, id: string) => {
    if (next.owner_id !== id || !next.permissions?.read) throw new FamilyAccessError('This account is unavailable.', 403);
    return next;
  };
  const select = async (next: FamilyMember) => {
    if (writing || pending) throw Error('Finish the pending shared transaction before switching accounts.');
    if (next.id === base().identity.userId) { clear(); return; }
    const selection = ++generation;
    const result = ensureProjection(await fetchFamilyProjection(next.id, 'native'), next.id);
    if (selection !== generation) return;
    target = next;
    projection = result;
    publish();
    changed();
  };
  const refresh = async (editing: boolean) => {
    if (!target || checking || writing) return;
    const id = target.id;
    const selection = generation;
    checking = true;
    try {
      const result = ensureProjection(await fetchFamilyProjection(id, 'native'), id);
      if (selection !== generation) return;
      if (editing || pending) {
        if (JSON.stringify(result.permissions) !== JSON.stringify(projection?.permissions)) {
          projection = { ...projection!, permissions: result.permissions };
          changed();
        }
      } else if (result.workspace.updatedAt !== projection?.workspace.updatedAt || JSON.stringify(result.permissions) !== JSON.stringify(projection?.permissions)) {
        projection = result;
        publish();
        changed();
      }
    } catch (error) {
      if (selection === generation && error instanceof FamilyAccessError && [401, 403, 404].includes(error.status)) {
        clear();
        accessEnded();
      }
    } finally {
      checking = false;
    }
  };
  const write: FamilyWrite = async (operation, transaction, id) => {
    if (!target || !projection) return false;
    if (!projection.permissions?.[operation]) throw Error('Access denied');
    if (writing) throw Error('Wait for the current transaction to finish.');
    if (transaction?.salarySource === 'Salary' || transaction?.salaryMovement) throw Error('Salary movements must be managed by the account owner.');
    const selection = generation;
    const ownerId = target.id;
    const { time, ...fields } = transaction || {};
    const key = JSON.stringify([ownerId, operation, id, fields]);
    if (pending && pending.key !== key) throw Error('Retry the pending transaction before making another change.');
    const revision = Number(projection.workspace.updatedAt);
    if (!Number.isSafeInteger(revision)) throw Error('The workspace must be saved by its owner before it can be edited.');
    const attempt = pending ?? { key, revision, requestId: crypto.randomUUID(), payload: transaction ? { ...fields, time } : undefined };
    pending = attempt;
    writing = true;
    try {
      const result = ensureProjection(await performDelegatedTransaction(ownerId, operation, attempt.revision, attempt.requestId, attempt.payload, id, 'native'), ownerId);
      pending = undefined;
      if (generation !== selection) return false;
      projection = result;
      publish();
      changed();
      return true;
    } catch (error) {
      if (error instanceof FamilyAccessError && error.status < 500) pending = undefined;
      if (generation === selection && error instanceof FamilyAccessError) {
        if ([401, 403].includes(error.status)) { clear(); accessEnded(); }

      }
      throw error;
    } finally {
      writing = false;
    }
  };

  return {
    view, select, refresh, write,
    selected: () => target && { ...target, name: projection?.workspace.profile.name.trim() || target.name },
    permissions: () => projection?.permissions,
    dateFormat: () => projection?.workspace.dateFormat,
    dispose() { generation++; stopMirroring(); void display.dispose(); },
  };
}
