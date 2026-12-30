import { getSupabase } from './supabase';

export type NativePushStatus = {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  configured: boolean;
};

const publicKey = String((import.meta.env as Record<string, string | undefined>).VITE_WEB_PUSH_PUBLIC_KEY || '').trim();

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
      worker.addEventListener('statechange',()=>{if(worker.state==='activated'){clearTimeout(timeout);resolve()}});
    });
  }
  return reg;
};
export const getNativePushStatus = async (): Promise<NativePushStatus> => {
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) return { supported: false, permission: 'unsupported', subscribed: false, configured: Boolean(publicKey) };
  const registration = await navigator.serviceWorker.getRegistration(scope);
  const subscription = registration?.scope===scope ? await registration.pushManager.getSubscription() : null;
  return { supported: true, permission: Notification.permission, subscribed: Boolean(subscription), configured: Boolean(publicKey) };
};

export const subscribeToNativePush = async (userId: string, deviceName = 'This device') => {
  if (!userId) throw new Error('Sign in before enabling notifications.');
  const status = await getNativePushStatus();
  if (!status.supported) throw new Error('Native push is not supported in this browser.');
  if (!status.configured) throw new Error('Push service is not configured yet. Add the VAPID public key first.');
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  const registration = await getRegistration();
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
  const { data, error } = await getSupabase().from('notification_logs').select('id,title,body,url,status,read_at,created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(12);
  if (error) throw error;
  return data || [];
};
