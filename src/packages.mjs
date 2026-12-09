import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { AppError, validSlug } from './store.mjs';

const python=process.env.PAPER_NOTES_PYTHON || (process.platform==='win32' ? 'python' : 'python3');
const codec = fileURLToPath(new URL('../tools/paperpack.py',import.meta.url));

function runCodec(args, input) {
  try {
    return JSON.parse(execFileSync(python,['-B',codec,...args],{
      input, encoding:'utf8', stdio:['pipe','pipe','pipe'],maxBuffer:256*1024*1024,
    }));
  } catch (error) {
    throw new AppError(400, error.stderr?.trim() || error.message);
  }
}

function temporaryArchive(bytes, work) {
  const directory=mkdtempSync(join(tmpdir(),'paper-notes-package-'));
  try {
    const path=join(directory,'input.papernotes');
    writeFileSync(path,bytes);
    return work(path);
  } finally {
    rmSync(directory,{recursive:true,force:true});
  }
}

function portableId(db, table, id, assign=false) {
  const existing=db.prepare(`SELECT portable_id FROM ${table} WHERE local_id=?`).get(id);
  if (existing) return existing.portable_id;
  if (!assign) return null;
  const key=randomUUID();
  db.prepare(`INSERT INTO ${table}(local_id,portable_id) VALUES(?,?)`).run(id,key);
  return key;
}

function portableNotes(store, notes, assign=false) {
  return notes.map(note=>({
    id:portableId(store.db,'portable_note_ids',note.id,assign),
    sentenceId:note.sentence_id,body:note.body,version:note.version,
    createdAt:note.created_at,updatedAt:note.updated_at,
    rounds:note.rounds.map(turn=>({
      id:portableId(store.db,'portable_round_ids',turn.id,assign),
      question:turn.question,askedAt:turn.asked_at,answer:turn.answer,
      answeredAt:turn.answered_at,reviewedAt:turn.reviewed_at,
    })),
  }));
}

function withoutIds(notes) {
  return notes.map(({id,rounds,...note})=>({
    ...note,rounds:rounds.map(({id,...turn})=>turn),
  }));
}

function associateNotes(db, existing, incoming) {
  const noteId=db.prepare('INSERT INTO portable_note_ids(local_id,portable_id) VALUES(?,?)');
  const roundId=db.prepare('INSERT INTO portable_round_ids(local_id,portable_id) VALUES(?,?)');
  for (const [index,note] of existing.entries()) {
    const restored=incoming[index];
    noteId.run(note.id,restored.id);
    note.rounds.forEach((round,i)=>roundId.run(round.id,restored.rounds[i].id));
  }
}

function restoreNotes(db, slug, annotations) {
  const noteInsert=db.prepare('INSERT INTO notes(document,sentence_id,body,version,created_at,updated_at) VALUES(?,?,?,?,?,?)');
  const roundInsert=db.prepare('INSERT INTO rounds(note_id,question,asked_at,answer,answered_at,reviewed_at) VALUES(?,?,?,?,?,?)');
  const saved=annotations.map(note=>{
    const {lastInsertRowid:id}=noteInsert.run(slug,note.sentenceId,note.body,note.version,note.createdAt,note.updatedAt);
    const rounds=note.rounds.map(round=>({
      id:roundInsert.run(id,round.question,round.askedAt,round.answer,round.answeredAt,round.reviewedAt).lastInsertRowid,
    }));
    return {id,rounds};
  });
  associateNotes(db,saved,annotations);
}

export function importPackage(store, slug, path, attach=false) {
  if (!validSlug(slug)) throw new AppError(400,'文档键使用小写字母、数字和连字符。');
  const {documentId,sourceHash,edition,document,annotations,content}=temporaryArchive(readFileSync(path),input=>{
    const decoded=runCodec(['decode',input]);
    const contentPath=join(dirname(input),'content.papernotes');
    runCodec(['replace-annotations',input,contentPath],'[]');
    return {...decoded,content:readFileSync(contentPath)};
  });
  const figures={document:slug,pages:document.pages,sentences:document.sentences.length,annotations:annotations.length};
  return store.transaction(()=>{
    const db=store.db;
    const other=db.prepare('SELECT slug FROM document_packages WHERE (document_id=? OR source_hash=?) AND slug<>?')
      .get(documentId,sourceHash,slug);
    if (other) throw new AppError(409,'此论文包已关联到其他文档：'+other.slug);
    const existingPackage=db.prepare('SELECT document_id,edition FROM document_packages WHERE slug=?').get(slug);
    if (existingPackage) {
      if (existingPackage.document_id===documentId && existingPackage.edition===edition &&
          isDeepStrictEqual(portableNotes(store,store.notes(slug)),annotations)) return {...figures,status:'unchanged'};
      throw new AppError(409,'同一文档已有不同版面或批注，请先处理冲突。');
    }
    const legacy=db.prepare('SELECT 1 FROM documents WHERE slug=?').get(slug);
    if (legacy && !attach) throw new AppError(409,'已有旧版文档，需要显式附加论文包。');
    if (attach && !legacy) throw new AppError(404,'找不到要附加的旧版文档。');
    if (legacy) {
      const current=store.document(slug).sentences.map(row=>({...row}));
      const notes=store.notes(slug);
      if (!isDeepStrictEqual(current,document.sentences) ||
          !isDeepStrictEqual(withoutIds(portableNotes(store,notes)),withoutIds(annotations)))
        throw new AppError(409,'旧版论文的句子或已保存批注与包不一致，数据保持原样。');
      associateNotes(db,notes,annotations);
    }
    store.writeDocument({...document,slug});
    if (!legacy) restoreNotes(db,slug,annotations);
    db.prepare('INSERT INTO document_packages(slug,document_id,source_hash,edition,archive) VALUES(?,?,?,?,?)')
      .run(slug,documentId,sourceHash,edition,content);
    return {...figures,status:legacy ? 'attached' : 'imported'};
  });
}

export function exportPackage(store, slug, output) {
  const {archive,annotations}=store.transaction(()=>{
    const source=store.db.prepare('SELECT archive FROM document_packages WHERE slug=?').get(slug);
    if (!source) throw new AppError(404,'这篇论文需要先附加包含原始 PDF 的论文包。');
    return {archive:source.archive,annotations:portableNotes(store,store.notes(slug),true)};
  });
  return temporaryArchive(archive,path=>runCodec(['replace-annotations',path,resolve(output)],JSON.stringify(annotations)));
}
