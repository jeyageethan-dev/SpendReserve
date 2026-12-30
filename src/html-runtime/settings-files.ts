import {columns,tabular,quote} from './settings-csv';
import type {Transaction} from '../types/finance';

export async function spreadsheet(rows:Transaction[]){
  const {default:write}=await import('write-excel-file');
  const cells=[columns,...tabular(rows)].map((row,r)=>row.map((value,c)=>
    r&&c===5?{type:Number,value:Number(value)}:{type:String,value,fontWeight:r?undefined:'bold' as const}));
  return write(cells,{sheet:'Transactions',columns:[38,15,10,19,25,16,20,40,16].map(width=>({width}))});
}
export async function readWorkbook(file:File){
  const {default:read}=await import('read-excel-file');
  const data=await read(await file.arrayBuffer());
  if(data.length>5001||data[0]?.join(',')!==columns.join(','))throw Error('Invalid workbook');
  return [columns.join(','),...data.slice(1).map(row=>row.map((value,i)=>{
    if(value instanceof Date)return quote(value.toISOString().slice(0,10));
    if(i===5&&typeof value==='number')return quote(String(value));
    return quote(String(value??''));
  }).join(','))].join('\n');
}
import type {LendItem} from '../types/finance';
import {smartWalletOverview} from '../lib/smartWallets';
import {isInternalMovement} from '../lib/salaryLedger';

const movement=(t:Transaction)=>t.isCarryForward||isInternalMovement(t)||/yesterday balance continued/i.test(t.notes||'')&&t.type==='cash_added'
  ?0:Math.round(t.amount*100)*(t.type==='cash_added'?1:-1);

export function statementData(all:Transaction[],month:string){
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('Invalid month');
  const previous=new Date(month+'-01T00:00Z');
  previous.setUTCMonth(previous.getUTCMonth()-1);
  const prev=previous.toISOString().slice(0,7);
  const rows=all.filter(t=>t.date.startsWith(month+'-')).sort((a,b)=>a.date.localeCompare(b.date)||(a.time||'').localeCompare(b.time||'')||a.createdAt-b.createdAt);
  let balance=0,income=0,spent=0,cash=0,last=0;
  const categories=new Map<string,number>();
  for(const t of all)if(t.date.slice(0,7)<month){
    const v=movement(t);balance+=v;
    if(t.date.startsWith(prev)&&v<0)last-=v;
  }
  const opening=balance;
  const ledger=rows.map(t=>{
    const v=movement(t);
    if(v<0){
      spent-=v;
      if(t.type==='cash_expense'&&t.paymentMethod==='Cash')cash-=v;
      categories.set(t.category,(categories.get(t.category)||0)-v);
    }else income+=v;
    balance+=v;
    return {t,v,balance};
  });
  return {ledger,opening,balance,income,spent,cash,last,top:[...categories].sort((a,b)=>b[1]-a[1]).slice(0,5)};
}

export function printStatement(all:Transaction[],currency:string,month:string,loans:LendItem[],owner:string){
  const report=statementData(all,month);
  const {ledger,opening,balance,income,spent,cash,last,top}=report;
  const wallets=smartWalletOverview(all.filter(t=>t.date.slice(0,7)<=month));
  const due=(type:LendItem['type'])=>loans.filter(l=>l.type===type&&l.status==='pending').reduce((s,l)=>s+Math.max(0,Math.round((l.amount-(l.settledAmount||0))*100)),0);
  const fmt=(n:number)=>(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const period=new Date(month+'-01T00:00Z').toLocaleString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
  const win=window.open('','_blank');
  if(!win)throw Error('Allow pop-ups for PDF');
  win.opener=null;
  const doc=win.document;
  doc.title='SpendReserve — '+period;
  function add<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text='',cls=''){
    const el=doc.createElement(tag);el.className=cls;el.textContent=text;parent.append(el);return el;
  }
  add(doc.head,'style',`
    @page{size:A4;margin:12mm}*{box-sizing:border-box}body{margin:0;background:#e3e9e5;color:#193128;font:13px system-ui;font-variant-numeric:tabular-nums}
    section{background:white;margin:18px auto;padding:12mm;width:210mm;min-height:295mm;display:flex;flex-direction:column}
    header,footer,.row,article{display:flex;justify-content:space-between;align-items:center;gap:12px}
    header{color:#23664d;border-bottom:2px solid;padding-bottom:12px;font-size:16px;font-weight:700}
    img{width:25px;vertical-align:middle;margin-right:6px}h1{margin:20px 0 5px;font-size:24px}h2{font-size:14px;margin:22px 0 6px}
    .row{padding:9px 0;border-bottom:1px solid #dce6e0}.row span{max-width:70%;overflow-wrap:anywhere}
    article{background:#e7f0eb;margin:16px 0;padding:18px;border-radius:10px}article b{display:block;font-size:17px;margin-top:5px}
    main{display:grid;grid-template-columns:1fr 1fr;gap:26px}footer{margin-top:auto;padding-top:15px;color:#576960}
    table{border-collapse:collapse;margin-top:16px;width:100%;table-layout:fixed;font-size:11px}
    td,th{text-align:left;padding:9px 3px;border-bottom:1px solid #dce6e0;overflow-wrap:anywhere}
    th{background:#e7f0eb}td:nth-child(n+5),th:nth-child(n+5){text-align:right}th:first-child{width:6%}th:nth-child(2){width:22%}
    button{display:block;margin:16px auto;background:#326b56;border:none;padding:12px 24px;color:white;border-radius:8px}
    @media print{button{display:none}body{background:white}section{width:auto;margin:0;padding:0;min-height:269mm;break-after:page}section:last-child{break-after:auto}tr{break-inside:avoid}*{print-color-adjust:exact}}
  `);
  add(doc.body,'button','Print / Save as PDF').onclick=()=>win.print();
  const pages=1+Math.ceil(ledger.length/15);
  const page=(n:number)=>{
    const el=add(doc.body,'section'),head=add(el,'header');
    const brand=add(head,'div');add(brand,'img').src=new URL('/SpendReserve/sr-light-padded.png',location.origin).href;brand.append('SpendReserve');
    add(head,'span',period+' · '+currency);
    add(el,'h1',n===1?'Monthly overview':'Transaction details');
    add(el,'div',owner.slice(0,75));return el;
  };
  function row(el:HTMLElement,name:string,value:number){
    const line=add(el,'div','','row');add(line,'span',name.slice(0,45));add(line,'b',fmt(value));
  }
  function foot(el:HTMLElement,n:number){
    const f=add(el,'footer');add(f,'span','Generated '+new Date().toLocaleDateString('en-GB'));add(f,'span',n+' / '+pages);
  }
  const first=page(1),metrics=add(first,'article');
  for(const [label,n] of [['Income',income],['Expenses',spent],['Net flow',income-spent]] as const)add(add(metrics,'div',label),'b',fmt(n));
  row(first,'Opening cumulative net flow',opening);row(first,'Closing cumulative net flow',balance);
  const grid=add(first,'main'),left=add(grid,'div'),right=add(grid,'div');
  add(left,'h2','Wallets at period end');
  wallets.filter(w=>w.metric==='balance').forEach(w=>row(left,w.name,Math.round(w.balance*100)));
  add(left,'h2','Spending by method');row(left,'Cash',cash);row(left,'Card & digital',spent-cash);
  add(right,'h2','Top spending categories');
  for(const [name,n] of top)row(right,name,n);
  if(!top.length)add(right,'p','No expenses');
  add(right,'h2','Compared with previous month');row(right,'Previous expenses',last);row(right,'Change in spending',spent-last);
  add(first,'h2','Lend & borrow · current outstanding at export');
  row(first,'To collect',due('lent'));row(first,'To repay',due('borrowed'));
  add(first,'p',ledger.length+' records · Running net flow excludes carry-forwards and internal movements. Wallets reflect tracked funds separately.');
  foot(first,1);
  for(let i=0;i<ledger.length;i+=15){
    const el=page(2+i/15),table=add(el,'table'),head=add(add(table,'thead'),'tr');
    for(const col of ['Day','Description','Category','Method','Income','Expense','Running net'])add(head,'th',col);
    const body=add(table,'tbody');
    for(const {t,v,balance:total} of ledger.slice(i,i+15)){
      const tr=add(body,'tr');
      for(const val of [t.date.slice(8),t.notes||t.salaryMovement||'—',t.category,t.paymentMethod,v>0?fmt(v):'—',v<0?fmt(-v):'—',fmt(total)])add(tr,'td',val.length>25?val.slice(0,24)+'…':val);
    }
    if(i+15>=ledger.length)row(el,'Closing cumulative net flow',balance);
    foot(el,2+i/15);
  }
}
