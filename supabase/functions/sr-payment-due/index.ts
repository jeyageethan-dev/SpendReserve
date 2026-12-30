import {admin,send,configure} from '../_shared/device-alerts.ts';
// Scheduled jobs authenticate with a single-use random database ticket, never a client-supplied account ID.
Deno.serve(async req=>{
  try{
    if(req.method==='GET')return Response.json({ready:Boolean(configure())});
    const {ticket}=await req.json();
    if(typeof ticket!=='string'||ticket.length!==36)return new Response(null,{status:401});
    const {data}=await admin.from('sr_due_tickets').update({claimed:true}).eq('ticket',ticket).eq('claimed',false).gt('created_at',new Date(Date.now()-300000).toISOString()).select('owner_id,due').maybeSingle();
    if(!data)return new Response(null,{status:401});
    await send(data.owner_id,'reminder','Payment due today','','due-'+data.due);
    return new Response(null,{status:204});
  }catch{return new Response(null,{status:400})}
});
