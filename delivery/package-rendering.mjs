import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

const testDirectory=process.env.PACKAGE_TEST_DIR;
if (!testDirectory) throw new Error('PACKAGE_TEST_DIR must contain legacy-app, before.sqlite, candidate.sqlite and roundtrip.sqlite');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const evidence=join(testDirectory,'visual');
await mkdir(evidence,{recursive:true});
const services=[];
let browser;

async function openServer(cwd,file) {
  const reservation=createServer();
  reservation.listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port=reservation.address().port;
  await new Promise(done=>reservation.close(done));
  const server=spawn(process.execPath,['src/cli.mjs','serve'],{
    cwd,env:{...process.env,PORT:String(port),PAPER_NOTES_DB:join(testDirectory,file)},stdio:'ignore',
  });
  services.push(server);
  const url='http://127.0.0.1:'+port;
  for (let tries=0;tries<60;tries++) {
    if (server.exitCode!==null) throw new Error('Paper Notes process exited');
    if (await fetch(url+'/p/shardstore').then(r=>r.ok,()=>false)) return url;
    await new Promise(done=>setTimeout(done,50));
  }
  throw new Error('Paper Notes did not start');
}

const notesFrom=url=>fetch(url+'/api/doc/shardstore/notes').then(res=>res.json());
const semantic=notes=>notes.map(({id,document,rounds,...note})=>({
  ...note,rounds:rounds.map(({id,note_id,...round})=>round),
}));

async function readView(page,locale) {
  await page.getByRole('button',{name:locale==='paper' ? '英文论文' : '中文论文'}).click();
  const view=page.locator(`[data-paper-view="${locale}"]`);
  await view.waitFor({state:'visible'});
  await view.locator('.note-card').first().waitFor();
  await view.evaluate(async element=>{
    const images=[...element.querySelectorAll('img')];
    for(const image of images) image.loading='eager';
    await Promise.all(images.map(image=>image.decode()));
    await document.fonts.ready;
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  });
  return view;
}

async function belowPageGeometry(view) {
  return view.evaluate(element=>[...element.querySelectorAll('.paper-page')].map(page=>{
    const pageRect=page.getBoundingClientRect();
    return {id:page.id,width:pageRect.width,height:pageRect.height,
      anchors:[...page.querySelectorAll('[data-paper-first]')].map(anchor=>{
        const box=anchor.getBoundingClientRect();
        return {id:anchor.dataset.paperFirst,x:box.left-pageRect.left,y:box.top-pageRect.top,width:box.width,height:box.height};
      }),
      images:[...page.querySelectorAll('img')].map(image=>{
        const box=image.getBoundingClientRect();
        return {width:box.width,height:box.height,x:box.left-pageRect.left,y:box.top-pageRect.top,pixels:[image.naturalWidth,image.naturalHeight]};
      }),
      tables:[...page.querySelectorAll('table')].map(table=>{
        const box=table.getBoundingClientRect();
        return {rows:table.rows.length,width:box.width,height:box.height,x:box.left-pageRect.left,y:box.top-pageRect.top};
      }),
    };
  }));
}

async function interaction(page,view,notes,variant) {
  await page.bringToFront();
  const note=notes.find(entry=>entry.body.length>0);
  const id=note.sentence_id;
  const word=view.locator(`[data-paper-first~="${id}"]`);
  const group=view.locator(`[data-group="${id}"]`);
  const matching=view.locator(`[data-paper-sentence~="${id}"]`);
  const first=group.locator('.note-card').first();
  const count=notes.filter(entry=>entry.sentence_id===id).length;
  const opener=first.locator('.note-toggle');
  await first.waitFor();
  assert.equal(await matching.first().evaluate(el=>el.classList.contains('paper-has-notes')),true);
  assert.equal(await opener.getAttribute('aria-expanded'),'false');
  await word.scrollIntoViewIfNeeded();
  const scroll=await page.evaluate(()=>scrollY);
  await word.hover();
  assert.equal(await group.locator('.is-hovered').count(),count);
  assert.equal(await opener.getAttribute('aria-expanded'),'false');
  assert.equal(await page.evaluate(()=>scrollY),scroll);
  await word.click();
  assert.equal(await group.locator('.is-related').count(),count);
  assert.equal(await matching.first().evaluate(el=>el.classList.contains('paper-selected')),true);
  assert.equal(new URL(page.url()).hash,'#'+id);
  await opener.click();
  assert.equal(await first.locator('.note-details').isVisible(),true);
  const details=await first.locator('.note-details').innerText();
  const locale=await view.getAttribute('data-paper-view');
  const screenshot=await first.screenshot({path:join(evidence,`${locale}-note-${variant}.png`)});
  await page.keyboard.press('Escape');
  assert.equal(await view.locator('.paper-selected').count(),0);
  assert.equal(await view.locator('.is-related').count(),0);
  assert.equal(await opener.getAttribute('aria-expanded'),'true');
  assert.equal(new URL(page.url()).hash,'');
  await opener.click();
  await first.hover();
  assert.equal(await matching.first().evaluate(el=>el.classList.contains('paper-hover')),true);
  await page.getByRole('button',{name:'目录',exact:true}).hover();
  assert.equal(await view.locator('.paper-hover,.is-hovered').count(),0);

  const annotated=new Set(notes.map(n=>n.sentence_id));
  const freeId=await view.evaluate((root,known)=>{
    const ids=new Set(known);
    const keys=[...root.querySelectorAll('[data-paper-first]')].flatMap(el=>el.dataset.paperFirst.split(' '));
    return keys.find(key=>!ids.has(key));
  },[...annotated]);
  const freeWord=view.locator(`[data-paper-first~="${freeId}"]`).first();
  await freeWord.click();
  const form=view.getByRole('textbox',{name:'新备注或评论'});
  await form.waitFor();
  await form.fill('临时验证草稿');
  await page.keyboard.press('Escape');
  assert.equal(await form.count(),0);
  await freeWord.click();
  assert.equal(await form.inputValue(),'临时验证草稿');
  await view.locator('.compact-editor').getByRole('button',{name:'取消'}).click();
  assert.equal(await form.count(),0);
  return {screenshot,behavior:{id,count,details}};
}

async function compareCardPixels(page,before,after) {
  if (before.equals(after)) return {differentPixels:0,maxChannelDelta:0};
  return page.evaluate(async urls=>{
    async function pixels(url) {
      const image=new Image();
      image.src=url;
      await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=image.width;
      canvas.height=image.height;
      const context=canvas.getContext('2d');
      context.drawImage(image,0,0);
      return context.getImageData(0,0,image.width,image.height);
    }
    const [left,right]=await Promise.all(urls.map(pixels));
    if (left.width!==right.width || left.height!==right.height) throw new Error('note card dimensions differ');
    let differentPixels=0,maxChannelDelta=0;
    for(let i=0;i<left.data.length;i+=4) {
      const delta=Math.max(...[0,1,2,3].map(offset=>Math.abs(left.data[i+offset]-right.data[i+offset])));
      if (delta) differentPixels++;
      maxChannelDelta=Math.max(maxChannelDelta,delta);
    }
    return {differentPixels,maxChannelDelta};
  },[before,after].map(png=>'data:image/png;base64,'+png.toString('base64')));
}

try {
  const legacy=await openServer(join(testDirectory,'legacy-app'),'before.sqlite');
  const candidate=await openServer(process.cwd(),'candidate.sqlite');
  const restored=await openServer(process.cwd(),'roundtrip.sqlite');
  const notes=await notesFrom(legacy);
  assert(notes.length);
  assert.deepEqual(await notesFrom(candidate),notes,'attachment must preserve every original database note row');
  assert.deepEqual(semantic(await notesFrom(restored)),semantic(notes),'fresh import must preserve annotation data');
  browser=await chromium.launch(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE} : {});
  const pixelReader=await browser.newPage();
  const result={notes:notes.length,languages:[],screenshots:0,status:'passed'};
  const errors=[];
  for(const locale of ['paper','paper-zh']) {
    const pages=await Promise.all([legacy,candidate].map(async url=>{
      const page=await browser.newPage({viewport:{width:1440,height:1200}});
      page.on('pageerror',error=>errors.push(error.message));
      await page.goto(url+'/p/shardstore');
      return {page,view:await readView(page,locale)};
    }));
    const layouts=await Promise.all(pages.map(({view})=>belowPageGeometry(view)));
    assert.equal(layouts[0].length,15);
    assert.deepEqual(layouts[1],layouts[0],`${locale}: page, image, table or anchor geometry differs`);
    const marginLayouts=await Promise.all(pages.map(({view})=>view.evaluate(element=>
      [...element.querySelectorAll('.note-card')].map(card=>{
        const box=card.getBoundingClientRect();
        return {id:card.dataset.noteId, status:card.dataset.status, text:card.innerText,
          left:box.left, top:box.top+scrollY, width:box.width, height:box.height};
      }))));
    assert.deepEqual(marginLayouts[1],marginLayouts[0],`${locale}: annotation cards differ`);
    for(let i=0;i<layouts[0].length;i++) {
      const screenshots=[];
      for(const [variant,{view}] of pages.entries()) {
        const path=join(evidence,`${locale}-${i+1}-${variant}.png`);
        screenshots.push(await view.locator('.paper-page').nth(i).screenshot({path}));
      }
      assert(screenshots[0].equals(screenshots[1]),`${locale} page ${i+1}: screenshot pixels differ`);
      result.screenshots++;
    }
    const [before,after]=pages;
    const baselineBehavior=await interaction(before.page,before.view,notes,'before');
    const migratedBehavior=await interaction(after.page,after.view,notes,'after');
    assert.deepEqual(migratedBehavior.behavior,baselineBehavior.behavior,`${locale}: note interactions differ`);
    const noteCard=await compareCardPixels(pixelReader,baselineBehavior.screenshot,migratedBehavior.screenshot);
    // Isolated glyph antialiasing varies by a few levels between Chrome surfaces.
    assert(noteCard.differentPixels<=16 && noteCard.maxChannelDelta<=3,`${locale}: visible card difference ${JSON.stringify(noteCard)}`);
    for(const {page} of pages) await page.close();
    result.languages.push({locale,pages:layouts[0].length,anchorStarts:layouts[0].flatMap(x=>x.anchors).length,noteCard});
  }
  assert.deepEqual(await notesFrom(candidate),notes,'visual and interaction probes must leave notes unchanged');
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
} finally {
  if (browser) await browser.close();
  await Promise.all(services.map(async server=>{
    if (server.exitCode!==null) return;
    const done=once(server,'exit');
    server.kill('SIGTERM');
    await done;
  }));
}
