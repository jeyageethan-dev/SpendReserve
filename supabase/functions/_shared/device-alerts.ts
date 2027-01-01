import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
export const admin=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
export function configure(){
  const key=Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY');
  const secret=Deno.env.get('WEB_PUSH_VAPID_PRIVATE_KEY');
  if(!key||!secret)throw Error('Missing push configuration');
  webpush.setVapidDetails(Deno.env.get('WEB_PUSH_SUBJECT')||'mailto:notifications@spendreserve.app',key,secret);
  return key;
}
type Context={category?:string;source?:string;method?:string;automatic?:boolean};
function message(type:string,label:string,amount:string,context:Context){
  const {category,source,method,automatic}=context;
  const detail=[source,method].filter(Boolean).join(' · ');
  if(type==='expense'||type==='income'||type==='salary'){
    const title=amount?amount+(type==='expense'?' spent':type==='salary'?' salary received':' received'):label;
    return {title,body:[category,detail].filter(Boolean).join(' · ')||'Transactions',push:[title+(category&&type==='expense'?' on '+category:''),detail||'Transactions']};
  }
  if(type==='delete'){const body=category||'A transaction was deleted from your records.';return {title:label,body,push:[label,body]};}
  const backup=type==='backup_success'||type==='backup_failure';
  const title=backup?(type==='backup_success'?'Backup saved':'Backup failed'):label;
  const body=backup?(type==='backup_failure'?'Open backup settings to review.':(automatic?'Scheduled backup':'Backup')+' saved to Google Drive.'):(amount||({test:'This device can receive SpendReserve alerts.',batch:'Open Transactions to review the new records.'} as Record<string,string>)[type]||'Open SpendReserve for details.');
  return {title,body,push:[title,body]};
}
export async function send(owner:string,type:string,label:string,amount:string,tag:string,context:Context={}){
  configure();
  const {data,error}=await admin.from('web_push_subscriptions').select('*').eq('user_id',owner).eq('enabled',true);
  if(error)throw error;
  const targets=(data||[]).filter(s=>type==='test'||type==='backup_success'||type==='backup_failure'||(type==='reminder'?s.reminders_on:s.transactions_on));
  const results=await Promise.all(targets.map(async s=>{
    const {push}=message(type,label,s.hide_amounts?'':amount,context);
    return sendToDevice(owner, s, {type,body:push.join(' · '),tag,statement:push,url:type.startsWith('backup')?'/SpendReserve/app/?route=settings&sub=data':'/SpendReserve/app/?route=records'});
  }));
  const delivered=results.filter(Boolean).length;
  const {title,body}=message(type,label,amount,context);
  await admin.from('notification_logs').insert({user_id:owner,type,title,body,status:delivered?'sent':'failed',data:{delivered,total:targets.length}});
  return {delivered,total:targets.length};
}

type PushSubscription = { id: string; endpoint: string; auth: string; p256dh: string };
async function sendToDevice(owner: string, s: PushSubscription, payload: Record<string, unknown>) {
    try{
      const url=new URL(s.endpoint);
      if(url.protocol!=='https:'||url.port||url.username||url.password||!(/^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/.test(url.hostname)))return false;
      await webpush.sendNotification({endpoint:s.endpoint,keys:{auth:s.auth,p256dh:s.p256dh}},JSON.stringify(payload),{TTL:3600,timeout:9000});
      return true;
    }catch(e){
      if([404,410].includes((e as {statusCode:number}).statusCode))await admin.from('web_push_subscriptions').delete().eq('id',s.id).eq('user_id',owner);
      return false;
    }
}

export async function sendFamilyRequestPush(recipient: string, requestId: string, invitation: boolean) {
  configure();
  const { data, error } = await admin.from('web_push_subscriptions').select('id,endpoint,auth,p256dh')
    .eq('user_id', recipient).eq('enabled', true);
  if (error) throw error;
  const title = invitation ? 'Family Connect invitation' : 'Family Connect request';
  const body = 'Open Notification history to review.';
  // The request transaction already wrote the inbox row. Push only goes to the
  // verified recipient’s subscribed devices and never creates a second row.
  await Promise.all((data || []).map(s => sendToDevice(recipient, s, {
    type: 'family_connect', title, body, statement: [title, body], tag: 'family-connect-' + requestId,
    url: '/SpendReserve/app/?route=settings&sub=inbox&request=' + encodeURIComponent(requestId),
  })));
}
