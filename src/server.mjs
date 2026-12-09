import { createServer as httpServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { AppError } from './store.mjs';
import { escape } from './documents.mjs';

const assets = new Map([
  ['/assets/reader.js', ['text/javascript', readFileSync(new URL('../public/reader.js',import.meta.url))]],
  ['/assets/reader.css', ['text/css', readFileSync(new URL('../public/reader.css',import.meta.url))]],
]);
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function send(res, status, data, mime='application/json') {
  res.writeHead(status,{'Content-Type':mime+'; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'});
  res.end(mime==='application/json' ? JSON.stringify(data) : data);
}

function page(doc) {
  const meta = JSON.stringify({slug:doc.slug,sentences:doc.sentences.map(row=>row.id)}).replace(/</g,'\\u003c');
  const toc = doc.toc.map(row=>`<li><a href="#${escape(row.id)}">${escape(row.label)}</a></li>`).join('');
  return `<!doctype html><html lang="zh-Hans" data-language="paper"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(doc.title_zh)} · Paper Notes</title>
<style>${doc.styles}</style><link rel="stylesheet" href="/assets/reader.css"><script type="module" src="/assets/reader.js"></script></head>
<body><div class="reader-controls" role="group" aria-label="论文导航">
<div class="toc-disclosure"><button type="button" id="toggle-toc" aria-controls="app-toc" aria-expanded="false" aria-label="目录" title="目录">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/></svg></button>
<nav id="app-toc" aria-label="目录" hidden><ul>${toc}</ul></nav></div>
<div class="app-language" role="group" aria-label="论文视图"><button type="button" data-mode="paper" aria-pressed="true" aria-label="英文论文" title="英文论文">EN</button>
<button type="button" data-mode="paper-zh" aria-pressed="false" aria-label="中文论文" title="中文论文">中</button></div></div>
<div class="app-shell">
<main id="paper-reader" aria-label="论文"><p id="notice" role="status" hidden></p>${doc.markup}</main></div>
<script type="application/json" id="document-meta">${meta}</script></body></html>`;
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new AppError(415, '请提交 JSON。');
  const buffers = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 1_000_000) throw new AppError(413,'请求内容过大。');
    buffers.push(part);
  }
  try {
    const input = JSON.parse(Buffer.concat(buffers).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    return input;
  } catch { throw new AppError(400,'请求内容不是 JSON 对象。'); }
}

export function createServer(store) {
  return httpServer(async (req,res) => {
    try {
      const host = req.headers.host ?? '';
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) throw new AppError(403,'仅接受本机访问。');
      const path = new URL(req.url,'http://'+host).pathname;
      if (req.method === 'GET') {
        if (path === '/') {
          const doc = store.documents()[0];
          if (doc) { res.writeHead(302,{Location:'/p/'+doc.slug}); res.end(); return; }
          send(res,200,'<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><title>Paper Notes</title><p>还没有导入论文。请通过命令行导入已转换的论文，或运行 npm run demo。</p></html>','text/html');
          return;
        }
        const asset = assets.get(path);
        if (asset) return send(res,200,asset[1],asset[0]);
        const reader = /^\/p\/([a-z0-9-]+)$/.exec(path);
        if (reader) return send(res,200,page(store.document(reader[1])),'text/html');
      }
      const api = /^\/api\/doc\/([a-z0-9-]+)\/notes(?:\/(\d+)(?:\/(review|followup|question))?)?$/.exec(path);
      if (!api) throw new AppError(404,'找不到页面。');
      const [,slug,rawId,action] = api;
      const id = Number(rawId);
      if (req.method==='GET' && !rawId) return send(res,200,store.notes(slug));
      if (req.headers.origin && req.headers.origin !== 'http://'+host) throw new AppError(403,'请求来源与本机页面不同。');
      const input = await body(req);
      if (req.method==='POST' && !rawId) return send(res,201,store.createNote(slug,input.sentence_id,input.body));
      if (!Number.isSafeInteger(id) || id<=0) throw new AppError(404,'找不到备注。');
      if (req.method==='PATCH' && !action) return send(res,200,store.editNote(slug,id,input.version,input.body));
      if (req.method==='PATCH' && action==='question') return send(res,200,store.editQuestion(slug,id,input.version,input.round_id,input.body));
      if (req.method==='DELETE' && !action) return send(res,200,store.deleteNote(slug,id,input.version));
      if (req.method==='POST' && action==='review') return send(res,200,store.review(slug,id,input.version));
      if (req.method==='POST' && action==='followup') return send(res,200,store.followUp(slug,id,input.version,input.body));
      throw new AppError(404,'找不到该操作。');
    } catch (error) {
      if (!(error instanceof AppError)) console.error(error);
      send(res,error instanceof AppError ? error.status : 500,{error:error instanceof AppError ? error.message : '服务器错误。'});
    }
  });
}
