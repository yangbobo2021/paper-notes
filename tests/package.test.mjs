import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.mjs';
import { exportPackage, importPackage } from '../src/packages.mjs';

const python=process.env.PAPER_NOTES_PYTHON || (process.platform==='win32' ? 'python' : 'python3');
const command=(...args)=>JSON.parse(execFileSync(python,['-B','tools/paperpack.py',...args],{encoding:'utf8'}));
const at=(second)=>`2026-01-01T00:00:0${second}.000Z`;

function demoPdf() {
  const stream='BT /F1 10 Tf 22 100 Td (Sample) Tj ET';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 140] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf='%PDF-1.4\n';
  const locations=objects.map((object,index)=>{
    const offset=pdf.length;
    pdf+=`${index+1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref=pdf.length;
  pdf+='xref\n0 6\n0000000000 65535 f \n';
  pdf+=locations.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
  return pdf+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

async function fixture(t) {
  const temp=await mkdtemp(join(tmpdir(),'paper-notes-package-test-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const directory=join(temp,'input');
  await mkdir(directory);
  const put=(name,data)=>writeFile(join(directory,name),JSON.stringify(data));
  const en={type:'text',text:'Sample',x:22,y:30,width:80,size:10,color:'#000000',
    anchors:['sentence-one'],starts:['sentence-one'],targets:['intro']};
  const zh={type:'element',tag:'h2',items:['示例'],roles:['zh-paper-sentence'],
    anchors:['sentence-one'],starts:['sentence-one'],targets:['intro']};
  const page=item=>[{number:1,width:200,height:140,items:[item]}];
  const layout={fonts:[],toc:[{id:'intro',label:'简介'}],views:{en:page(en),zh:page(zh)}};
  const rounds=[
    {id:'round-one',question:'@AI First?',askedAt:at(1),answer:'First answer',answeredAt:at(2),reviewedAt:at(3)},
    {id:'round-two',question:'@AI Then?',askedAt:at(3),answer:null,answeredAt:null,reviewedAt:null},
  ];
  const annotations=[
    {id:'note-one',sentenceId:'sentence-one',body:'@AI First?',version:4,createdAt:at(1),updatedAt:at(3),rounds},
    {id:'note-two',sentenceId:'sentence-one',body:'Ordinary',version:1,createdAt:at(1),updatedAt:at(1),rounds:[]},
  ];
  await Promise.all([
    writeFile(join(directory,'source.pdf'),demoPdf()),
    put('manifest.json',{format:'paper-notes',version:1,documentId:'original-test-paper',title:'Sample',titleZh:'示例'}),
    put('layout.json',layout),
    put('sentences.json',[{id:'sentence-one',en:'Sample',zh:'示例',page:1,endPage:1}]),
    put('annotations.json',annotations),
  ]);
  return {directory,put,layout,annotations,archive:join(temp,'test.papernotes'),exported:join(temp,'exported.papernotes')};
}

test('a producer can build from a PDF and typed layout and restore annotations in another installation',async t=>{
  const {directory,archive,exported,annotations}=await fixture(t);
  assert.equal(command('build',directory,archive).annotations,2);
  assert.equal(command('validate',archive).sentences,1);
  const db=new Store(':memory:',()=>at(4));
  const other=new Store(':memory:',()=>at(5));
  t.after(()=>{db.close();other.close();});
  assert.equal(importPackage(db,'paper',archive).status,'imported');
  assert.equal(importPackage(db,'paper',archive).status,'unchanged');
  assert.throws(()=>importPackage(db,'duplicate',archive),{status:409});
  assert.match(db.document('paper').markup,/--page-width:200;--page-height:140/);
  assert.match(db.document('paper').markup,/data-paper-first="sentence-one"/);
  const [a,b]=db.notes('paper');
  assert.equal(a.status,'pending_answer');
  assert.equal(a.rounds[0].reviewed_at,at(3));
  assert.equal(b.status,'ordinary');
  assert.equal(db.pending()[0].history[0].answer,'First answer');
  await writeFile(exported,db.db.prepare('SELECT archive FROM document_packages').get().archive);
  assert.deepEqual(command('decode',exported).annotations,[]);

  db.answer(a.rounds[1].id,'Follow-up answer');
  assert.throws(()=>importPackage(db,'paper',archive),{status:409});
  db.createNote('paper','sentence-one','Another paragraph');
  exportPackage(db,'paper',exported);
  const snapshot=command('decode',exported).annotations;
  assert.equal(snapshot[0].id,annotations[0].id);
  assert.equal(snapshot[0].rounds[1].id,annotations[0].rounds[1].id);
  assert.equal(snapshot[0].rounds[1].answer,'Follow-up answer');
  assert.equal(importPackage(other,'paper',exported).status,'imported');
  assert.equal(other.notes('paper')[0].status,'pending_review');
  assert.equal(other.notes('paper').length,3);
  assert.equal(importPackage(other,'paper',exported).status,'unchanged');
});

test('validation rejects missing anchors and modified archive bytes',async t=>{
  const {directory,put,archive,exported,layout}=await fixture(t);
  command('build',directory,archive);
  const corrupt=`from zipfile import ZipFile
import sys
with ZipFile(sys.argv[1]) as src, ZipFile(sys.argv[2], 'w') as dest:
 for entry in src.infolist():
  raw = src.read(entry)
  dest.writestr(entry.filename, raw + b'x' if entry.filename == 'source.pdf' else raw)`;
  execFileSync(python,['-B','-c',corrupt,archive,exported]);
  const mismatch=spawnSync(python,['-B','tools/paperpack.py','validate',exported],{encoding:'utf8'});
  assert.equal(mismatch.status,1);
  assert.match(mismatch.stderr,/checksum mismatch for source.pdf/);
  const db=new Store(':memory:');
  t.after(()=>db.close());
  assert.throws(()=>importPackage(db,'broken',exported),{status:400});
  assert.deepEqual(db.documents(),[]);

  delete layout.views.zh[0].items[0].starts;
  await put('layout.json',layout);
  const rejected=spawnSync(python,['-B','tools/paperpack.py','build',directory,exported],{encoding:'utf8'});
  assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/zh is missing sentence or section anchors/);
});
