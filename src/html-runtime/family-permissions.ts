import type { FamilyPermissions, FamilyRequest } from '../lib/familyAccess';

export const viewOnly: FamilyPermissions = { read: true, create: false, edit: false, delete: false, manage_connections: false };
export const viewAndManage: FamilyPermissions = { ...viewOnly, create: true, edit: true };

export function permissionSummary(permissions?: FamilyPermissions) {
  if (!permissions?.read) return 'No access';
  if (permissions.delete || permissions.lending || permissions.create !== permissions.edit) return 'Custom access';
  return permissions.create ? 'View & manage' : 'View only';
}

export function requestSender(request: FamilyRequest) {
  return request.direction === 'share' ? request.owner_id : request.requester_id;
}
