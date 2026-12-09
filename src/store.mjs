import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const validSlug = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const aiMention = /@AI(?![a-z0-9_])/i;

function text(value) {
  if (typeof value !== 'string' || !value.trim()) throw new AppError(400, '请输入内容。');
  return value.trim();
}

export class Store {
  constructor(file, clock = () => new Date().toISOString()) {
    if (file !== ':memory:') mkdirSync(dirname(file), {recursive:true});
    this.db = new DatabaseSync(file);
    this.clock = clock;
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS documents (
        slug TEXT PRIMARY KEY, title TEXT NOT NULL, title_zh TEXT NOT NULL,
        markup TEXT NOT NULL, styles TEXT NOT NULL, toc TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sentences (
        document TEXT NOT NULL REFERENCES documents(slug) ON DELETE CASCADE,
        id TEXT NOT NULL, position INTEGER NOT NULL, en TEXT NOT NULL, zh TEXT NOT NULL,
        PRIMARY KEY(document,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, document TEXT NOT NULL, sentence_id TEXT NOT NULL,
        body TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(document,sentence_id) REFERENCES sentences(document,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS notes_document ON notes(document,sentence_id);
      CREATE TABLE IF NOT EXISTS rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        question TEXT NOT NULL, asked_at TEXT NOT NULL,
        answer TEXT, answered_at TEXT, reviewed_at TEXT,
        CHECK ((answer IS NULL AND answered_at IS NULL AND reviewed_at IS NULL)
          OR (answer IS NOT NULL AND answered_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS rounds_note ON rounds(note_id,id);
      CREATE TABLE IF NOT EXISTS document_packages (
        slug TEXT PRIMARY KEY REFERENCES documents(slug) ON DELETE CASCADE,
        document_id TEXT NOT NULL UNIQUE, source_hash TEXT NOT NULL UNIQUE, edition TEXT NOT NULL,
        archive BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS portable_note_ids (
        local_id INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        portable_id TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS portable_round_ids (
        local_id INTEGER PRIMARY KEY REFERENCES rounds(id) ON DELETE CASCADE,
        portable_id TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_round ON rounds(note_id) WHERE answer IS NULL;
    `);
  }

  close() { this.db.close(); }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  importDocument(doc) {
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM document_packages WHERE slug=?').get(doc.slug))
        throw new AppError(409, '已关联论文包，请使用论文包入口。');
      return this.writeDocument(doc);
    });
  }

  writeDocument(doc) {
    if (!validSlug(doc.slug) || !Array.isArray(doc.sentences) || !doc.sentences.length)
      throw new AppError(400, '文档键或句子索引无效。');
    const ids = new Set(doc.sentences.map(s => s.id));
    if (ids.size !== doc.sentences.length) throw new AppError(400, '句子 ID 重复。');

    for (const row of this.db.prepare('SELECT DISTINCT sentence_id FROM notes WHERE document=?').all(doc.slug)) {
      if (!ids.has(row.sentence_id)) throw new AppError(409, '新版本缺少已关联备注的句子：' + row.sentence_id);
    }
    this.db.prepare(`
      INSERT INTO documents(slug,title,title_zh,markup,styles,toc) VALUES (?,?,?,?,?,?)
      ON CONFLICT(slug) DO UPDATE SET title=excluded.title,title_zh=excluded.title_zh,
        markup=excluded.markup,styles=excluded.styles,toc=excluded.toc
    `).run(doc.slug, text(doc.title), text(doc.title_zh), doc.markup, doc.styles, JSON.stringify(doc.toc));
    const put = this.db.prepare(`
      INSERT INTO sentences(document,id,position,en,zh) VALUES(?,?,?,?,?)
      ON CONFLICT(document,id) DO UPDATE SET position=excluded.position,en=excluded.en,zh=excluded.zh
    `);
    for (const [index, s] of doc.sentences.entries()) put.run(doc.slug, s.id, index, s.en, s.zh);
    const drop = this.db.prepare('DELETE FROM sentences WHERE document=? AND id=?');
    for (const row of this.db.prepare('SELECT id FROM sentences WHERE document=?').all(doc.slug)) {
      if (!ids.has(row.id)) drop.run(doc.slug,row.id);
    }
    return doc.sentences.length;
  }

  documents() {
    return this.db.prepare('SELECT slug,title,title_zh FROM documents ORDER BY rowid').all();
  }

  document(slug) {
    const doc = this.db.prepare('SELECT * FROM documents WHERE slug=?').get(slug);
    if (!doc) throw new AppError(404, '找不到文档。');
    return {...doc, toc:JSON.parse(doc.toc),
      sentences:this.db.prepare('SELECT id,en,zh FROM sentences WHERE document=? ORDER BY position').all(slug)};
  }

  noteRow(slug, id) {
    const row = this.db.prepare('SELECT * FROM notes WHERE document=? AND id=?').get(slug,id);
    if (!row) throw new AppError(404, '找不到备注。');
    return row;
  }

  rounds(id) {
    return this.db.prepare('SELECT * FROM rounds WHERE note_id=? ORDER BY id').all(id);
  }

  noteWithRounds(row) {
    const rounds = this.rounds(row.id);
    const last = rounds.at(-1);
    const status = !last ? 'ordinary' : last.answer === null ? 'pending_answer'
      : last.reviewed_at === null ? 'pending_review' : 'reviewed';
    return {...row, rounds, status};
  }

  getNote(slug, id) {
    return this.noteWithRounds(this.noteRow(slug,id));
  }

  notes(slug) {
    if (!this.db.prepare('SELECT 1 FROM documents WHERE slug=?').get(slug)) throw new AppError(404, '找不到文档。');
    return this.db.prepare(`
      SELECT n.* FROM notes n JOIN sentences s ON s.document=n.document AND s.id=n.sentence_id
      WHERE n.document=? ORDER BY s.position,n.id
    `).all(slug).map(row=>this.noteWithRounds(row));
  }

  createNote(slug, sentence, content) {
    const body = text(content);
    return this.transaction(() => {
      if (typeof sentence !== 'string' || !this.db.prepare('SELECT 1 FROM sentences WHERE document=? AND id=?').get(slug,sentence))
        throw new AppError(404, '找不到句子。');
      const at = this.clock();
      const {lastInsertRowid:id} = this.db.prepare(
        'INSERT INTO notes(document,sentence_id,body,created_at,updated_at) VALUES(?,?,?,?,?)'
      ).run(slug,sentence,body,at,at);
      if (aiMention.test(body)) this.ask(id,body,at);
      return this.getNote(slug,id);
    });
  }

  checkVersion(slug, id, version) {
    const row = this.noteRow(slug,id);
    if (version !== row.version) throw new AppError(409, '备注已更新，请刷新后重试。');
    return row;
  }

  nextTime(row) {
    return new Date(Math.max(Date.parse(this.clock()),Date.parse(row.updated_at)+1)).toISOString();
  }

  touch(id, at) {
    this.db.prepare('UPDATE notes SET updated_at=?,version=version+1 WHERE id=?').run(at,id);
  }

  ask(id, question, at) {
    this.db.prepare('INSERT INTO rounds(note_id,question,asked_at) VALUES(?,?,?)').run(id,question,at);
  }

  editNote(slug, id, version, content) {
    const body = text(content);
    return this.transaction(() => {
      const row = this.checkVersion(slug,id,version);
      if (this.rounds(id).length) throw new AppError(409, '请在问答中编辑尚未收到回答的提问。');
      if (row.body === body) return this.noteWithRounds(row);
      const at = this.nextTime(row);
      this.db.prepare('UPDATE notes SET body=? WHERE id=?').run(body,id);
      if (aiMention.test(body)) this.ask(id,body,at);
      this.touch(id,at);
      return this.getNote(slug,id);
    });
  }

  editQuestion(slug, id, version, roundId, content) {
    const question = text(content);
    if (!aiMention.test(question)) throw new AppError(400, '提问需要包含 @AI。');
    return this.transaction(() => {
      const row = this.checkVersion(slug,id,version);
      const rounds = this.rounds(id);
      const round = rounds.at(-1);
      if (!round || round.id !== roundId || round.answer !== null)
        throw new AppError(409, '只能编辑尚未收到回答的当前提问。');
      if (round.question === question) return this.noteWithRounds(row);
      const at = this.nextTime(row);
      if (rounds.length === 1 && row.body === round.question)
        this.db.prepare('UPDATE notes SET body=? WHERE id=?').run(question,id);
      // Revoke the old queue ID so a worker cannot answer a superseded question.
      this.db.prepare('DELETE FROM rounds WHERE id=?').run(roundId);
      this.ask(id,question,at);
      this.touch(id,at);
      return this.getNote(slug,id);
    });
  }

  deleteNote(slug, id, version) {
    return this.transaction(() => {
      this.checkVersion(slug,id,version);
      this.db.prepare('DELETE FROM notes WHERE id=?').run(id);
      return {id};
    });
  }

  review(slug, id, version) {
    return this.transaction(() => {
      const row = this.checkVersion(slug,id,version);
      const last = this.rounds(id).at(-1);
      if (!last || last.answer === null || last.reviewed_at !== null) throw new AppError(409, '当前没有待审阅的回答。');
      const at = this.nextTime(row);
      this.db.prepare('UPDATE rounds SET reviewed_at=? WHERE id=?').run(at,last.id);
      this.touch(id,at);
      return this.getNote(slug,id);
    });
  }

  followUp(slug, id, version, content) {
    const question = text(content);
    if (!aiMention.test(question)) throw new AppError(400, '追问需要包含 @AI。');
    return this.transaction(() => {
      const row = this.checkVersion(slug,id,version);
      const last = this.rounds(id).at(-1);
      if (!last || last.answer === null) throw new AppError(409, '请在收到回答后追问。');
      const at = this.nextTime(row);
      if (last.reviewed_at === null) this.db.prepare('UPDATE rounds SET reviewed_at=? WHERE id=?').run(at,last.id);
      this.ask(id,question,at);
      this.touch(id,at);
      return this.getNote(slug,id);
    });
  }

  pending() {
    return this.db.prepare(`
      SELECT r.id,r.note_id,r.question,r.asked_at,d.slug,d.title,n.sentence_id,s.en,s.zh
      FROM rounds r JOIN notes n ON n.id=r.note_id JOIN documents d ON d.slug=n.document
      JOIN sentences s ON s.document=n.document AND s.id=n.sentence_id
      WHERE r.answer IS NULL ORDER BY r.id
    `).all().map(row=>({...row,history:this.rounds(row.note_id).filter(round=>round.id!==row.id)}));
  }

  answer(roundId, content) {
    const answer = text(content);
    return this.transaction(() => {
      const round = this.db.prepare('SELECT * FROM rounds WHERE id=?').get(roundId);
      if (!round) throw new AppError(404, '找不到问题。');
      if (round.answer !== null) throw new AppError(409, '该问题已经有回答。');
      const row = this.db.prepare('SELECT * FROM notes WHERE id=?').get(round.note_id);
      const at = this.nextTime(row);
      this.db.prepare('UPDATE rounds SET answer=?,answered_at=? WHERE id=?').run(answer,at,roundId);
      this.touch(row.id,at);
      return this.getNote(row.document,row.id);
    });
  }
}
