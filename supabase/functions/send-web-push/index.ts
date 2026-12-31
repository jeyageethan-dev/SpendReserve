import {admin,send,configure} from '../_shared/device-alerts.ts';
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Content-Type':'application/json'};
Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers});
  try{
    const {data:{user},error}=await admin.auth.getUser((req.headers.get('Authorization')||'').replace(/^Bearer /i,''));
    if(error||!user)return new Response('Unauthorized',{headers,status:401});
    const input=await req.json();
    if(input.type==='config')return Response.json({publicKey:configure()},{headers});
    const labels:Record<string,string>={test:'Test notification',income:'Income received',expense:'Expense recorded',salary:'Salary received',lend:'Money lent',borrow:'Money borrowed',repay:'Payment recorded',batch:'New transactions saved',backup:'Backup needs attention',backup_success:'Backup completed successfully',backup_failure:'Backup failed — check Drive status',delete:'Transaction deleted'};
    if(!Object.hasOwn(labels,input.type))return new Response('Invalid alert',{headers,status:400});
    const amount=/^[A-Za-z₹$€£. ]{1,10} [0-9,.]{1,24}$/.test(input.amount)?input.amount:'';
    const field=(value:unknown)=>typeof value==='string'?value.trim().replace(/[\r\n]/g,' ').slice(0,48):'';
    const context={category:field(input.category),source:field(input.source),method:field(input.method),automatic:input.automatic===true};
    return Response.json(await send(user.id,input.type,labels[input.type],amount,String(input.tag||crypto.randomUUID()).slice(0,100),context),{headers});
  }catch{return new Response('Notifications unavailable',{status:503,headers})}
});
