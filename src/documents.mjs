import { AppError, validSlug } from './store.mjs';

export function escape(value) {
  return String(value).replace(/[&<>"']/g, character=>({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
  })[character]);
}

export function parseConvertedDocument(slug, html, index) {
  if (!validSlug(slug)) throw new AppError(400, '文档键使用小写字母、数字和连字符。');
  const markup = /<main\b[^>]*\bid="paper-reader"[^>]*>([\s\S]*?)<\/main\s*>/i.exec(html)?.[1]
    ?.replace(/点击(?:英文原句可查看中文译文|中文译文可查看英文原句)和句子 ID。/g, '点击句子可查看或添加备注。');
  const styles = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/i.exec(html)?.[1] ?? '';
  if (!markup || /<\s*(?:script|iframe|object|embed|form|base)\b|\son\w+\s*=|\b(?:href|src)\s*=\s*["']?javascript:/i.test(markup))
    throw new AppError(400, '导入文件需要包含本地转换的论文视图。');

  const enAt = markup.indexOf('data-paper-view="paper"');
  const zhAt = markup.indexOf('data-paper-view="paper-zh"');
  if (enAt < 0 || zhAt <= enAt) throw new AppError(400, '转换产物缺少英、中文论文视图。');
  const anchorSet = section => new Set([...section.matchAll(/\bdata-paper-first="([^"]+)"/g)].flatMap(match=>match[1].split(' ')));
  const english=anchorSet(markup.slice(enAt,zhAt)), chinese=anchorSet(markup.slice(zhAt));
  if (!Array.isArray(index.pairs) || !index.pairs.length) throw new AppError(400, '句子索引为空。');
  const sentences = index.pairs.map(row => {
    if (typeof row.id !== 'string' || !/^[\w-]+$/.test(row.id) || typeof row.en !== 'string' || typeof row.zh !== 'string'
        || !english.has(row.id) || !chinese.has(row.id)) throw new AppError(400, '双语视图缺少句子：' + row.id);
    return {id:row.id,en:row.en,zh:row.zh};
  });
  const tocHtml = /<aside\s+id="paper-toc">([\s\S]*?)<\/aside\s*>/i.exec(html)?.[1] ?? '';
  const toc = [...tocHtml.matchAll(/<a\s+href="#([\w-]+)"[^>]*><span\s+lang="zh-Hans">([^<]+)<\/span>/g)]
    .map(x=>({id:x[1],label:x[2]}));
  return {slug,title:index.title,title_zh:index.title_zh,styles,markup,toc,sentences};
}

export function demoDocument(slug = 'demo') {
  const sentences = [
    {id:'demo-s1',en:'A small reading experiment asks whether two observers interpret the same evidence consistently.',zh:'一项小型阅读实验考察两位观察者能否一致地解释同一份证据。'},
    {id:'demo-s2',en:'Each observer first records an interpretation before seeing the other interpretation.',zh:'每位观察者先独立记录解释，再阅读对方的解释。'},
    {id:'demo-s3',en:'Disagreements are documented with the sentence and assumptions that led to each interpretation.',zh:'出现分歧时，记录原句以及各自解释所依赖的假设。'},
  ];
  const toc = [{id:'overview',label:'摘要'},{id:'method',label:'方法'}];
  const section = (mode,language) => '<section class="paper-stage demo-stage" data-paper-view="'+mode+'"><article class="demo-page paper-page" id="' + mode + '-page-1">'
    + '<h1>' + (language === 'en' ? 'A Small Reading Experiment' : '一项小型阅读实验') + '</h1><div class="demo-columns"><section><h2 data-paper-target="overview">'
    + (language === 'en' ? 'Abstract' : '摘要') + '</h2><p>' + demoSentence(sentences[0], language)
    + '</p></section><section><h2 data-paper-target="method">' + (language === 'en' ? 'Method' : '方法')
    + '</h2><p>' + sentences.slice(1).map(s=>demoSentence(s,language)).join(' ') + '</p></section></div></article></section>';
  return {slug,title:'A Small Reading Experiment',title_zh:'一项小型阅读实验',
    styles:'',toc,sentences,markup:section('paper','en')+section('paper-zh','zh')};
}

function demoSentence(row, language) {
  return '<span class="demo-sentence" data-paper-first="'+row.id+'" data-paper-sentence="'+row.id+'" tabindex="0">'+escape(row[language])+'</span>';
}
