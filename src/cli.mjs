import { readFile } from 'node:fs/promises';
import { Store } from './store.mjs';
import { createServer } from './server.mjs';
import { demoDocument, parseConvertedDocument } from './documents.mjs';
import { importPackage, exportPackage } from './packages.mjs';

const database = process.env.PAPER_NOTES_DB || '.data/paper-notes.sqlite';
const [action='serve',...args] = process.argv.slice(2);
const db=new Store(database);

try {
  if (action==='serve') {
    const port=Number(process.env.PORT || 4178);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效。');
    const server=createServer(db);
    server.listen(port,'127.0.0.1',()=>console.log('Paper Notes http://127.0.0.1:'+port));
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close(()=>db.close()));
  } else {
    try {
      if (action==='demo' && !args.length) {
        console.log(JSON.stringify({document:'demo',sentences:db.importDocument(demoDocument())}));
      } else if (action==='import' && args.length===3) {
        const [slug,html,index]=args;
        const doc=parseConvertedDocument(slug,await readFile(html,'utf8'),JSON.parse(await readFile(index,'utf8')));
        console.log(JSON.stringify({document:slug,sentences:db.importDocument(doc)}));
      } else if (action==='package-import' && (args.length===2 || (args.length===3 && args[2]==='--attach-existing'))) {
        console.log(JSON.stringify(importPackage(db,args[0],args[1],args.length===3)));
      } else if (action==='package-export' && args.length===2) {
        console.log(JSON.stringify(exportPackage(db,args[0],args[1])));
      } else if (action==='pending' && !args.length) {
        console.log(JSON.stringify(db.pending(),null,2));
      } else if (action==='answer' && args.length===1 && /^\d+$/.test(args[0])) {
        process.stdin.setEncoding('utf8');
        let answer='';
        for await (const part of process.stdin) answer+=part;
        console.log(JSON.stringify(db.answer(Number(args[0]),answer),null,2));
      } else {
        throw new Error('用法：serve | demo | import <文档键> <HTML> <句子 JSON> | package-import <文档键> <论文包> [--attach-existing] | package-export <文档键> <论文包> | pending | answer <问题 ID>');
      }
    } finally { db.close(); }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}
