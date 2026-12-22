import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { parseDocument } from 'htmlparser2'
import { CookieJar } from 'tough-cookie'
import { School, StopScan, endpoints, type Transport } from '../src/http.ts'
import { tools } from '../src/study.ts'
import { elements } from '../src/parse.ts'
import { viewSchema, viewWork } from '../src/view-work.ts'
import { resources, imageBlocks } from '../src/question-media.ts'
import { checkPicture } from '../src/materials.ts'

const course={name:'示例课程',teacher:'教师',courseid:'1',clazzid:'2',cpi:'3'}
const args={course:course.name,title:'示例练习一',index:1}
const base='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/'
const qs='?workId=42&courseId=1&classId=2&enc=private'
const start=base+'task'+qs
const answer=base+'dowork'+qs
const ok=(body:string)=>({status:200,body})
const redirect=(location:string)=>({status:302,location,body:''})
const row=(label='',url=start,status='未交')=>'<li onclick="goTask(this)" data="'+url+'"><p class="overHidden2">'+args.title+
  '</p><span class="status">'+status+'</span><span>'+label+'</span></li>'
const head='<h1>'+args.title+'</h1>'
const picture='https://p.ananas.chaoxing.com/star3/origin/abcdef0123456789'
const question=head+'题量：1<div class="questionLi"><div class="qtContent">如图求解<img src="'+picture+'"></div>'+
  '<div class="option-content">选项A</div><div class="mark_answer"><span class="option-content">隐藏解析</span></div>'+
  '<iframe class="attach-iframe" filename="题目.pdf" src="https://evil.invalid/"></iframe>'+
  '<textarea id="answer1">&lt;p&gt;我的草稿&lt;/p&gt;</textarea><input type="radio" checked value="secret">'+
  '<div contenteditable="true"><iframe class="attach-iframe" filename="草稿.pdf"></iframe><img src="'+picture+'"></div>'+
  '<div hidden><img src="'+picture+'"><textarea>隐藏文本</textarea></div><textarea id="rightAnswer">隐藏解析</textarea>'+
  '<form action="/submit"><button>提交</button></form>'+
  '<script>fetch("/save")</script></div>'

function fixture(list=row(),respond:(u:URL)=>Awaited<ReturnType<Transport>>=url=>url.pathname.endsWith('task') ? redirect(answer) : ok(question)) {
  const hits:string[]=[]
  const school=new School(new CookieJar(),async(u,_h,b)=>{
    assert.equal(b,undefined,'查看过程不得发出 POST')
    const key=u.origin+u.pathname
    if (key===endpoints.base) return ok('')
    if (key===endpoints.courses) return ok('<div class="course"><a href="/stucoursemiddle?courseid=1&clazzid=2&cpi=3"></a><span class="course-name">示例课程</span></div>')
    if (key===endpoints.middle) return ok('<input id="workEnc" value="a"><input id="enc" value="b">')
    if (key===endpoints.homework) return ok(list)
    hits.push(u.href)
    return respond(u)
  })
  const view=(params={})=>viewWork(school,course,viewSchema.parse({...args,...params}))
  return {school,hits,view}
}

test('计时未知先停，风险编号绑定作业、参数和会话，查看期间不执行脚本或提交',async()=>{
  const {school,hits,view}=fixture()
  const a=await view()
  assert.equal(a.needsConfirmation,true)
  if (!('risk_ref' in a)) throw new Error()
  assert.deepEqual(hits,[start])
  const risk_ref=a.risk_ref
  for (const changed of [{include_draft:true},{risk_ref:'0'.repeat(13)+'.'+'a'.repeat(64)}])
    assert.equal((await view({risk_ref,...changed})).needsConfirmation,true)
  const different=fixture(row('',start.replace('42','43')),()=>redirect(answer.replace('42','43')))
  assert.equal((await different.view({risk_ref})).needsConfirmation,true)
  assert.equal(different.hits.length,1)
  const b=await view({risk_ref})
  assert.ok('items' in b && b.entered)
  assert.deepEqual(b.items[0].options,['选项A'])
  assert.match(b.items[0].stem!,/如图求解/)
  assert.deepEqual(b.files.map(x=>x.name),['','题目.pdf'])
  assert.equal(b.files[1].available,false)
  assert.equal(imageBlocks(b).length,0)
  assert.equal(hits.filter(x=>x===answer).length,1)
  assert.doesNotMatch(JSON.stringify(b),/secret|private|草稿|解析|https|preview_id|risk_ref/)
  assert.doesNotMatch(JSON.stringify(school.cache.data),/题目|草稿|示例练习一/)
  school.cache.data.binding='b'.repeat(64)
  assert.equal((await view({risk_ref})).needsConfirmation,true)
})

test('显式查看普通作业支持直接入口和可识别草稿，默认查询仍不进入',async()=>{
  const {school,hits}=fixture(row('不限时',answer))
  const result=await tools.view_homework.run(school,{...args,include_draft:true})
  assert.match(JSON.stringify(result),/我的草稿/)
  assert.match(JSON.stringify(result),/草稿.pdf/)
  assert.doesNotMatch(JSON.stringify(result),/隐藏文本|隐藏解析|secret/)
  assert.match(JSON.stringify(result),/"checkedPositions":\[1\]/)
  assert.deepEqual(hits,[answer])
  await assert.rejects(school.detail(answer),/作答页/)
  assert.deepEqual(hits,[answer])
  for (const extra of [{url:answer},{submit:true},{file:'a.pdf'},{preview_id:'x'},{include_draft:'true'}])
    assert.equal(viewSchema.safeParse({...args,...extra}).success,false)
})

test('列表、目标、限时、开始页校验失败均在进入前停止',async()=>{
  for (const list of [row('限时30分钟'),row('考试'),row('',start,'已交'),row()+row(),row('',start+'&workid=1'),
    row('不限时').replace('<li ','<li data-limit-time="60" '),row('<input type="hidden" id="isLimitTime" value="1">'),
    row('',start+'&courseid=3'),row('',start+'&isTimed=1'),row().replace(args.title,'其他题')]) {
    const f=fixture(list)
    await assert.rejects(f.view())
    assert.deepEqual(f.hits,[])
  }
  for (const destination of [answer.replace('42','43'),answer.replace('Id=2','Id=8'),answer+'&action=submit',
    answer+'&limitTime=30',answer.replace('dowork','submit'),answer.replace('dowork','save'),answer.replace('mooc1','evil')]) {
    const f=fixture(row('不限时'),()=>redirect(destination))
    await assert.rejects(f.view())
    assert.deepEqual(f.hits,[start])
  }
  const link='<a href="'+answer+'">开始答题</a>'
  const blocked=fixture(row(),()=>ok(head+'限时答题'+link))
  await assert.rejects(blocked.view(),/限时/)
  assert.deepEqual(blocked.hits,[start])
  const ordinary=fixture(row(),u=>ok(u.href===start ? head+'<span>不限时</span>'+link : question))
  assert.equal((await ordinary.view()).entered,true)
  assert.deepEqual(ordinary.hits,[start,answer])
  const staticPage=fixture(row(),()=>ok(head+'<button onclick="start()">开始答题</button>'))
  assert.equal((await staticPage.view()).entered,false)
  assert.deepEqual(staticPage.hits,[start])
})

test('隐藏不限时标记或标题不足以解除计时未知，五分钟后原编号失效',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const f=fixture(row('不限时').replace('<span>不限时','<span hidden>不限时'))
  const initial=await f.view()
  assert.ok('risk_ref' in initial)
  t.mock.timers.tick(300001)
  // CLI 的每次调用都会构造新的 School，只有会话绑定保持不变。
  const next=fixture()
  const expired=await next.view({risk_ref:initial.risk_ref})
  assert.equal(expired.needsConfirmation,true)
  assert.deepEqual([...f.hits,...next.hits],[start,start])
  const titled=fixture(row().replace(args.title,'不限时'))
  assert.equal((await titled.view({title:'不限时'})).needsConfirmation,true)
  assert.deepEqual(titled.hits,[start])
})

test('隐藏的验证弹窗和提示文字不阻断作业预览或作答页读取',async()=>{
  const prompt='<span>安全验证：请完成人机验证，输入验证码</span>'
  for (const overlay of [
    '<div class="verify-mask" style="display:none"></div>',
    '<div class="verify-mask" hidden>'+prompt+'</div>',
    '<section style="color: red; DISPLAY : none !important;"><div class="verify-mask">'+prompt+'</div></section>',
    '<section hidden><div class="verify-mask">请滑动滑块</div></section>',
    '<div style="visibility:hidden" class="verify-mask">'+prompt+'</div>',
    '<template><div class="verify-mask">'+prompt+'</div></template>',
    '<script>const msg="请完成验证"</script>'
  ]) {
    const f=fixture(row('不限时',answer),()=>ok(question+overlay))
    const result=await f.view()
    assert.ok('items' in result && result.entered)
    assert.match(result.items[0].stem!,/如图求解/)
    assert.deepEqual(f.hits,[answer])
    assert.equal(await f.school.detail(start),question+overlay)
  }
})

test('作业列表也区分隐藏模板和当前验证，不从列表误进详情',async()=>{
  const normal=fixture(row()+'<div hidden><div class="verify-mask">请完成验证</div></div>')
  const list=await tools.list_homework.run(normal.school,{course:course.name})
  assert.match(JSON.stringify(list),/示例练习一/)
  assert.deepEqual(normal.hits,[])
  const blocked=fixture(row()+'<div class="verify-mask">请完成验证</div>')
  await assert.rejects(blocked.view(),StopScan)
  assert.deepEqual(blocked.hits,[])
})

test('可见或无法判断的验证弹窗、验证重定向和限流仍然立即停止',async()=>{
  const hidden='<div style="display:none" class="verify-mask"></div>'
  for (const response of [
    ok(question+'<div class="verify-mask"></div>'),
    ok(question+hidden+'<div class="verify-mask" style="display:block"></div>'),
    ok(question+hidden+'<strong>请完成<span>人机</span>验证</strong>'),
    ok(question+hidden+'请滑动滑块'),ok(question+hidden+'请输入验证码'),
    ok(question+hidden+'<title>安全验证</title>'),ok(question+hidden+'9010 验证码'),
    ok(question+'<div style="display:none;display:block" class="verify-mask"></div>'),
    {status:403,body:question+hidden},{status:429,body:question+hidden},
    redirect('https://mooc1.chaoxing.com/antispiderShowVerify.ac')
  ]) {
    const f=fixture(row('不限时'),()=>response)
    await assert.rejects(f.view(),StopScan)
    assert.deepEqual(f.hits,[start])
  }
})

test('验证码、作答页重定向、返回页面不符均停止，不跟进或重试',async()=>{
  for (const reply of [ok('请滑动滑块'),redirect(answer),redirect(base+'submit'),ok(head+'倒计时'),
    ok(question.replace(args.title,'错误作业')),ok(question+'<input type=hidden name=workid value=43>')]) {
    const f=fixture(row('不限时',answer),()=>reply)
    await assert.rejects(f.view(),reply.body==='请滑动滑块' ? StopScan : Error)
    assert.deepEqual(f.hits,[answer])
  }
  const f=fixture()
  f.school.cache.data.checkpoint={at:Date.now(),scope:'',done:[],reason:'验证'}
  await assert.rejects(f.view(),/中断/)
  assert.equal(f.hits.length,0)
})

test('按需读取题图和附件，过滤外站、脚本、跳转路径和伪装文件，JSON 不泄露资源地址',async t=>{
  const root=await mkdtemp(join(tmpdir(),'view-work-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const pdf=Buffer.from('%PDF-1.4\nsample')
  const doc=parseDocument('<img src="data:image/png;base64,'+png+'"><img src="https://evil.invalid/p.png">'+
    '<img src="'+picture+'"><a href="https://d0.cldisk.com/download/test?secret=1">文件.pdf</a>'+
    '<a href="javascript:submit()">提交.pdf</a>')
  const nodes=new Map(elements(doc).map(n=>[n,1]))
  const hits:string[]=[]
  const fetch=async (url:URL)=>{
    hits.push(url.pathname)
    return Object.assign(Readable.from([url.origin.includes('ananas') ? Buffer.from(png,'base64') : pdf]),{headers:{}}) as IncomingMessage
  }
  const opts={include_images:true,download_attachments:true}
  const r=await resources(nodes,opts,root,fetch)
  assert.deepEqual(hits,['/star3/origin/abcdef0123456789','/download/test'])
  assert.deepEqual(imageBlocks(r).map(x=>x.data),[png,png])
  assert.equal(r.files.filter(f=>f.path).length,3)
  assert.deepEqual(await readFile(r.files[3].path!),pdf)
  assert.doesNotMatch(JSON.stringify(r),/secret|iVBOR|https:|javascript:/)
  for (const link of [picture.replace('https:','http:'),picture.replace('com','com.invalid'),picture.replace('star3','submit'),
    picture.replace('origin','%2f'),picture.replace('p.ananas','me@p.ananas')]) assert.throws(()=>checkPicture(new URL(link)))
  await assert.rejects(resources(new Map(elements(parseDocument('<img src="data:image/png;base64,PHNjcmlwdD4=">')).map(n=>[n,1])),opts,root,fetch),/格式/)
})
