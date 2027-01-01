const productionBackend = 'https://nlomzcogrzaejbwnhmjx.supabase.co';
export const isFamilyProductionBackend = (url: string) => new URL(url).origin === productionBackend;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

/** A malformed or incomplete production pilot never authorizes an account. */
export function familyPilotIds(url: string, value?: string): ReadonlySet<string> | null {
  if (!isFamilyProductionBackend(url) && !value) return null;
  const ids = (value || '').split(',').map(id => id.trim().toLowerCase());
  return ids.length === 2 && new Set(ids).size === 2 && ids.every(id => uuid.test(id))
    ? new Set(ids) : new Set();
}
