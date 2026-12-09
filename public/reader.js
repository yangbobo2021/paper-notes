const doc = JSON.parse(document.querySelector('#document-meta').textContent);
const reader = document.querySelector('#paper-reader');
const notice = document.querySelector('#notice');
const toc = document.querySelector('#app-toc');
const tocButton = document.querySelector('#toggle-toc');
const tocDisclosure = toc.parentElement;
const languageButtons = [...document.querySelectorAll('[data-mode]')];
const views = new Map([...reader.querySelectorAll('[data-paper-view]')].map(view => {
  const words=indexWords(view);
  const anchors=new Map([...words].map(([id,sentence]) => [
    id, sentence.find(word=>word.dataset.paperFirst?.split(' ').includes(id)) || sentence[0],
  ]));
  const margins=indexMargins(view,anchors);
  const tail=node('div',{className:'comments-tail'});
  view.append(tail);
  return [view.dataset.paperView,{view,words,anchors,margins,tail,targets:indexTargets(view)}];
}));
const opened = new Set();
const parkedDrafts = new Map();
const state = { notes:[], selected:null, hovered:null, composer:null, editor:null, followup:null, busy:false };
const statusNames = {ordinary:'备注',pending_answer:'待回答',pending_review:'待审阅',reviewed:'已审阅'};
const base = '/api/doc/' + encodeURIComponent(doc.slug) + '/notes';
const date = new Intl.DateTimeFormat('zh-CN', {dateStyle:'short', timeStyle:'medium'});
const mode = () => document.documentElement.dataset.language;

function indexWords(view) {
  const words = new Map();
  for (const node of view.querySelectorAll('[data-paper-sentence]')) {
    for (const id of node.dataset.paperSentence.split(' ')) {
      if (!words.has(id)) words.set(id, []);
      words.get(id).push(node);
    }
  }
  return words;
}

function indexTargets(view) {
  const targets = new Map();
  for (const node of view.querySelectorAll('[data-paper-target]')) {
    for (const id of node.dataset.paperTarget.split(' ')) targets.set(id,node);
  }
  return targets;
}

function node(tag, options={}) {
  const item = document.createElement(tag);
  if (options.className) item.className=options.className;
  if (options.text !== undefined) item.textContent=options.text;
  return item;
}

function indexMargins(view,anchors) {
  const pages=[...view.querySelectorAll('.paper-page')];
  // Imported views may also contain anchored prose between or outside printed pages.
  const unpaginated=new Set();
  for (const anchor of anchors.values()) {
    if (anchor.closest('.paper-page')) continue;
    let block=anchor;
    while (block!==view && !block.parentElement.querySelector('.paper-page')) {
      block=block.parentElement;
    }
    unpaginated.add(block);
  }
  for (const block of unpaginated) {
    const content=node('div',{className:'reader-content'});
    if (block===view) {
      content.append(...view.childNodes);
      view.append(content);
    } else {
      block.before(content);
      content.append(block);
    }
    pages.push(content);
  }
  return new Map(pages.map(page=>{
    const sheet=node('div',{className:'reader-sheet'});
    const margin=node('div',{className:'page-comments'});
    page.before(sheet);
    sheet.append(page,margin);
    return [page,margin];
  }));
}

let frame=0;
const layoutObserver=new ResizeObserver(()=>{
  if (!frame) frame=requestAnimationFrame(()=>{
    frame=0;
    placeComments();
  });
});
for (const {margins} of views.values()) {
  for (const page of margins.keys()) layoutObserver.observe(page);
}
document.fonts.ready.then(placeComments);

function placeComments() {
  const {anchors,margins,tail}=views.get(mode());
  const positions=[];
  for (const margin of margins.values()) {
    if (!margin.firstElementChild || getComputedStyle(margin.firstElementChild).position!=='absolute') continue;
    const origin=margin.getBoundingClientRect().top;
    for (const group of margin.children) {
      const top=Math.max(origin,anchors.get(group.dataset.group).getBoundingClientRect().top);
      positions.push({group,origin,top,height:group.getBoundingClientRect().height});
    }
  }
  // Position adjacent comments across page boundaries while leaving the paper in normal flow.
  positions.sort((a,b)=>a.top-b.top);
  let bottom=-Infinity;
  for (const {group,origin,top,height} of positions) {
    const offset=Math.max(top,bottom);
    group.style.top=offset-origin+'px';
    bottom=offset+height+8;
  }
  // Long comments on the final page still need to be reachable with the document scroll.
  const overflow=Math.max(0,Math.ceil(bottom-8-tail.getBoundingClientRect().top));
  tail.style.height=overflow+'px';
}

function button(label, action, className='') {
  const item=node('button',{text:label,className});
  item.type='button';
  item.addEventListener('click',action);
  return item;
}

const iconPaths = {
  edit:'m4 16-.8 4.8L8 20l11-11-4-4L4 16Zm9-9 4 4m-2-6 1.5-1.5a1.4 1.4 0 0 1 2 0l2 2a1.4 1.4 0 0 1 0 2L19 9',
  delete:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 3v7m4-7v7',
};

function iconButton(label, icon, action) {
  const item=button('',action,`note-icon note-${icon}`);
  item.setAttribute('aria-label',label);
  item.title=label;
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',iconPaths[icon]);
  svg.append(path);
  item.append(svg);
  return item;
}

function timeLabel(value) {
  const time=node('time',{text:date.format(new Date(value))});
  time.dateTime=value;
  return time;
}

function showNotice(message, error=false) {
  notice.hidden=!message;
  notice.textContent=message;
  notice.classList.toggle('error',error);
}

async function request(method, path, data) {
  const response = await fetch(path, data === undefined ? {method} : {
    method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '保存失败。',{cause:response.status});
  return result;
}

async function refresh({background=false}={}) {
  const originalEditor=state.editor;
  const incoming=await request('GET',base);
  const draft=state.editor;
  if (background && (state.busy || draft!==originalEditor)) return;
  const round=draft?.roundId && incoming.find(note=>note.id===draft.noteId)?.rounds
    .find(round=>round.id===draft.roundId);
  const staleQuestion=draft?.roundId && (!round || round.answer!==null);
  if (background && !staleQuestion && (state.composer || draft || state.followup)) return;
  if (JSON.stringify(incoming) === JSON.stringify(state.notes)) return;
  state.notes=incoming;
  if (staleQuestion) {
    state.editor=null;
    if (background)
      showNotice(round ? '这条提问已收到回复，未保存的修改已关闭。' : '这条提问已更新，未保存的修改已关闭。');
  }
  render();
}

async function mutate(method, path, data, after) {
  if (state.busy) return;
  state.busy=true;
  showNotice('');
  render();
  try {
    const saved=await request(method,path,data);
    after(saved);
    await refresh();
  } catch (error) {
    if (error.cause===409) await refresh().catch(()=>{});
    showNotice(error.message,true);
  } finally {
    state.busy=false;
    render();
  }
}

function editorForm(draft, label, save, cancel) {
  const form=node('form',{className:'compact-editor'});
  const input=node('textarea');
  input.rows=2;
  input.required=true;
  input.setAttribute('aria-label',label);
  input.value=draft.body;
  input.disabled=state.busy;
  input.addEventListener('input',()=>{draft.body=input.value;});
  const controls=node('div',{className:'editor-buttons'});
  const back=button('取消',cancel);
  const confirm=node('button',{text:'确定',className:'primary'});
  confirm.type='submit';
  back.disabled=confirm.disabled=state.busy;
  controls.append(back,confirm);
  form.append(input,controls);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (draft.body.trim()) save();
    else showNotice('请输入内容。',true);
  });
  return form;
}

function newForm() {
  const draft=state.composer;
  return editorForm(draft,'新备注或评论',
    ()=>mutate('POST',base,{sentence_id:draft.sentence,body:draft.body},()=>{
      if (state.composer === draft) state.composer=null;
    }),
    ()=>deselectSentence(false));
}

function startNew(id) {
  if (state.busy) return;
  state.selected=id;
  state.composer={sentence:id,body:parkedDrafts.get(id) || ''};
  parkedDrafts.delete(id);
  render({focusComposer:true});
}

function closeComposer(preserveDraft) {
  const draft=state.composer;
  if (preserveDraft && draft?.body) parkedDrafts.set(draft.sentence,draft.body);
  state.composer=null;
}

function deselectSentence(preserveDraft = true) {
  const id=state.selected;
  if (!id || state.busy) return;
  const returnFocus=document.activeElement.closest('.page-comments');
  closeComposer(preserveDraft);
  state.selected=null;
  state.hovered=null;
  if (location.hash === '#' + id) history.replaceState(null,'',location.pathname+location.search);
  showNotice('');
  render();
  if (returnFocus) views.get(mode()).anchors.get(id)?.focus({preventScroll:true});
}

function startEdit(note, round) {
  state.editor={noteId:note.id,version:note.version,roundId:round?.id,body:round?.question ?? note.body};
  render();
  reader.querySelector(`[data-note-id="${note.id}"] textarea`)?.focus({preventScroll:true});
}

function card(note) {
  const article=node('article',{className:'note-card'});
  article.dataset.noteId=note.id;
  article.dataset.sentence=note.sentence_id;
  article.dataset.status=note.status;
  const expanded=opened.has(note.id);
  const detailsId='note-details-'+note.id;
  const path=base+'/'+note.id;
  const meta=node('span',{className:'note-meta'});
  meta.append(node('span',{className:'note-state',text:statusNames[note.status]}),timeLabel(note.updated_at));
  const toggle=button('',()=>{
    if (expanded) opened.delete(note.id); else opened.add(note.id);
    render();
    reader.querySelector(`[data-note-id="${note.id}"] .note-toggle`)?.focus({preventScroll:true});
  },'note-toggle');
  toggle.setAttribute('aria-expanded',String(expanded));
  toggle.setAttribute('aria-controls',detailsId);
  if (!expanded) toggle.append(node('span',{className:'note-preview',text:note.body}));
  toggle.append(meta);
  const heading=node('div',{className:'note-heading'});
  const remove=iconButton('删除','delete',()=>{
    if (window.confirm('删除这条备注及其问答记录？'))
      mutate('DELETE',path,{version:note.version},()=>{
        opened.delete(note.id);
        if (state.editor?.noteId===note.id) state.editor=null;
        if (state.followup?.noteId===note.id) state.followup=null;
      });
  });
  remove.disabled=state.busy;
  heading.append(toggle,remove);
  article.append(heading);
  const content=node('div',{className:'note-details'});
  content.id=detailsId;
  content.hidden=!expanded;
  article.append(content);
  if (!expanded) return article;

  const draft=state.editor?.noteId===note.id ? state.editor : null;
  const first=note.rounds[0];
  const last=note.rounds.at(-1);
  if (draft && !draft.roundId) {
    content.append(editorForm(draft,'编辑备注',
      ()=>mutate('PATCH',path,{body:draft.body,version:draft.version},()=>{state.editor=null;}),
      ()=>{state.editor=null;render();}));
  } else if (note.body!==first?.question) {
    const body=node('p',{className:'note-body',text:note.body});
    if (!first) body.append(iconButton('编辑','edit',()=>startEdit(note)));
    content.append(body);
  }

  for (const round of note.rounds) {
    const turn=node('div',{className:'round'});
    if (draft?.roundId===round.id && round.answer===null) {
      const label=round===first ? '编辑问题' : '编辑追问';
      turn.append(editorForm(draft,label,
        ()=>mutate('PATCH',path+'/question',{body:draft.body,version:draft.version,round_id:round.id},()=>{state.editor=null;}),
        ()=>{state.editor=null;render();}));
    } else {
      const question=node('p',{className:'round-text',text:round.question});
      if (!draft && round===last && round.answer===null) {
        const label=round===first ? '编辑问题' : '编辑追问';
        question.append(iconButton(label,'edit',()=>startEdit(note,round)));
      }
      turn.append(question);
    }
    if (round.answer !== null) {
      turn.append(node('h3',{text:'AI 回答'}),node('p',{className:'round-text',text:round.answer}));
      if (round.reviewed_at) {
        const reviewed=node('div',{className:'review-time',text:'已审阅 '});
        reviewed.append(timeLabel(round.reviewed_at));
        turn.append(reviewed);
      }
    }
    content.append(turn);
  }

  const actions=node('div',{className:'note-actions'});
  if (note.status==='pending_review' || note.status==='reviewed') {
    if (note.status==='pending_review') {
      actions.append(button('审阅并保存',()=>mutate('POST',path+'/review',{version:note.version},saved=>{
        if (state.followup?.noteId===note.id) state.followup.version=saved.version;
      }),'primary'));
    }
    if (state.followup?.noteId!==note.id)
      actions.append(button('追问',()=>{state.followup={noteId:note.id,version:note.version,body:'@AI '};render();}));
  }
  if (actions.childElementCount) content.append(actions);
  if (state.followup?.noteId===note.id) {
    const draft=state.followup;
    content.append(editorForm(draft,'追问',
      ()=>mutate('POST',path+'/followup',{body:draft.body,version:draft.version},()=>{state.followup=null;}),
      ()=>{state.followup=null;render();}));
  }
  return article;
}

function wordClass(className,id,enabled) {
  if (!id) return;
  for (const view of views.values()) {
    for (const word of view.words.get(id) || []) word.classList.toggle(className,enabled);
  }
}

let marked=new Set();
let selectedText=null;
let hoveredText=null;
function decorate() {
  const next=new Set(state.notes.map(n=>n.sentence_id));
  for (const id of marked) if (!next.has(id)) wordClass('paper-has-notes',id,false);
  for (const id of next) if (!marked.has(id)) wordClass('paper-has-notes',id,true);
  marked=next;
  if (selectedText!==state.selected) {
    wordClass('paper-selected',selectedText,false);
    wordClass('paper-selected',state.selected,true);
    selectedText=state.selected;
  }
  if (hoveredText!==state.hovered) {
    wordClass('paper-hover',hoveredText,false);
    wordClass('paper-hover',state.hovered,true);
    hoveredText=state.hovered;
  }
  for (const item of reader.querySelectorAll('.note-card')) {
    item.classList.toggle('is-related',item.dataset.sentence===state.selected);
    item.classList.toggle('is-hovered',item.dataset.sentence===state.hovered);
  }
}

function render({focusComposer=false,scrollToSelected=false}={}) {
  const grouped=new Map();
  for (const note of state.notes) {
    if (!grouped.has(note.sentence_id)) grouped.set(note.sentence_id,[]);
    grouped.get(note.sentence_id).push(note);
  }
  if (state.selected && !grouped.has(state.selected)) grouped.set(state.selected,[]);
  reader.prepend(notice);
  for (const {margins} of views.values()) {
    for (const margin of margins.values()) {
      for (const group of margin.children) layoutObserver.unobserve(group);
      margin.replaceChildren();
    }
  }
  const {anchors,margins}=views.get(mode());
  let selectedGroup=null;
  for (const id of doc.sentences) {
    const notes=grouped.get(id);
    if (!notes) continue;
    const anchor=anchors.get(id);
    if (!anchor) continue;
    const page=anchor.closest('.reader-sheet').firstElementChild;
    const group=node('div',{className:'note-group'});
    group.dataset.group=id;
    for (const note of notes) group.append(card(note));
    if (state.composer?.sentence===id) group.append(newForm());
    else if (id===state.selected) group.append(button('新建',()=>startNew(id),'new-note'));
    if (id===state.selected) {
      selectedGroup=group;
      const clear=button('取消选中',()=>deselectSentence(),'clear-selection');
      clear.disabled=state.busy;
      group.append(clear,notice);
    }
    margins.get(page).append(group);
    layoutObserver.observe(group);
  }
  reader.classList.toggle('has-comments',Boolean(reader.querySelector('.note-group')));
  placeComments();
  decorate();
  if (scrollToSelected) {
    selectedGroup?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  if (focusComposer) {
    const input=selectedGroup?.querySelector('[aria-label="新备注或评论"]');
    input?.closest('form').scrollIntoView({block:'nearest',inline:'nearest'});
    input?.focus({preventScroll:true});
  }
}

function locate(id) {
  const current=views.get(mode());
  if (!id) return;
  const target=current.targets.get(id) || current.words.get(id)?.[0] || document.getElementById(id);
  if (target && current.view.contains(target)) target.scrollIntoView({block:'start',inline:'nearest'});
}

function selectSentence(id) {
  if (state.busy) return;
  if (id===state.selected) {
    deselectSentence();
    return;
  }
  closeComposer(true);
  state.selected=id;
  history.replaceState(null,'','#'+id);
  if (!marked.has(id)) startNew(id);
  else render({scrollToSelected:true});
}

for (const {view} of views.values()) {
  view.addEventListener('click',event=>{
    if (event.target.closest('a') || !window.getSelection().isCollapsed) return;
    const id=event.target.closest('[data-paper-sentence]')?.dataset.paperSentence.split(' ')[0];
    if (id) selectSentence(id);
  });
  view.addEventListener('keydown',event=>{
    if (event.target.closest('a') || !['Enter',' '].includes(event.key)) return;
    const id=event.target.closest('[data-paper-first]')?.dataset.paperFirst.split(' ')[0];
    if (id) { event.preventDefault(); selectSentence(id); }
  });
  view.addEventListener('pointerover',event=>{
    state.hovered=event.target.closest('.note-card')?.dataset.sentence
      || event.target.closest('[data-paper-sentence]')?.dataset.paperSentence.split(' ')[0];
    decorate();
  });
  view.addEventListener('pointerleave',()=>{state.hovered=null;decorate();});
}

document.addEventListener('keydown',event=>{
  if (event.key!=='Escape' || event.defaultPrevented) return;
  if (!toc.hidden) {
    event.preventDefault();
    setToc(false);
  } else if (state.selected && !state.busy) {
    event.preventDefault();
    deselectSentence();
  }
});

function setMode(key) {
  document.documentElement.dataset.language=key;
  for (const button of languageButtons) button.setAttribute('aria-pressed',String(button.dataset.mode===key));
  try { localStorage.setItem('paper-notes-language',key); } catch {}
}

for (const button of languageButtons) button.addEventListener('click',()=>{
  if (button.dataset.mode===mode()) return;
  const id=state.selected || location.hash.slice(1);
  state.hovered=null;
  setMode(button.dataset.mode);
  render();
  locate(id);
});

function setToc(open) {
  if (!open && toc.contains(document.activeElement)) tocButton.focus({preventScroll:true});
  toc.hidden=!open;
  tocButton.setAttribute('aria-expanded',String(open));
}

tocButton.addEventListener('click',()=>setToc(toc.hidden));
toc.addEventListener('pointerleave',()=>setToc(false));
tocDisclosure.addEventListener('pointerleave',()=>setToc(false));
tocDisclosure.addEventListener('focusout',event=>{
  if (!tocDisclosure.contains(event.relatedTarget)) setToc(false);
});
document.addEventListener('click',event=>{
  const link=event.target.closest('a[href^="#"]');
  if (!toc.hidden && (link || !tocDisclosure.contains(event.target))) setToc(false);
  if (!link) return;
  event.preventDefault();
  history.replaceState(null,'',link.hash);
  locate(link.hash.slice(1));
});

let saved;
try { saved=localStorage.getItem('paper-notes-language'); } catch {}
const fragment=location.hash.slice(1);
setMode(fragment.startsWith('zh-paper-page-') ? 'paper-zh'
  : fragment.startsWith('paper-page-') ? 'paper' : views.has(saved) ? saved : 'paper');
await refresh().catch(error=>{showNotice(error.message,true);render();});
if (fragment) locate(fragment);
setInterval(()=>{
  if (!document.hidden && !state.busy &&
    (state.editor?.roundId || (!state.composer && !state.editor && !state.followup)))
    refresh({background:true}).catch(error=>{showNotice(error.message,true);});
},3000);
