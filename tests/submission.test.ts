import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CookieJar } from 'tough-cookie'
import { chromium } from 'playwright-core'
import { School, StopScan, endpoints } from '../src/http.ts'
import { readPdf, submission, submissionTools, workId, type Target } from '../src/submission.ts'
import { operate, permitted } from '../src/submit-page.ts'
import { approve } from '../src/approve.ts'
import { readProtected, writeProtected } from '../src/security.ts'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'

const pdf=Buffer.from('%PDF-1.7\nDemo\n%%EOF')
const a={course:'示例课程',title:'报告',file:'报告.pdf',index:1}
const base='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/'
const link=base+'task?workId=22&courseId=9&classId=7'
const target:Target={course:{name:a.course,teacher:'',courseid:'9',clazzid:'7',cpi:'8'},id:'22',
  work:{link,title:a.title,status:'未交',index:1}}
const file={name:a.file,mimeType:'application/pdf',buffer:pdf}

test('仅接受单个 PDF 和稳定作业标识，拒绝注入、路径和伪确认',async()=>{
  for (const file of ['../a.pdf','a.pdf.exe','a:a.pdf','C:\\a.pdf','aux.pdf','名字\u202e.pdf'])
    assert.equal(submissionTools.prepare_homework_submission.schema.safeParse({...a,file}).success,false)
  assert.equal(submissionTools.submit_homework.schema.safeParse({confirm:true}).success,false)
  for (const bad of [link+'&workId=22',link.replace('Id=9','Id=8'),link.replace('task','submit'),link.replace('workId','other')])
    assert.throws(()=>workId({...target.work,link:bad},target.course))
  const d=await mkdtemp(join(await realpath(tmpdir()),'pdf-'))
  try {
    await writeFile(join(d,a.file),'not a pdf file')
    await assert.rejects(readPdf(a.file,d))
  } finally {await rm(d,{recursive:true,force:true})}
})

test('只有客户端明确勾选本人确认才批准，取消、超时和中断均拒绝',async()=>{
  const controller=new AbortController()
  let result:unknown
  const server={getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>result} as unknown as Server
  for (result of [null,{action:'decline',content:{confirm:true}},{action:'accept',content:{confirm:false}}])
    assert.equal(await approve(server,'模拟',controller.signal),false)
  result={action:'accept',content:{confirm:true}}
  assert.equal(await approve(server,'模拟',controller.signal),true)
  controller.abort()
  assert.equal(await approve(server,'模拟',controller.signal),false)
})

test('加密预览，取消和变更不上传，成功仅一次并核实，异常不重交，验证停止', {skip:process.platform!=='win32'},async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'xxt-submit-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const dir=join(home,'Desktop')
  await mkdir(dir)
  const path=join(home,'preview')
  await writeFile(join(dir,a.file),pdf)
  let status='未交',id='22',calls=0,yes=false,mode='ok',visits=0,invalidated=0
  const s=new School(new CookieJar(),async url=>{
    visits++
    const key=url.origin+url.pathname
    const ok=(body:string)=>({status:200,body})
    if (key===endpoints.base) return ok('')
    if (key===endpoints.courses) return ok('<div class="course"><a href="/stucoursemiddle?courseid=9&clazzid=7&cpi=8"></a><span class="course-name">示例课程</span></div>')
    if (key===endpoints.middle) return ok('<input id="workEnc" value="fake">')
    if (key===endpoints.homework) return ok('<li onclick="goTask(this)" data="'+link.replace('22',id)+'"><p class="overHidden2">报告</p><span class="status">'+status+'</span></li>')
    if (key===base+'task') return {status:302,location:base+'dowork',body:''}
    throw new Error('不应进入作答页')
  })
  const actions={path,home,confirm:async(text:string)=>{
    assert.match(text,/来源　桌面/)
    assert.match(text,/示例课程/)
    assert.ok(text.includes(a.file))
    return yes
  },invalidate:async()=>{invalidated++},deliver:async()=>{
    calls++
    if (mode==='stop') throw new StopScan('要求人工验证')
    if (mode==='lost') throw new Error('private URL')
    status='待批阅'
  }}
  async function preview(){
    const value=await submission(s,'prepare_homework_submission',a,actions)
    assert.ok('preview_id' in value)
    assert.equal(value.location,'桌面')
    assert.deepEqual(await readFile(join(home,value.folder,a.file)),await readFile(join(dir,a.file)))
    assert.equal(value.uploaded,false)
    assert.ok(!(await readFile(path)).includes(a.file))
    assert.doesNotMatch(JSON.stringify(value),/courseId|workId|binding|https:/)
    return {preview_id:value.preview_id}
  }
  const send=(input:unknown)=>submission(s,'submit_homework',input,actions)
  const other=join(home,'Downloads')
  await mkdir(other)
  await writeFile(join(other,a.file),Buffer.from('%PDF-1.7\nOther\n%%EOF'))
  const ambiguous=await submission(s,'prepare_homework_submission',a,actions)
  assert.ok('choices' in ambiguous && ambiguous.choices?.length===2)
  assert.equal('preview_id' in ambiguous,false)
  assert.equal(visits,0)
  assert.equal(calls,0)
  await assert.rejects(readFile(path),{code:'ENOENT'})
  const choice=ambiguous.choices.find(c=>c.source==='desktop')!
  const chosen=await submission(s,'prepare_homework_submission',{...a,selection:choice.selection},actions)
  assert.ok('preview_id' in chosen && chosen.copied)
  assert.equal(chosen.location,'桌面')
  await rm(join(other,a.file))
  const stale=await preview()
  const original=await readProtected(path) as Record<string,unknown>
  await writeProtected(path,{...original,at:Date.now()-601000})
  await assert.rejects(send(stale),/失效/)
  await writeProtected(path,{...original,binding:'other-session'})
  await assert.rejects(send(stale),/失效/)
  const first=await preview()
  await assert.rejects(send(first),/未获得/)
  yes=true
  await assert.rejects(send(first))
  const second=await preview()
  await writeFile(join(dir,a.file),Buffer.from('%PDF-1.7\nEdit\n%%EOF'))
  await assert.rejects(send(second),/改变/)
  const third=await preview()
  id='33'
  await assert.rejects(send(third),/改变/)
  assert.equal(calls,0)
  assert.equal(invalidated,0)
  const fourth=await preview()
  const result=await send(fourth)
  assert.ok('verified' in result && result.verified)
  await assert.rejects(send(fourth))
  await assert.rejects(preview(),/已交/)
  assert.equal(calls,1)
  assert.equal(invalidated,1)
  status='未交'
  mode='lost'
  const lost=await send(await preview())
  assert.ok('verified' in lost && !lost.verified)
  assert.doesNotMatch(JSON.stringify(lost),/private/)
  assert.equal(calls,2)
  mode='stop'
  await assert.rejects(send(await preview()),/人工验证/)
  const before=visits
  await assert.rejects(preview(),/暂停/)
  assert.equal(visits,before)
  assert.equal(calls,3)
})

test('提交页面限制主机、协议和路径',()=>{
  assert.equal(permitted(new URL(link),'GET',true),true)
  for (const url of ['https://evil.example/','http://mooc1.chaoxing.com/',link.replace('task','exam'),link.replace('mooc1','mooc1.evil')])
    assert.equal(permitted(new URL(url),'GET',true),false)
  assert.equal(permitted(new URL('https://evil.chaoxing.com/upload'),'POST',false),false)
})

test('Edge 完全模拟单题附件、正式确认与回执，拒绝草稿、错题和多题',{skip:process.platform!=='win32'},async t=>{
  const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({serviceWorkers:'block'})
  let html=''
  const ok='<h1>报告</h1>题量：1<div class="questionLi"><textarea></textarea><input type=file accept=".pdf" onchange="fetch(\'upload\',{method:\'POST\',body:this.files[0]});document.querySelector(\'.fileName\').textContent=this.files[0].name"><span class=fileName></span></div>'+
    '<button onclick="document.querySelector(\'dialog\').showModal()">提交</button><dialog role=dialog>确定提交吗？<button onclick="document.body.innerHTML=\'<div>提交成功</div>\'">确定</button></dialog>'
  let uploads=0,status=200
  const destination=link.replace('task','dowork')
  await page.context().route('**/*',r=>{
    const url=r.request().url()
    if (url===link) return r.fulfill({contentType:'text/html',headers:{refresh:'0;url='+destination},body:'<body data-redirect></body>'})
    if (url===destination) return r.fulfill({contentType:'text/html; charset=utf-8',body:html})
    if (url===base+'upload' && r.request().method()==='POST') {
      uploads++
      return r.fulfill({status,body:'{}'})
    }
    return r.abort()
  })
  const simulate=()=>operate(page,target,file,()=>{})
  html='<h1>请完成人机验证</h1>'
  await assert.rejects(simulate(),StopScan)
  for (html of [ok.replace('量：1','量：2'),ok.replace('<textarea>','<textarea>已有内容'),ok.replace('报告','另一份')]) {
    await assert.rejects(simulate(),/核实/)
    assert.equal(await page.locator('input').inputValue(),'')
  }
  assert.equal(uploads,0)
  html=ok
  status=500
  await assert.rejects(simulate(),/核实/)
  assert.equal(await page.locator('dialog').isVisible(),false)
  status=200
  await simulate()
  assert.equal(uploads,2)
  assert.equal(await page.locator('body').innerText(),'提交成功')
})
