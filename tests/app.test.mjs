import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const { Store } = await import('../src/store.mjs');
const { createServer } = await import('../src/server.mjs');
const { demoDocument, parseConvertedDocument } = await import('../src/documents.mjs');

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'paper-notes-test-'));
  const path = join(folder, 'test.sqlite');
  t.after(() => rm(folder, {recursive:true, force:true}));
  let time = Date.UTC(2026, 0, 1);
  const db = new Store(path, () => new Date(time += 1000).toISOString());
  db.importDocument(demoDocument('one'));
  db.importDocument(demoDocument('two'));
  return {db, path};
}

test('running server isolates same sentence ID by document and guards stale updates', async t => {
  const {db} = await setup(t);
  const server = createServer(db);
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(async () => { await new Promise(resolve=>server.close(resolve)); db.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (method, path, data) => {
    const response = await fetch(base + path, data === undefined ? {method} : {
      method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
    });
    return [response.status, await response.json()];
  };
  assert.match(await (await fetch(base+'/p/one')).text(), /data-paper-view="paper-zh"/);
  assert.deepEqual((await request('GET','/api/doc/one/notes'))[1], []);
  const [status, note] = await request('POST','/api/doc/one/notes',{sentence_id:'demo-s1',body:'First note'});
  assert.equal(status,201);
  assert.equal((await request('POST','/api/doc/one/notes',{sentence_id:'unknown',body:'Wrong sentence'}))[0],404);
  assert.deepEqual((await request('GET','/api/doc/two/notes'))[1], []);
  assert.equal((await request('PATCH','/api/doc/two/notes/'+note.id,{version:1,body:'Cross-document'}))[0],404);
  const [, updated] = await request('PATCH','/api/doc/one/notes/'+note.id,{version:1,body:'Updated'});
  assert(updated.updated_at > note.updated_at);
  assert.equal((await request('PATCH','/api/doc/one/notes/'+note.id,{version:1,body:'Stale'}))[0],409);
  assert.equal((await request('GET','/api/doc/one/notes'))[1][0].body,'Updated');
  const [, peer] = await request('POST','/api/doc/one/notes',{sentence_id:'demo-s1',body:'Peer note'});
  const [, neighbor] = await request('POST','/api/doc/one/notes',{sentence_id:'demo-s2',body:'Another sentence'});
  assert.equal((await request('DELETE','/api/doc/one/notes/'+updated.id,{version:updated.version}))[0],200);
  assert.deepEqual((await request('GET','/api/doc/one/notes'))[1].map(n=>n.id),[peer.id,neighbor.id]);

  const [,asked]=await request('POST','/api/doc/one/notes',{sentence_id:'demo-s1',body:'@AI Initial question'});
  const questionPath='/api/doc/one/notes/'+asked.id+'/question';
  const edit={version:asked.version,round_id:asked.rounds[0].id,body:'@AI Updated question'};
  assert.equal((await request('PATCH',questionPath.replace('/one/','/two/'),edit))[0],404);
  assert.equal((await request('PATCH',questionPath,{...edit,body:'Missing mention'}))[0],400);
  const [editedStatus,replaced]=await request('PATCH',questionPath,edit);
  assert.equal(editedStatus,200);
  assert.equal(replaced.body,edit.body);
  assert.equal(replaced.rounds[0].question,edit.body);
  assert(replaced.updated_at>asked.updated_at);
  assert.equal((await request('PATCH',questionPath,edit))[0],409);
  assert.throws(()=>db.answer(edit.round_id,'An obsolete answer'),{status:404});
  const answered=db.answer(replaced.rounds[0].id,'Current answer');
  const rewrite={version:answered.version,round_id:answered.rounds[0].id,body:'@AI Rewrite history'};
  assert.equal((await request('PATCH',questionPath,rewrite))[0],409);
  assert.equal((await request('PATCH',questionPath.replace('/question',''),rewrite))[0],409);
  assert.deepEqual(db.getNote('one',asked.id),answered);
});

test('SQLite persists AI questions, prevents duplicate answers, and keeps review history', async t => {
  const {db,path} = await setup(t);
  const asked = db.createNote('one','demo-s1','@AI Why does this hold?');
  const second = db.createNote('two','demo-s1','@AI Another document');
  assert.equal(asked.status,'pending_answer');
  assert.equal(db.pending().length,2);
  assert.equal(db.pending().find(q=>q.slug==='two').note_id,second.id);
  const answer = db.answer(asked.rounds[0].id,'First answer');
  assert(answer.updated_at > asked.updated_at);
  assert.equal(answer.status,'pending_review');
  assert.throws(()=>db.answer(asked.rounds[0].id,'Duplicate'), {status:409});
  const continued = db.followUp('one',asked.id,answer.version,'@AI What about the boundary?');
  assert(continued.updated_at > answer.updated_at);
  assert.equal(continued.status,'pending_answer');
  assert.equal(continued.rounds[0].question,asked.body);
  assert.equal(continued.rounds[0].answer,'First answer');
  assert(continued.rounds[0].reviewed_at);
  assert.throws(()=>db.followUp('one',asked.id,continued.version,'@AI Another one'),{status:409});
  const firstEdit = db.editQuestion('one',asked.id,continued.version,continued.rounds[1].id,'@AI Clarify the boundary');
  assert(firstEdit.updated_at>continued.updated_at);
  assert.throws(()=>db.editQuestion('one',asked.id,firstEdit.version,firstEdit.rounds[0].id,'@AI Change the first round'),{status:409});
  const nextEdit = db.editQuestion('one',asked.id,firstEdit.version,firstEdit.rounds[1].id,'@AI What is the exact boundary?');
  assert.deepEqual(db.editQuestion('one',asked.id,nextEdit.version,nextEdit.rounds[1].id,nextEdit.rounds[1].question),nextEdit);
  assert.deepEqual(nextEdit.rounds[0],continued.rounds[0]);
  assert.deepEqual(db.pending().filter(row=>row.note_id===asked.id).map(row=>row.question),['@AI What is the exact boundary?']);
  assert.throws(()=>db.answer(continued.rounds[1].id,'Obsolete answer'),{status:404});
  assert.throws(()=>db.answer(firstEdit.rounds[1].id,'Another obsolete answer'),{status:404});
  const answered = db.answer(nextEdit.rounds[1].id,'Second answer');
  const reviewed = db.review('one',asked.id,answered.version);
  assert(reviewed.updated_at > answered.updated_at);
  assert.equal(reviewed.status,'reviewed');
  assert.throws(()=>db.editQuestion('one',asked.id,reviewed.version,reviewed.rounds[1].id,'@AI Too late'),{status:409});
  assert.equal(db.pending().length,1);
  db.close();
  const reopened = new Store(path);
  try {
    assert.deepEqual(reopened.getNote('one',asked.id).rounds,reviewed.rounds);
    assert.equal(reopened.getNote('one',asked.id).body,asked.body);
    assert.equal(reopened.pending()[0].note_id,second.id);
    reopened.deleteNote('two',second.id,second.version);
    assert.deepEqual(reopened.pending(),[]);
    assert.equal(reopened.getNote('one',asked.id).id,asked.id);
  } finally { reopened.close(); }
});

test('the first mixed-case mention captures a question and deleting its note also deletes answered rounds', async t => {
  const {db,path}=await setup(t);
  t.after(()=>db.close());
  const plain=db.createNote('one','demo-s1','Plain observation');
  assert.equal(plain.status,'ordinary');
  assert.deepEqual(plain.rounds,[]);
  assert.deepEqual(db.pending(),[]);
  assert.equal(plain.created_at,plain.updated_at);

  const asked=db.editNote('one',plain.id,plain.version,'@aI Why did this change?');
  assert(asked.updated_at>plain.updated_at);
  assert.equal(asked.status,'pending_answer');
  const edited=db.editQuestion('one',plain.id,asked.version,asked.rounds[0].id,'Edited commentary @AI');
  assert.equal(edited.rounds.length,1);
  assert.equal(db.pending().length,1);
  assert.equal(db.pending()[0].question,edited.body);
  const answer=db.answer(edited.rounds[0].id,'An answer');
  const neighboring=db.createNote('one','demo-s1','Keep this one');
  db.deleteNote('one',plain.id,answer.version);
  assert.deepEqual(db.notes('one').map(n=>n.id),[neighboring.id]);
  const query=new DatabaseSync(path,{readOnly:true});
  try {
    assert.equal(query.prepare('SELECT count(*) AS count FROM rounds WHERE note_id=?').get(plain.id).count,0);
  } finally { query.close(); }
});

test('converted HTML import associates both paper views with original sentence IDs', () => {
  const fixture=demoDocument('data');
  const converted='<style>.paper-word{color:inherit}</style><main id="paper-reader" tabindex="-1">'+fixture.markup+'</main>';
  const doc=parseConvertedDocument('work',converted,{title:'Paper',title_zh:'论文',pairs:fixture.sentences});
  assert.deepEqual(doc.sentences,fixture.sentences);
  assert.match(doc.markup,/data-paper-view="paper"/);
  assert.throws(()=>parseConvertedDocument('work',converted,{title:'Paper',title_zh:'论文',pairs:[{id:'missing',en:'x',zh:'x'}]}),/missing/);
});
