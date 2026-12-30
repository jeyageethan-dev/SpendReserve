import type { Transaction } from '../types/finance';

const header='id,date,time,type,category,amount,paymentMethod,notes,salarySource';
export function quote(s:string) {
  return '"'+(/^[\s]*[=+@\-]|^[\t\r\n']/.test(s)?"'":"")+s.replace(/"/g,'""')+'"';
}
export const columns=header.split(",");
export function tabular(rows:Transaction[]) {
  const plain=rows.filter(t=>!t.salaryPrincipalId&&!t.salaryMovement&&!t.isCarryForward&&t.salaryCashAmount===undefined&&!t.receiptImage&&!t.receiptMetadata);
  return plain.map(t=>[t.id,t.date,t.time||'',t.type,t.category,String(t.amount),t.paymentMethod,t.notes||'',t.salarySource||'']);
}
export function exportCsv(rows:Transaction[]){
  const lines=tabular(rows).map(row=>row.map(quote).join(','));
  return {count:lines.length,body:[header,...lines].join('\r\n')};
}
export function importCsv(raw:string,existing:Transaction[]) {
  if(raw.length>2_000_000)throw Error('File exceeds 2 MB.');
  const input=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  if(input.split('\n',1)[0]!==header)throw Error('Use the SpendReserve CSV column headings.');
  const rows:Transaction[]=[],ids=new Set(existing.map(t=>t.id));
  let skipped=0,fields:string[]=[],value='',quoted=false,closed=false;
  for(let i=header.length+1;i<=input.length;i++){
    const ch=input[i]??'\n';
    if(quoted){
      if(ch!=='"')value+=ch;
      else if(input[i+1]==='"'){value+='"';i++}
      else {quoted=false;closed=true}
      continue;
    }
    if(ch!==','&&ch!=='\n'){
      if(closed)throw Error('Invalid CSV quoting.');
      if(ch==='"'){if(value)throw Error('Invalid CSV field.');quoted=true}
      else value+=ch;
      continue;
    }
    if(ch==='\n'&&!fields.length&&!value&&!closed)continue;
    fields.push(value.replace(/^'(?='|\s*[=+@\-]|[\t\n])/,''));
    value='';closed=false;
    if(fields.length>9)throw Error('Too many columns.');
    if(ch===',')continue;
    const [id,date,time,type,category,amount,paymentMethod,notes,source]=fields;
    if(fields.length!==9||!/^[\w:-]{1,128}$/.test(id)||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||
      (time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||
      (type!=='cash_added'&&type!=='cash_expense'&&type!=='card_expense')||
      (paymentMethod!=='Cash'&&paymentMethod!=='Card'&&paymentMethod!=='Bank Transfer')||
      (type==='card_expense'&&paymentMethod!=='Card')||(type==='cash_expense'&&paymentMethod!=='Cash')||
      (type==='cash_added'&&paymentMethod==='Card')||!category.trim()||category.length>100||notes.length>2000||
      !/^\d{1,10}(\.\d{1,2})?$/.test(amount)||Number(amount)<=0||(source&&source!=='General'&&source!=='Salary'))throw Error('Invalid transaction. Check dates, amounts and payment types.');
    fields=[];
    if(ids.has(id)){skipped++;continue}
    ids.add(id);
    rows.push({id,date,time:time||undefined,type,category,amount:Number(amount),paymentMethod,notes,createdAt:Date.now(),salarySource:source==='General'||source==='Salary'?source:undefined});
    if(rows.length>5000)throw Error('Import up to 5,000 rows at a time.');
  }
  if(quoted)throw Error('Unclosed quoted field.');
  return {rows,skipped};
}
