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
export async function send(owner:string,type:string,label:string,amount:string,tag:string){
  configure();
  const {data,error}=await admin.from('web_push_subscriptions').select('*').eq('user_id',owner).eq('enabled',true);
  if(error)throw error;
  const targets=(data||[]).filter(s=>type==='test'||type==='backup_success'||type==='backup_failure'||(type==='reminder'?s.reminders_on:s.transactions_on));
  const results=await Promise.all(targets.map(async s=>{
    try{
      const url=new URL(s.endpoint);
      if(url.protocol!=='https:'||url.port||url.username||url.password||!(/^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/.test(url.hostname)))return false;
      const body=s.hide_amounts||!amount?label:label+' · '+amount;
      await webpush.sendNotification({endpoint:s.endpoint,keys:{auth:s.auth,p256dh:s.p256dh}},JSON.stringify({type,body,tag}),{TTL:3600,timeout:9000});
      return true;
    }catch(e){
      if([404,410].includes((e as {statusCode:number}).statusCode))await admin.from('web_push_subscriptions').delete().eq('id',s.id).eq('user_id',owner);
      return false;
    }
  }));
  const delivered=results.filter(Boolean).length;
  if(targets.length)await admin.from('notification_logs').insert({user_id:owner,type,title:'SpendReserve',body:label,status:delivered?'sent':'failed',data:{delivered,total:targets.length}});
  return {delivered,total:targets.length};
}
