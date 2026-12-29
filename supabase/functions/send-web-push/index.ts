import webpush from 'npm:web-push';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: { user }, error: authError } = await admin.auth.getUser((request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
    if (authError || !user) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...cors, 'Content-Type': 'application/json' } });
    const payload = await request.json();
    const { title, body, url = '/SpendReserve/app/', type = 'system', tag } = payload;
    if (!title || !body) return new Response(JSON.stringify({ error: 'title and body are required' }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } });
    webpush.setVapidDetails(Deno.env.get('WEB_PUSH_SUBJECT') || 'mailto:notifications@spendreserve.app', Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY')!, Deno.env.get('WEB_PUSH_VAPID_PRIVATE_KEY')!);
    const { data: subscriptions } = await admin.from('web_push_subscriptions').select('*').eq('user_id', user.id).eq('enabled', true);
    const result = await Promise.all((subscriptions || []).map(async (row) => {
      try {
        await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify({ title, body, url, type, tag }));
        return { ok: true };
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await admin.from('web_push_subscriptions').delete().eq('id', row.id);
        return { ok: false, status };
      }
    }));
    const delivered = result.filter((item) => item.ok).length;
    await admin.from('notification_logs').insert({ user_id: user.id, type, title, body, url, status: delivered ? 'sent' : 'failed' });
    return new Response(JSON.stringify({ delivered, total: result.length }), { headers: { ...cors, 'Content-Type': 'application/json' } });
  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
});
