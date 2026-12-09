import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoDocument } from '../src/documents.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'paper-notes-delivery-'));
const evidence=process.env.ACCEPTANCE_EVIDENCE_DIR || join(process.cwd(),'test-results');
await mkdir(evidence,{recursive:true});
const reserve=createServer();
reserve.listen(0,'127.0.0.1');
await once(reserve,'listening');
const port=reserve.address().port;
await new Promise(done=>reserve.close(done));
const env={...process.env,PORT:String(port),PAPER_NOTES_DB:join(dir,'delivery.sqlite')};
const base='http://127.0.0.1:'+port;
const cli=(args,input)=>JSON.parse(execFileSync(process.execPath,['src/cli.mjs',...args],{
  env, input, encoding:'utf8', stdio:['pipe','pipe','pipe'],
}));
const checks=[];
let service;
let browser;

async function start() {
  service=spawn(process.execPath,['src/cli.mjs','serve'],{env,stdio:['ignore','pipe','pipe']});
  for (let tries=0;tries<50;tries++) {
    if (service.exitCode!==null) throw new Error('Paper Notes service exited');
    const ready=await fetch(base+'/p/demo').then(response=>response.ok,()=>false);
    if (ready) return;
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  throw new Error('Paper Notes service did not become ready');
}

async function stop() {
  if (!service || service.exitCode!==null) return;
  const done=once(service,'exit');
  service.kill('SIGTERM');
  await done;
}

const list=async()=>await (await fetch(base+'/api/doc/demo/notes')).json();

try {
  cli(['demo']);
  await start();
  browser=await chromium.launch(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE} : {});
  const page=await browser.newPage({viewport:{width:1420,height:1000}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const word=(id,mode='paper')=>page.locator(`[data-paper-view="${mode}"] [data-paper-first="${id}"]`);
  const reader=page.locator('#paper-reader');
  const group=id=>reader.locator(`[data-group="${id}"]`);
  const cards=id=>group(id).locator('.note-card');
  const empty=()=>reader.locator('.compact-editor');
  const noEditor=()=>empty().waitFor({state:'detached'});
  const expectCount=(locator,count)=>page.waitForFunction(
    ({selector,count})=>document.querySelectorAll(selector).length===count,
    {selector:locator,count}, {timeout:8000},
  );

  async function add(text) {
    await reader.getByRole('textbox',{name:'新备注或评论'}).fill(text);
    await reader.getByRole('button',{name:'确定',exact:true}).click();
    await noEditor();
  }
  const toggle=card=>card.locator('.note-toggle');
  const collapsed=card=>toggle(card).getAttribute('aria-expanded');
  const clickConfirm=async card=>{
    page.once('dialog',dialog=>dialog.accept());
    await card.getByRole('button',{name:'删除',exact:true}).click();
  };

  const clearButton=page.getByRole('button',{name:'取消选中',exact:true});
  const assertCleared=async () => {
    await noEditor();
    assert.equal(await page.locator('.paper-selected').count(),0);
    assert.equal(await reader.locator('.is-related, .new-note').count(),0);
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await clearButton.isVisible(),false);
  };

  await page.setViewportSize({width:1420,height:650});
  await page.goto(base+'/p/demo');
  const contentsToggle=page.getByRole('button',{name:'目录',exact:true});
  const contents=page.getByRole('navigation',{name:'目录',exact:true});
  const english=page.getByRole('button',{name:'英文论文'});
  const chinese=page.getByRole('button',{name:'中文论文'});
  const paper=page.locator('[data-paper-view="paper"] .paper-page').first();
  const beforeContents=await paper.boundingBox();
  const trigger=await contentsToggle.boundingBox();
  assert.equal(await page.locator('.app-toolbar').count(),0);
  assert(trigger.x<24 && Math.abs(trigger.y+trigger.height/2-325)<1);
  for (const language of [english,chinese]) {
    const box=await language.boundingBox();
    assert.equal(box.x,trigger.x);
    assert(box.y>trigger.y+trigger.height);
  }
  assert.equal(await contents.isVisible(),false);
  await contentsToggle.click();
  assert.equal(await contentsToggle.getAttribute('aria-expanded'),'true');
  assert.deepEqual(await paper.boundingBox(),beforeContents,'opening the directory must not move or resize the paper');
  assert(await contents.evaluate(nav=>getComputedStyle(nav).backgroundColor.startsWith('rgba(')));
  const panel=await contents.boundingBox();
  await page.mouse.move(panel.x+12,trigger.y+trigger.height/2,{steps:8});
  assert.equal(await contents.isVisible(),true,'the mouse must reach the adjacent directory without dismissing it');
  await page.screenshot({path:join(evidence,'reader-navigation.png')});
  await page.mouse.move(panel.x+panel.width+48,trigger.y+trigger.height/2);
  await contents.waitFor({state:'hidden'});
  assert.equal(await contentsToggle.getAttribute('aria-expanded'),'false');
  assert.deepEqual(await paper.boundingBox(),beforeContents);

  await contentsToggle.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert(await contents.getByRole('link',{name:'摘要',exact:true}).evaluate(link=>document.activeElement===link));
  await page.keyboard.press('Escape');
  await contents.waitFor({state:'hidden'});
  assert(await contentsToggle.evaluate(button=>document.activeElement===button));
  await contentsToggle.click();
  await contents.getByRole('link',{name:'方法',exact:true}).click();
  await contents.waitFor({state:'hidden'});
  assert.equal(new URL(page.url()).hash,'#method');
  assert(await page.evaluate(()=>scrollY>150));
  assert.deepEqual(await contentsToggle.boundingBox(),trigger,'the trigger must stay at the left edge while reading');
  await chinese.click();
  assert.equal(await chinese.getAttribute('aria-pressed'),'true');
  assert.equal(new URL(page.url()).hash,'#method');
  await english.click();
  assert.equal(await english.getAttribute('aria-pressed'),'true');
  checks.push('R1.7: fixed left-edge controls, transparent directory leaves paper bounds intact, pointer transit and exit, keyboard access, chapter jump and bilingual controls without the top toolbar');

  await page.setViewportSize({width:1420,height:1000});
  await page.goto(base+'/p/demo#demo-s1');
  await noEditor();
  assert.equal(await page.locator('.paper-selected').count(),0);
  await word('demo-s1').click();
  await empty().getByRole('textbox').fill('暂未提交的草稿');
  await page.keyboard.press('Escape');
  assert.equal(await empty().count(),0,'Esc must close the unsaved composer');
  await assertCleared();
  assert.deepEqual(await list(),[]);
  await word('demo-s1').click();
  assert.equal(await empty().getByRole('textbox').inputValue(),'暂未提交的草稿');
  await empty().getByRole('button',{name:'取消',exact:true}).click();
  await assertCleared();
  await word('demo-s1').click();
  assert.equal(await empty().getByRole('textbox').inputValue(),'');
  assert.deepEqual(await empty().getByRole('button').allTextContents(),['取消','确定']);
  assert.equal(await empty().getByRole('textbox').count(),1);
  await empty().getByRole('button',{name:'取消'}).click();
  assert.deepEqual(await list(),[]);
  await word('demo-s1').click();
  await add('测试删除唯一备注');
  const onlyNote=cards('demo-s1').first();
  const remove=onlyNote.getByRole('button',{name:'删除',exact:true});
  assert.equal(await collapsed(onlyNote),'false');
  assert(await remove.evaluate(el=>el.parentElement.classList.contains('note-heading')
    && el.previousElementSibling.matches('.note-toggle') && el.textContent===''
    && el.querySelector('svg[aria-hidden=true]')));
  page.once('dialog',dialog=>dialog.dismiss());
  await remove.focus();
  await remove.press('Enter');
  assert.equal(await onlyNote.count(),1);
  assert.equal(await collapsed(onlyNote),'false');
  assert.equal((await list()).length,1);
  await clickConfirm(onlyNote);
  await expectCount('[data-group="demo-s1"] .note-card',0);
  assert.deepEqual(await list(),[]);
  assert(await word('demo-s1').evaluate(e=>e.classList.contains('paper-selected')));
  assert.equal(await word('demo-s1').evaluate(e=>e.classList.contains('paper-has-notes')),false);
  assert.equal(await clearButton.isVisible(),true,'the deselect action must remain visible after the last note is deleted');
  assert.equal(await group('demo-s1').getByRole('button',{name:'新建',exact:true}).isVisible(),true);
  await clearButton.click();
  await assertCleared();
  assert.equal(await reader.locator('.note-group').count(),0);
  assert.equal(await reader.evaluate(el=>el.classList.contains('has-comments')),false);

  await word('demo-s1').click();
  const plainBody='第一条普通备注，用完整内容验证展开后只显示一份正文，折叠时会在单行内截断这个较长的示例。';
  await add(plainBody);
  const firstSaved=await list();
  assert(await cards('demo-s1').first().locator('.note-preview').evaluate(preview=>
    preview.scrollWidth>preview.clientWidth && getComputedStyle(preview).textOverflow==='ellipsis'));
  await page.screenshot({path:join(evidence,'collapsed-preview.png')});
  await toggle(cards('demo-s1').first()).click();
  assert.equal(await cards('demo-s1').first().locator('.note-preview').count(),0);
  assert.equal(await cards('demo-s1').first().getByText(plainBody,{exact:true}).count(),1);
  await word('demo-s1').click();
  await assertCleared();
  assert.equal(await collapsed(cards('demo-s1').first()),'true');
  assert.deepEqual(await list(),firstSaved);
  assert(await word('demo-s1').evaluate(e=>e.classList.contains('paper-has-notes')));
  await toggle(cards('demo-s1').first()).click();
  await word('demo-s1').click();
  assert.equal(await empty().count(),0);
  assert.equal(await group('demo-s1').evaluate(el=>el.querySelector('.note-card:last-of-type').nextElementSibling.textContent),'新建');
  await group('demo-s1').getByRole('button',{name:'新建'}).click();
  await add('第二条普通备注');
  await word('demo-s2').click();
  await add('邻句的备注');
  assert.equal(await cards('demo-s1').count(),2);
  assert.equal(await cards('demo-s2').count(),1);
  assert.equal(await collapsed(cards('demo-s1').first()),'false');

  await toggle(cards('demo-s1').first()).click();
  assert.equal(await collapsed(cards('demo-s1').first()),'true');
  const scroll=await page.evaluate(()=>scrollY);
  await word('demo-s1').hover();
  assert.equal(await group('demo-s1').locator('.is-hovered').count(),2);
  assert.equal(await group('demo-s2').locator('.is-hovered').count(),0);
  assert.equal(await collapsed(cards('demo-s1').first()),'true');
  assert.equal(await collapsed(cards('demo-s1').last()),'false');
  await cards('demo-s2').first().hover();
  assert(await word('demo-s2').evaluate(node=>node.classList.contains('paper-hover')));
  await page.getByRole('button',{name:'目录'}).hover();
  assert.equal(await reader.locator('.is-hovered').count(),0);
  assert.equal(await page.evaluate(()=>scrollY),scroll);
  await page.getByRole('button',{name:'中文论文'}).click();
  assert(await word('demo-s1','paper-zh').evaluate(node=>node.classList.contains('paper-has-notes')));
  await word('demo-s1','paper-zh').hover();
  assert.equal(await group('demo-s1').locator('.is-hovered').count(),2);
  assert.equal(await collapsed(cards('demo-s1').first()),'true');
  await word('demo-s1','paper-zh').click();
  assert.equal(await group('demo-s1').locator('.is-related').count(),2);
  const beforeClear=await list();
  await clearButton.click();
  await assertCleared();
  assert.deepEqual(await list(),beforeClear);
  assert.equal(await collapsed(cards('demo-s1').first()),'true');
  assert.equal(await collapsed(cards('demo-s1').last()),'false');
  assert(await word('demo-s1','paper-zh').evaluate(e=>e.classList.contains('paper-has-notes')));
  await page.screenshot({path:join(evidence,'cleared-selection.png')});
  checks.push('R1: bilingual markers, both related cards, hover does not alter open state or position; Escape, repeated click and the margin button clear selection without altering saved notes or card expansion, including after the last note is deleted');

  await page.setViewportSize({width:1420,height:665});
  await page.getByRole('button',{name:'目录'}).hover();
  await page.evaluate(()=>scrollTo(0,0));
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  const marginGeometry=()=>page.evaluate(()=>{
    const first=document.querySelector('[data-group="demo-s1"]');
    const second=document.querySelector('[data-group="demo-s2"]');
    const margin=first.parentElement;
    const paper=margin.previousElementSibling;
    const source=paper.querySelector('[data-paper-first="demo-s1"]');
    const neighbor=paper.querySelector('[data-paper-first="demo-s2"]');
    const style=getComputedStyle(margin);
    return {
      scroll:scrollY, paperRight:paper.getBoundingClientRect().right,
      sourceTop:source.getBoundingClientRect().top, neighborTop:neighbor.getBoundingClientRect().top,
      first:first.getBoundingClientRect().toJSON(), second:second.getBoundingClientRect().toJSON(),
      background:style.backgroundColor, overflow:style.overflowY, position:style.position,
    };
  });
  const before=await marginGeometry();
  assert(before.first.left>before.paperRight,'cards belong beyond the edge of the paper');
  assert(Math.abs(before.first.top-before.sourceTop)<2,'first group should start at the sentence');
  assert(before.neighborTop<before.first.bottom,'fixture must contain a real collision');
  assert(before.second.top>=before.first.bottom+7,'the next group must not overlap');
  assert.equal(before.background,'rgba(0, 0, 0, 0)');
  assert.equal(before.overflow,'visible');
  assert.equal(before.position,'relative');
  assert.equal(await page.locator('#discussion').count(),0);
  await page.screenshot({path:join(evidence,'margin-before-scroll.png')});
  await page.evaluate(()=>scrollBy(0,145));
  const scrolled=await marginGeometry();
  assert(scrolled.scroll-before.scroll>=140);
  assert.equal(before.first.top-scrolled.first.top,scrolled.scroll-before.scroll);
  assert.equal(before.sourceTop-scrolled.sourceTop,scrolled.scroll-before.scroll);
  assert.equal(before.second.top-scrolled.second.top,scrolled.scroll-before.scroll);
  await page.screenshot({path:join(evidence,'margin-after-scroll.png')});
  await page.setViewportSize({width:1420,height:1000});
  checks.push('R4.2 desktop: first group aligns with its sentence, the colliding group moves down, the margin is transparent and has no scroll container, and the paper and both groups move by the window scroll distance');

  await word('demo-s1','paper-zh').click();
  assert.equal(new URL(page.url()).hash,'#demo-s1');
  await page.reload();
  await noEditor();
  assert.equal(new URL(page.url()).hash,'#demo-s1');
  assert.equal(await page.locator('.paper-selected').count(),0);
  assert.equal(await reader.locator('.is-related, .new-note').count(),0);
  assert.equal(await collapsed(cards('demo-s1').first()),'false');
  await toggle(cards('demo-s1').first()).click();
  const editNote=cards('demo-s1').first().getByRole('button',{name:'编辑',exact:true});
  assert(await editNote.evaluate(el=>el.parentElement.matches('.note-body') && el.textContent===''
    && el.querySelector('svg[aria-hidden=true]')));
  await page.screenshot({path:join(evidence,'note-edit-icons.png')});
  await editNote.focus();
  await editNote.press('Enter');
  assert(await reader.getByRole('textbox',{name:'编辑备注'}).evaluate(el=>document.activeElement===el));
  await reader.getByRole('textbox',{name:'编辑备注'}).fill('原备注加问 @AI 这为什么成立？');
  await reader.getByRole('button',{name:'确定',exact:true}).click();
  await noEditor();
  let pending=cli(['pending']);
  assert.equal(pending.length,1);
  assert.equal(pending[0].question,'原备注加问 @AI 这为什么成立？');
  assert.equal(pending[0].slug,'demo');
  assert.match(pending[0].en,/reading experiment/);
  assert.match(pending[0].zh,/阅读实验/);
  const pendingCard=cards('demo-s1').first();
  const pendingNote=(await list()).find(item=>item.id===pending[0].note_id);
  assert.equal(await pendingCard.locator('time').getAttribute('datetime'),pendingNote.updated_at);
  await word('demo-s1','paper-zh').click();
  await page.keyboard.press('Escape');
  await assertCleared();
  assert.equal(await collapsed(pendingCard),'true');
  assert.equal(await pendingCard.getAttribute('data-status'),'pending_answer');
  assert.deepEqual(cli(['pending']),pending);
  assert.equal(await pendingCard.locator('.note-preview').count(),0);
  assert.equal(await pendingCard.getByText(pending[0].question,{exact:true}).count(),1);
  assert.equal(await pendingCard.getByText('原始问题',{exact:true}).count(),0);
  const editQuestion=pendingCard.getByRole('button',{name:'编辑问题',exact:true});
  assert(await editQuestion.evaluate(el=>el.parentElement.matches('.round-text')));
  await editQuestion.click();
  const firstQuestion='@AI 首问修改后，这为什么成立？';
  await pendingCard.getByRole('textbox',{name:'编辑问题'}).fill(firstQuestion);
  await pendingCard.getByRole('button',{name:'确定',exact:true}).click();
  await noEditor();
  const [first]=cli(['pending']);
  assert.equal(first.question,firstQuestion);
  assert.equal(await pendingCard.getByText(firstQuestion,{exact:true}).count(),1);
  await page.screenshot({path:join(evidence,'expanded-question.png')});
  const answer1=cli(['answer',String(first.id)],'第一轮回答使用固定示例数据。');
  assert.equal(answer1.status,'pending_review');
  assert.equal(answer1.rounds[0].question,first.question);
  await cards('demo-s1').first().getByRole('button',{name:'追问',exact:true}).waitFor({timeout:8000});
  assert.equal(await pendingCard.getByRole('button',{name:/^编辑/}).count(),0);
  await cards('demo-s1').first().getByRole('button',{name:'追问',exact:true}).click();
  await reader.getByRole('textbox',{name:'追问'}).fill('@AI 那么边界条件呢？');
  await reader.getByRole('button',{name:'确定',exact:true}).click();
  await noEditor();
  pending=cli(['pending']);
  assert.equal(pending.length,1);
  assert.equal(pending[0].history[0].answer,'第一轮回答使用固定示例数据。');
  assert(pending[0].history[0].reviewed_at);
  const answeredFirst=pending[0].history[0];
  for (const revised of ['@AI 边界具体在哪里？','@AI 边界条件如何检验？']) {
    const editFollowup=pendingCard.getByRole('button',{name:'编辑追问',exact:true});
    assert(await editFollowup.evaluate(el=>el.parentElement.matches('.round-text')
      && el.closest('.round')===[...el.closest('.note-details').querySelectorAll('.round')].at(-1)));
    await editFollowup.click();
    await pendingCard.getByRole('textbox',{name:'编辑追问'}).fill(revised);
    await pendingCard.getByRole('button',{name:'确定',exact:true}).click();
    await noEditor();
    pending=cli(['pending']);
    assert.equal(pending.length,1);
    assert.equal(pending[0].question,revised);
    assert.deepEqual(pending[0].history,[answeredFirst]);
  }
  await pendingCard.getByRole('button',{name:'编辑追问',exact:true}).click();
  const replyDraft=pendingCard.getByRole('textbox',{name:'编辑追问'});
  const unsavedQuestion='@AI 回复到达时仍在编辑';
  await replyDraft.fill(unsavedQuestion);
  const neighboring=(await list()).find(note=>note.sentence_id==='demo-s2');
  const neighborEdit=await fetch(base+'/api/doc/demo/notes/'+neighboring.id,{
    method:'PATCH',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({version:neighboring.version,body:'同一时间编辑另一条备注'}),
  });
  assert.equal(neighborEdit.status,200);
  const queuePoll=await page.waitForResponse(response=>response.url()===base+'/api/doc/demo/notes'
    && response.request().method()==='GET',{timeout:7000});
  assert.equal((await queuePoll.json()).find(note=>note.id===neighboring.id).body,'同一时间编辑另一条备注');
  assert.equal(await replyDraft.inputValue(),unsavedQuestion);
  assert(await replyDraft.evaluate(input=>input===document.activeElement));
  const answer2=cli(['answer',String(pending[0].id)],'第二轮回答说明边界。');
  await reader.getByRole('status').getByText('这条提问已收到回复，未保存的修改已关闭。').waitFor({timeout:8000});
  await noEditor();
  assert.equal(await pendingCard.getByRole('button',{name:/^编辑/}).count(),0);
  assert.equal(await pendingCard.getByText(pending[0].question,{exact:true}).count(),1);
  await pendingCard.getByRole('button',{name:'追问',exact:true}).click();
  const thirdQuestion='@AI 审阅后继续保留的草稿';
  await pendingCard.getByRole('textbox',{name:'追问',exact:true}).fill(thirdQuestion);
  await cards('demo-s1').first().getByRole('button',{name:'审阅并保存'}).click();
  await page.waitForFunction(()=>document.querySelector('.note-card').dataset.status==='reviewed');
  const afterReview=(await list()).find(note=>note.id===first.note_id);
  assert.equal(afterReview.rounds[1].answer,answer2.rounds[1].answer);
  assert.equal(afterReview.rounds[1].question,pending[0].question);
  assert.equal(await pendingCard.getByRole('button',{name:/^编辑/}).count(),0);
  assert.equal(await pendingCard.getByRole('textbox',{name:'追问',exact:true}).inputValue(),thirdQuestion);
  await pendingCard.getByRole('button',{name:'确定',exact:true}).click();
  await noEditor();
  const [draftFromReview]=cli(['pending']);
  assert.equal(draftFromReview.question,thirdQuestion);
  assert.deepEqual(draftFromReview.history,afterReview.rounds);
  cli(['answer',String(draftFromReview.id)],'第三轮回答使用固定示例数据。');
  await pendingCard.getByRole('button',{name:'审阅并保存'}).click();
  await page.waitForFunction(()=>document.querySelector('.note-card').dataset.status==='reviewed');
  const settled=(await list()).find(note=>note.id===first.note_id);
  assert(settled.rounds.every(round=>round.reviewed_at));
  await page.screenshot({path:join(evidence,'reviewed-conversation.png')});
  await stop();
  await start();
  await page.reload();
  assert.equal(await collapsed(cards('demo-s1').first()),'false');
  assert.deepEqual((await list()).find(note=>note.id===first.note_id),settled);
  assert.deepEqual(cli(['pending']),[]);
  checks.push('R2.1: a long collapsed preview actually truncates; expanded plain and AI cards each display their text once, with status and time retained');
  checks.push('R3: editable pending questions preserve history; unrelated updates preserve an open draft, a reply closes it without submission, and an open follow-up can be saved after reviewing the prior reply');

  await toggle(cards('demo-s1').first()).click();
  await clickConfirm(cards('demo-s1').first());
  await expectCount('[data-group="demo-s1"] .note-card',1);
  assert(await word('demo-s1','paper-zh').evaluate(node=>node.classList.contains('paper-has-notes')));
  await toggle(cards('demo-s1').first()).click();
  await clickConfirm(cards('demo-s1').first());
  await expectCount('[data-group="demo-s1"] .note-card',0);
  assert.equal(await word('demo-s1','paper-zh').evaluate(node=>node.classList.contains('paper-has-notes')),false);
  assert.equal(await cards('demo-s2').count(),1);
  await word('demo-s3','paper-zh').click();
  await reader.getByRole('textbox',{name:'新备注或评论'}).fill('服务器未确认前不能出现卡片');
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  let requestArrived;
  const arrived=new Promise(resolve=>{requestArrived=resolve;});
  await page.route('**/api/doc/demo/notes',async route=>{
    if (route.request().method()!=='POST') {await route.continue();return;}
    requestArrived();
    await blocked;
    await route.fulfill({status:503,contentType:'application/json',body:'{"error":"验收注入的写入失败"}'});
  });
  await reader.getByRole('button',{name:'确定',exact:true}).click();
  await arrived;
  assert.equal(await cards('demo-s3').count(),0);
  assert.equal((await list()).some(note=>note.sentence_id==='demo-s3'),false);
  release();
  await reader.getByRole('status').getByText('验收注入的写入失败').waitFor();
  assert.equal(await reader.getByRole('textbox',{name:'新备注或评论'}).inputValue(),'服务器未确认前不能出现卡片');
  await page.unroute('**/api/doc/demo/notes');
  await reader.getByRole('button',{name:'确定',exact:true}).click();
  await noEditor();
  assert.equal(await cards('demo-s3').count(),1);
  await page.screenshot({path:join(evidence,'annotation-margin.png')});
  checks.push('R2: minimal composer, cancel with no persistence, folded controls, save acknowledgement, retry, delete with marker and neighbor checks');
  const long=demoDocument();
  const fixture=join(dir,'long.html');
  const index=join(dir,'long.json');
  long.sentences.push(
    {id:'demo-s4',en:'Another page.',zh:'另一页。'},
    {id:'demo-s5',en:'Unpaginated prose.',zh:'未分页段落。'},
  );
  const mixedPages=long.markup
    .replace(/(data-paper-view="paper(?:-zh)?">)/g,'$1<div class="paper-tools"><label>原文页码 <select data-paper-page-choice><option>843</option></select></label><span>点击句子可查看或添加备注。 深色下划线表示已有备注。</span></div>')
    .replaceAll('<span class="demo-sentence" data-paper-first="demo-s3"', '<span style="display:block;height:900px"></span><span class="demo-sentence" data-paper-first="demo-s3"')
    .replaceAll('</article></section>','</article><article class="demo-page paper-page"><p><span tabindex="0" data-paper-first="demo-s4" data-paper-sentence="demo-s4">Page two</span></p></article><p><span tabindex="0" data-paper-first="demo-s5" data-paper-sentence="demo-s5">Unpaginated prose</span></p></section>');
  await writeFile(fixture,'<style>html { scroll-padding-top:91px; } .paper-stage { overflow-x:auto; }</style><main id="paper-reader">'+mixedPages+'</main>');
  await writeFile(index,JSON.stringify({title:long.title,title_zh:long.title_zh,pairs:long.sentences}));
  cli(['import','long',fixture,index]);
  for (let n=1;n<=13;n++) {
    const response=await fetch(base+'/api/doc/long/notes',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sentence_id:'demo-s1',body:'前一句的示例备注 '+n}),
    });
    assert.equal(response.status,201);
  }
  const laterNote=await fetch(base+'/api/doc/long/notes',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({sentence_id:'demo-s4',body:'第二页的备注'}),
  });
  assert.equal(laterNote.status,201);
  await page.goto(base+'/p/long#demo-s3');
  assert.equal(await page.getByRole('combobox',{name:'原文页码'}).count(),0);
  assert.equal(await page.getByText('点击句子可查看或添加备注。 深色下划线表示已有备注。',{exact:true}).first().isVisible(),false);
  await page.waitForFunction(()=>{
    const view=document.querySelector('[data-paper-view="'+document.documentElement.dataset.language+'"]');
    const anchor=view.querySelector('[data-paper-first="demo-s3"]');
    return Math.abs(anchor.getBoundingClientRect().top-16)<2;
  },null,{timeout:5000});
  checks.push('R1.7 import: legacy toolbar controls remain hidden and legacy scroll padding does not leave a top gap when opening a deep link');
  const secondPageGroup=group('demo-s4');
  await secondPageGroup.waitFor();
  assert(await secondPageGroup.evaluate(el=>{
    const paper=el.parentElement.previousElementSibling;
    const anchor=paper.querySelector('[data-paper-first="demo-s4"]');
    return paper.matches('.paper-page') && anchor
      && Math.abs(el.getBoundingClientRect().top-anchor.getBoundingClientRect().top)<2;
  }),'an unpaginated anchor must not detach other comments from their printed page');
  const mobile=await browser.newPage({viewport:{width:390,height:600},hasTouch:true});
  await mobile.goto(base+'/p/long#demo-s3');
  assert(await mobile.evaluate(()=>scrollY>500));
  await mobile.locator('[data-paper-view="paper"] [data-paper-first="demo-s3"]').click();
  const mobileEditor=mobile.getByRole('textbox',{name:'新备注或评论'});
  await mobileEditor.waitFor({state:'visible'});
  await mobile.waitForFunction(()=>{
    const form=document.querySelector('.compact-editor');
    const box=form.getBoundingClientRect();
    return box.top>=-1 && box.bottom<=innerHeight+1 && box.right<=innerWidth;
  },null,{timeout:3000});
  assert(await mobileEditor.evaluate(input=>{
    const margin=input.closest('.page-comments');
    const paper=margin.previousElementSibling;
    const nextPaper=margin.parentElement.nextElementSibling.querySelector('.paper-page');
    return paper.querySelector('[data-paper-first="demo-s3"]')
      && margin.querySelectorAll('.note-card').length===13
      && margin.getBoundingClientRect().top>=paper.getBoundingClientRect().bottom
      && margin.getBoundingClientRect().bottom<=nextPaper.getBoundingClientRect().top;
  }));
  await mobile.screenshot({path:join(evidence,'mobile-composer.png')});
  await mobileEditor.fill('在窄屏正文深处也能直接填写。');
  await mobile.getByRole('button',{name:'确定',exact:true}).click();
  const mobileCard=mobile.locator('[data-group="demo-s3"] .note-card');
  await mobileCard.waitFor();
  await mobile.screenshot({path:join(evidence,'mobile-annotation.png')});
  await toggle(mobileCard).tap();
  await mobileCard.getByRole('button',{name:'编辑',exact:true}).tap();
  assert.equal(await mobileCard.getByRole('textbox',{name:'编辑备注'}).inputValue(),'在窄屏正文深处也能直接填写。');
  await mobileCard.getByRole('button',{name:'取消',exact:true}).tap();
  checks.push('R2.3: separate icon buttons provide keyboard and touch access; deletion stays in the header with confirmation and editing is adjacent to the editable item');
  await mobile.locator('[data-paper-view="paper"] [data-paper-first="demo-s5"]').click();
  assert(await mobileEditor.evaluate(input=>{
    const prose=input.closest('.page-comments').previousElementSibling;
    return prose.classList.contains('reader-content') && prose.querySelector('[data-paper-first="demo-s5"]');
  }));
  checks.push('R4: restart over SQLite; in a mixed import, printed-page comments stay with their page and unpaginated prose has adjacent comments. The narrow-screen editor fits after 13 earlier cards and before page two');

  const longNotes=base+'/api/doc/long/notes';
  const footerResponse=await fetch(longNotes,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({sentence_id:'demo-s3',body:Array(40).fill('正文页尾的长备注').join('\n')}),
  });
  assert.equal(footerResponse.status,201);
  const footerNote=await footerResponse.json();
  await page.goto(base+'/p/long');
  const footerCard=page.locator(`[data-note-id="${footerNote.id}"]`);
  await footerCard.waitFor();
  const pageGeometry=()=>page.evaluate(()=>{
    const view=document.querySelector('[data-paper-view="'+document.documentElement.dataset.language+'"]');
    const geometry=el=>{
      const box=el.getBoundingClientRect();
      return {top:box.top+scrollY,bottom:box.bottom+scrollY};
    };
    return {
      papers:[...view.querySelectorAll('.paper-page')].map(geometry),
      footer:geometry(view.querySelector('[data-group="demo-s3"]')),
      following:geometry(view.querySelector('[data-group="demo-s4"]')),
      tail:view.querySelector('.comments-tail')?.offsetHeight ?? 0,
    };
  });
  const originalPages=(await pageGeometry()).papers;
  await page.evaluate(y=>scrollTo(0,y-400),originalPages[1].top);
  await page.screenshot({path:join(evidence,'page-gap-collapsed.png')});
  await toggle(footerCard).click();
  const expanded=await pageGeometry();
  assert.deepEqual(expanded.papers,originalPages,'expanding a long footer note must preserve both paper bounds');
  assert(expanded.footer.bottom>originalPages[1].top+50,'fixture must overflow across the page boundary');
  assert(expanded.following.top>=expanded.footer.bottom+7,'cross-page cards must not overlap');
  await page.screenshot({path:join(evidence,'page-gap-expanded.png')});
  await footerCard.getByRole('button',{name:'编辑',exact:true}).click();
  assert.deepEqual((await pageGeometry()).papers,originalPages,'switching to the editor must preserve the page gap');
  await footerCard.getByRole('textbox',{name:'编辑备注'}).evaluate(input=>{input.style.height='1000px';});
  await page.waitForFunction(()=>{
    const footer=document.querySelector('[data-group="demo-s3"]').getBoundingClientRect();
    const follower=document.querySelector('[data-group="demo-s4"]').getBoundingClientRect();
    return follower.top>=footer.bottom+7;
  });
  assert.deepEqual((await pageGeometry()).papers,originalPages,'resizing the editor must preserve the page gap');
  await footerCard.getByRole('button',{name:'取消',exact:true}).click();
  await toggle(footerCard).click();
  assert.deepEqual((await pageGeometry()).papers,originalPages,'collapsing the note must preserve the page gap');

  const lastCard=cards('demo-s4').first();
  await toggle(lastCard).click();
  await lastCard.getByRole('button',{name:'编辑',exact:true}).click();
  await lastCard.getByRole('textbox',{name:'编辑备注'}).evaluate(input=>{input.style.height='1500px';});
  await page.waitForFunction(()=>document.querySelector(
    '[data-paper-view="'+document.documentElement.dataset.language+'"] .comments-tail').offsetHeight>100);
  const lastControls=lastCard.getByRole('button',{name:'确定',exact:true});
  await lastControls.scrollIntoViewIfNeeded();
  assert(await lastControls.evaluate(button=>{
    const rect=button.getBoundingClientRect();
    return rect.top>=0 && rect.bottom<=innerHeight
      && button.closest('[data-paper-view]').scrollTop===0;
  }),'the end of a long final note must be reachable using the window scroll');
  assert.deepEqual((await pageGeometry()).papers,originalPages,'the final margin overflow must not move paper pages');
  checks.push('R4.2: opening, collapsing and resizing a footer editor preserve both page bounds; margin cards avoid cross-page overlap and final overflow remains reachable through document scrolling');
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'browser-result.json'),JSON.stringify({status:'passed',checks},null,2)+'\n');
  console.log(checks.join('\n'));
} finally {
  if (browser) await browser.close();
  await stop();
  await rm(dir,{recursive:true,force:true});
}
