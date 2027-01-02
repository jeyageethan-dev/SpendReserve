import { getSupabase } from './supabase';

export type NativePushStatus = {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  configured: boolean;
};

let publicKey = String((import.meta.env as Record<string, string | undefined>).VITE_WEB_PUSH_PUBLIC_KEY || '').trim();

const urlBase64ToUint8Array = (value: string) => {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
};

const browserName = () => {
  const ua = navigator.userAgent;
  if (/Safari/i.test(ua) && !/Chrome|CriOS/i.test(ua)) return 'Safari';
  if (/Firefox/i.test(ua)) return 'Firefox';
  if (/Edg/i.test(ua)) return 'Edge';
  return 'Chrome';
};

const scope = new URL('/SpendReserve/notifications/',location.origin).href;
const getRegistration = async () => {
  const reg = await navigator.serviceWorker.register(scope+'sw.js',{scope});
  if (!reg.active) {
    const worker=reg.installing||reg.waiting;
    if(!worker)throw Error('Notification service is unavailable.');
    await new Promise<void>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('Notification service timed out.')),12000);
      const onStateChange=()=>{
        if(worker.state!=='activated'&&worker.state!=='redundant')return;
        clearTimeout(timeout);
        worker.removeEventListener('statechange',onStateChange);
        if(worker.state==='activated')resolve();else reject(Error('Notification service is unavailable.'));
      };
      worker.addEventListener('statechange',onStateChange);
      onStateChange();
    });
  }
  return reg;
};
export const getNativePushStatus = async (): Promise<NativePushStatus> => {
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
    && (!('standalone' in navigator) || navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches);
  if (!supported) return { supported: false, permission: 'unsupported', subscribed: false, configured: Boolean(publicKey) };
  const registration = await navigator.serviceWorker.getRegistration(scope);
  const subscription = registration?.scope===scope ? await registration.pushManager.getSubscription() : null;
  return { supported: true, permission: Notification.permission, subscribed: Boolean(subscription), configured: Boolean(publicKey) };
};

export async function deviceInfo(userId:string){
  const {data,error}=await getSupabase().functions.invoke('send-web-push',{body:{type:'config'}});
  if(error||!data?.publicKey)throw Error('Push configuration unavailable');
  publicKey=data.publicKey;
  const reg=await navigator.serviceWorker.getRegistration(scope);
  const sub=reg?.scope===scope?await reg.pushManager.getSubscription():null;
  const devices=await getSupabase().from('web_push_subscriptions')
    .select('id,endpoint,browser,platform,transactions_on,reminders_on,hide_amounts')
    .eq('user_id',userId).eq('enabled',true);
  if(devices.error)throw devices.error;
  return {devices:devices.data,here:devices.data.find(d=>d.endpoint===sub?.endpoint)};
}

export const subscribeToNativePush = async (userId: string, deviceName = 'This device') => {
  if (!userId) throw new Error('Sign in before enabling notifications.');
  if(!publicKey||!('Notification' in window))throw Error('Notifications unavailable');
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  const registration = await getRegistration();
  const stale=await registration.pushManager.getSubscription();
  if(stale)await stale.unsubscribe();
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('The browser returned an incomplete push subscription.');
  const { error } = await getSupabase().from('web_push_subscriptions').upsert({
    user_id: userId, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth,
    device_name: deviceName, browser: browserName(), platform: navigator.platform || 'unknown', enabled: true, last_seen_at: new Date().toISOString(),
  }, { onConflict: 'endpoint' });
  if (error) { await subscription.unsubscribe(); throw error; }
  return subscription;
};

export const unsubscribeNativePush = async (userId: string) => {
  const registration = await navigator.serviceWorker.getRegistration(scope);
  const subscription = registration?.scope===scope ? await registration.pushManager.getSubscription() : null;
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  const {error}=await getSupabase().from('web_push_subscriptions').update({ enabled: false }).eq('user_id', userId).eq('endpoint', endpoint);
  if(error)throw error;
  await subscription.unsubscribe();
};

export const listNotificationLogs = async (userId: string) => {
  const supabase = getSupabase();
  const [logs, preference] = await Promise.all([
    supabase.from('notification_logs').select('id,title,body,url,status,read_at,created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
    supabase.from('notification_preferences').select('inbox_cleared_at').eq('user_id', userId).maybeSingle(),
  ]);
  if (logs.error) throw logs.error;
  if (preference.error) throw preference.error;
  return { rows: logs.data || [], clearedAt: preference.data?.inbox_cleared_at || '' };
};

export const markNotificationsRead = async (userId: string, ids?: string[]) => {
  let query = getSupabase().from('notification_logs').update({ read_at: new Date().toISOString() }).eq('user_id', userId).is('read_at', null);
  if (ids?.length) query = query.in('id', ids);
  const { error } = await query;
  if (error) throw error;
};

export const clearNotifications = async (userId: string) => {
  const now = new Date().toISOString();
  const supabase = getSupabase();
  const [logs, preference] = await Promise.all([
    supabase.from('notification_logs').update({ read_at: now }).eq('user_id', userId),
    supabase.from('notification_preferences').upsert({ user_id: userId, inbox_cleared_at: now, updated_at: now }, { onConflict: 'user_id' }),
  ]);
  if (logs.error) throw logs.error;
  if (preference.error) throw preference.error;
  return now;
};


/** Send a user-scoped push event to every enabled device. Delivery failures are non-blocking. */
export const sendNativePushAlert = async (type: 'delete' | 'expense' | 'income' | 'salary' | 'lend' | 'borrow' | 'repay', context: { category?: string; amount?: string; source?: string; method?: string; tag?: string } = {}) => {
  const { data, error } = await getSupabase().functions.invoke('send-web-push', { body: { type, ...context } });
  if (error) throw error;
  return data as { delivered?: number; total?: number };
};
