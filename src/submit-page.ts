import type { BrowserContext, Page, Locator } from 'playwright-core'
import { StopScan } from './http.ts'
import { AuthError, records, SafeError } from './security.ts'
import type { Attachment, Deliver, Target } from './submission.ts'

const origin='https://mooc1.chaoxing.com'
const route=/^\/(?:mooc-ans\/)?mooc2\/work\/(task|preview|dowork|prompt)$/
const assets=new Set(['mooc1','mooc2-ans','s1','s2','p','p.ananas','image','pan','pan-yz','upload','file','d0','d1','d2'])
const uploads=new Set(['mooc1','mooc2-ans','pan','pan-yz','upload','file'])
export function permitted(url:URL,method:string,top:boolean) {
  if (url.protocol!=='https:' || url.username || url.password || url.port || !url.hostname.endsWith('.chaoxing.com')) return false
  const host=url.hostname.slice(0,-'.chaoxing.com'.length)
  if (top) return url.origin===origin && route.test(url.pathname) && method==='GET'
  if (['GET','HEAD','OPTIONS'].includes(method)) return assets.has(host)
  return method==='POST' && uploads.has(host) &&
    (host!=='mooc1' || /^\/(?:mooc-ans\/)?(?:mooc2\/work|work|upload|ueditor)\//.test(url.pathname))
}

const stop=()=>new StopScan('学习通要求人工验证或限流，请先在官方页面处理。')
const unmatched=()=>new SafeError('无法唯一核实作业、附件入口或页面状态，已停止。')
async function checkPage(page:Page) {
  const body=await page.locator('body').innerText({timeout:2500})
  if (/请完成(?:人机)?验证|访问过于频繁|请滑动滑块|安全验证|验证码|人脸识别/.test(body)) throw stop()
  if (/^(?:用户登录|登录|超星登录)/.test(await page.title())) throw new AuthError()
  return body
}
async function one(locator:Locator) {
  if (await locator.count()!==1) throw unmatched()
  return locator
}
async function inspect(page:Page,target:Target) {
  const url=new URL(page.url())
  const body=await checkPage(page)
  if (url.origin!==origin || route.exec(url.pathname)?.[1]!=='dowork' ||
      !/题量\s*[:：]\s*1(?!\d)/.test(body) || /倒计时|限时作答|剩余时间|考试中|已截止|已提交|补交|重做/.test(body)) throw unmatched()
  const keys=[['workid',target.id],['courseid',target.course.courseid],['clazzid',target.course.clazzid]]
  const params=[...url.searchParams,...await page.locator('input[type=hidden]').evaluateAll(nodes=>
    nodes.map(n=>[n.getAttribute('name')||n.id,n.getAttribute('value')||'']))]
  for (const [key,expected] of keys) {
    const values=params.filter(([k])=>k.toLowerCase().replace('classid','clazzid')===key)
    if (!values.length || values.some(([,v])=>v!==expected)) throw unmatched()
  }
  await one(page.getByText(target.work.title,{exact:true}).filter({visible:true}))
  const q=await one(page.locator('.questionLi, .question-item'))
  if (!await q.isVisible() || await q.locator('input[type=radio], input[type=checkbox], select').count()) throw unmatched()
  return q
}

const fileControls='input[type=file]'
const attachmentButton='[title="附件"], [title="添加附件"], [title="上传附件"], .edui-for-attachment, .edui-for-insertfile'
const submitText=/^提\s*交(?:作业)?$/
const acceptText=/^(?:确\s*定|确\s*认|确定提交|确认提交)$/
const popup='.layui-layer:visible, [role=dialog]:visible, .popDiv:visible, .popbox:visible, .maskDiv:visible, .popDivShow:visible'
async function editorBody(q:Locator) {
  const frame=q.locator('iframe[id^=ueditor_]')
  if (await frame.count()) return (await one(frame)).contentFrame().locator('body')
  return q.locator('[contenteditable=true], textarea:visible')
}

async function upload(page:Page,q:Locator,file:Attachment,guard:()=>void) {
  const editor=await editorBody(q)
  if (await editor.count()) {
    await one(editor)
    if (await editor.evaluate(n=>!!((n.textContent||'').trim() || n.getAttribute('value') ||
        n.querySelector('a,img,iframe,video,audio,object,embed,table') || ('value' in n && n.value)))) throw unmatched()
  }
  if (await q.locator('.attachment,.attachment-list li,.file-item,.fileName,[data-objectid],textarea,input[type=text]').evaluateAll(
    nodes=>nodes.some(n=>n instanceof HTMLTextAreaElement || n instanceof HTMLInputElement
      ? !!n.value.trim() : !!(n.textContent?.trim() || n.querySelector('a,img') || n.getAttribute('data-objectid'))))) throw unmatched()
  if ((await q.innerText()).includes(file.name)) throw unmatched()
  let input=q.locator(fileControls)
  let panel:Locator|undefined
  if (!await input.count()) {
    const button=await one(q.locator(attachmentButton).filter({visible:true}))
    await button.click()
    panel=page.locator(popup)
    await panel.waitFor({state:'visible'})
    const local=panel.getByText(/^(?:本地上传|本地文件|上传本地文件)$/)
    if (await local.count()) await local.click()
    input=panel.locator(fileControls)
    if (!await input.count() && await panel.locator('iframe').count()===1)
      input=panel.locator('iframe').contentFrame().locator(fileControls)
  }
  await one(input)
  const accepts=(await input.getAttribute('accept'))?.toLowerCase()
  if (accepts && !/pdf|\*\/\*|application\/\*/.test(accepts)) throw unmatched()
  guard()
  // 有的页面选择文件后立刻显示文件名。还必须收到实际文件上传请求的成功响应。
  const sent=page.waitForResponse(res=>{
    const r=res.request()
    return r.method()==='POST' && permitted(new URL(r.url()),'POST',false) &&
      /multipart\/form-data|application\/(?:pdf|octet-stream)/i.test(r.headers()['content-type']??'')
  },{timeout:25000}).catch(()=>null)
  await input.setInputFiles(file)
  if (panel) {
    const start=panel.getByText(/^开始上传$/)
    if (await start.isVisible()) await start.click()
    await panel.getByText(file.name,{exact:true}).waitFor({state:'visible',timeout:20000})
    const ok=panel.getByText(acceptText)
    if (await ok.count()) await ok.click()
  }
  // 文件选择框的本地文件名不代表上传成功，要求答案区域呈现附件记录。
  const record=q.locator('.attachment,.attachment-list li,.file-item,.fileName,[data-objectid],a').filter({hasText:file.name})
  const inside=editor.locator('a,[data-objectid]').filter({hasText:file.name})
  const waits=[record.first().waitFor({state:'visible',timeout:20000})]
  if (await editor.count()) waits.push(inside.first().waitFor({state:'visible',timeout:20000}))
  await Promise.any(waits)
  const receipt=await sent
  if (!receipt?.ok() || await receipt.finished() ||
      /上传中|上传失败|上传错误|格式不支持|文件过大/.test(await checkPage(page))) throw unmatched()
}

export async function operate(page:Page,target:Target,file:Attachment,guard:()=>void) {
  page.setDefaultTimeout(6000)
  await page.goto(target.work.link,{waitUntil:'domcontentloaded',timeout:15000})
  await page.locator('body:not([data-redirect])').waitFor({state:'attached'})
  guard()
  const body=await checkPage(page)
  const current=()=>route.exec(new URL(page.url()).pathname)?.[1]
  if (['task','preview'].includes(current()??'')) {
    if (/限时|倒计时|计时|人脸|考试|已截止|已提交|重做/.test(body)) throw unmatched()
    await one(page.getByText(target.work.title,{exact:true}).filter({visible:true}))
    await (await one(page.getByText(/^开始(?:答题|作答)$/).filter({visible:true}))).click()
    await page.waitForURL(u=>route.exec(u.pathname)?.[1]==='dowork')
  }
  guard()
  await page.locator('.questionLi, .question-item').first().waitFor()
  const q=await inspect(page,target)
  guard()
  await upload(page,q,file,guard)
  await inspect(page,target)
  guard()
  const button=await one(page.getByText(submitText).filter({visible:true}))
  const dialog=page.locator(popup).filter({hasText:/提交/})
  const success=page.getByText(/^提交成功[！!]?$/)
  let native=false
  page.once('dialog',async d=>{
    native=true
    try {guard()} catch {await d.dismiss().catch(()=>{});return}
    if (d.type()==='confirm' && /(?:确认|确定|是否).*提交/.test(d.message()) &&
        !/未答|未完成|空白|失败|不完整/.test(d.message())) await d.accept().catch(()=>{})
    else await d.dismiss().catch(()=>{})
  })
  guard()
  await button.click()
  if (!native) {
    await dialog.or(success).first().waitFor({state:'visible',timeout:10000})
    if (await dialog.isVisible() && !await success.isVisible()) {
      guard()
      if (/未答|未完成|空白|失败|不完整|还有.*题|上传中/.test(await dialog.innerText())) throw unmatched()
      await (await one(dialog.getByText(acceptText).filter({visible:true}))).click()
    }
  }
  await success.waitFor({state:'visible',timeout:12000})
  guard()
}

export async function restrict(context:BrowserContext,page:Page,target:Target) {
  let blocked:SafeError|undefined
  await context.routeWebSocket('**/*',socket=>socket.close())
  await context.route('**/*',async r=>{
    const req=r.request()
    const url=new URL(req.url())
    const top=req.isNavigationRequest() && !req.frame().parentFrame()
    if (/antispiderShowVerify|\/captcha/i.test(url.pathname)) blocked=stop()
    if (url.hostname==='passport2.chaoxing.com' && req.isNavigationRequest()) blocked=new AuthError()
    if ((top && req.frame()!==page.mainFrame()) || [...url.searchParams].some(([k,v])=>
        (/^workid$/i.test(k) && v!==target.id) || (/^courseid$/i.test(k) && v!==target.course.courseid) ||
        (/^cla(ss|zz)id$/i.test(k) && v!==target.course.clazzid))) blocked=unmatched()
    if (blocked || !permitted(url,req.method(),top)) return r.abort()
    // Playwright 默认只拦截重定向的第一跳。每一跳均交回路由检查。
    const res=await r.fetch({maxRedirects:0,timeout:20000}).catch(()=>null)
    if (!res) return r.abort()
    if ([403,429].includes(res.status())) blocked=stop()
    if (res.status()===401) blocked=new AuthError()
    if (res.status()>=300 && res.status()<400) {
      const location=res.headers().location
      if (!location || !URL.canParse(location,url)) return r.abort()
      const next=new URL(location,url)
      if (/antispiderShowVerify|\/captcha/i.test(next.pathname)) blocked=stop()
      if (next.hostname==='passport2.chaoxing.com') blocked=new AuthError()
      if (blocked || !top || req.method()!=='GET' || !permitted(next,'GET',true)) return r.abort()
      // 将跳转变成新的顶层 GET，避免浏览器在拦截器外继续跟随重定向。
      return r.fulfill({status:200,contentType:'text/html',headers:{refresh:'0;url='+next.href},
        body:'<body data-redirect></body>'})
    }
    await r.fulfill({response:res})
  })
  return ()=>{if (blocked) throw blocked}
}

export const deliver:Deliver=async(s,target,file,signal)=>{
  const {chromium}=await import('playwright-core')
  const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true,timeout:15000})
  const timer=setTimeout(()=>void browser.close().catch(()=>{}),90000)
  const cancel=()=>void browser.close().catch(()=>{})
  signal?.addEventListener('abort',cancel,{once:true})
  try {
    signal?.throwIfAborted()
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block'})
    await context.addCookies(records(s.jar).filter(c=>c.domain==='chaoxing.com'||c.domain==='mooc1.chaoxing.com')
      .map(c=>({name:c.name,value:c.value,domain:(c.domain_specified?'.':'')+c.domain,path:c.path,
        secure:true,httpOnly:true,...(c.expires===null?{}:{expires:c.expires})})))
    const page=await context.newPage()
    const check=await restrict(context,page,target)
    const guard=()=>{signal?.throwIfAborted();check()}
    try {await operate(page,target,file,guard)}
    catch(e) {
      guard()
      if (!page.isClosed()) await checkPage(page).catch(err=>{if (err instanceof SafeError) throw err})
      throw e
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
    await browser.close().catch(()=>{})
  }
}
