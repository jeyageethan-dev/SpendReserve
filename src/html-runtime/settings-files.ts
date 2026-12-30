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
export function printStatement(rows:Transaction[],currency:string){
  const win=window.open('','_blank');
  if(!win)throw Error('Allow pop-ups for PDF');
  win.opener=null;
  const doc=win.document;
  doc.title='SpendReserve — Transaction statement';
  const style=doc.createElement('style');
  style.textContent='@page{size:A4;margin:16mm}body{font:13px system-ui;color:#192638;margin:30px}h1{color:#326b56;font-size:22px}table{width:100%;border-collapse:collapse;table-layout:fixed}td,th{text-align:left;border-bottom:1px solid #ccd8d0;padding:9px 4px;overflow-wrap:anywhere}td:last-child,th:last-child{text-align:right}tr{break-inside:avoid}p{color:#46594f}button{padding:10px 14px;background:#326b56;color:white;border:0;border-radius:8px}@media print{button{display:none}body{margin:0}}';
  doc.head.append(style);
  const heading=doc.createElement('h1');heading.textContent='SpendReserve · Transaction statement';
  const info=doc.createElement('p');info.textContent=new Date().toLocaleDateString()+' · '+rows.length+' entries · '+currency;
  const save=doc.createElement('button');save.textContent='Print / Save as PDF';save.onclick=()=>win.print();
  const table=doc.createElement('table');
  const head=table.createTHead().insertRow();
  for(const title of ['Date','Category','Type','Notes','Amount']){const cell=doc.createElement('th');cell.textContent=title;head.append(cell)}
  const body=table.createTBody();
  for(const tx of [...rows].sort((a,b)=>b.date.localeCompare(a.date))){
    const row=body.insertRow();
    for(const text of [tx.date,tx.category,tx.salaryMovement||tx.type.replaceAll('_',' '),tx.notes||'',tx.amount.toLocaleString(undefined,{minimumFractionDigits:2})])row.insertCell().textContent=text;
  }
  doc.body.append(heading,info,save,table);
  win.print();
}
