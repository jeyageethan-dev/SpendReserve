import { productionSupabaseUrl } from './production-workspace';

export function readFc12StagingConfig(environment: Record<string, string | undefined>) {
  const origin = environment.VITE_FC12_STAGING_ORIGIN;
  const url = environment.VITE_SUPABASE_URL;
  const anonKey = environment.VITE_SUPABASE_ANON_KEY;
  if (!origin || !/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin) ||
      !url || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) ||
      url === productionSupabaseUrl || !anonKey?.startsWith('sb_publishable_') ||
      environment.VITE_FAMILY_ACCESS_ENABLED !== 'true' ||
      environment.VITE_LOCAL_ISOLATION === 'true') {
    throw new Error('Invalid hosted FC12 staging configuration.');
  }
  return { origin, url, anonKey };
}

export const fc12StagingWorkspaceBuild = import.meta.env?.MODE === 'fc12-staging';
export const fc12WorkspacePath = '/SpendReserve/';
const nativeRoute = /^(?:index\.html|(?:login|signup)(?:\/index\.html|\/)?|app(?:\/(?:dashboard|transactions|analytics|lend-borrow|integrations|settings))?(?:\/index\.html|\/)?)?$/;

export function isFc12StagingLocation(here: URL, origin: string): boolean {
  return here.origin === origin && (
    here.pathname === '/' ||
    (here.pathname.startsWith(fc12WorkspacePath) && nativeRoute.test(here.pathname.slice(fc12WorkspacePath.length)))
  );
}
