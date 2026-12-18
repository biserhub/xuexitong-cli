import type { BrowserContext, Dialog, Page, Locator, Response } from 'playwright-core'
import { StopScan } from './http.ts'
import { AuthError, records, SafeError } from './security.ts'
import type { Attachment, Deliver, Target } from './submission.ts'

const origin='https://mooc1.chaoxing.com'
const route=/^\/(?:mooc-ans\/)?mooc2\/work\/(task|preview|dowork|prompt)$/
const assets=new Set(['mooc1','mooc2-ans','s1','s2','p','p.ananas','image','pan','pan-yz','upload','file','d0','d1','d2'])
const editorAssets=new Set(['mooc-res2.chaoxing.com','mooc-res2-gray.chaoxing.com'])
const uploads=new Set(['mooc1','mooc2-ans','pan','pan-yz','upload','file'])
export function permitted(url:URL,method:string,top:boolean) {
  if (url.protocol!=='https:' || url.username || url.password || url.port || !url.hostname.endsWith('.chaoxing.com')) return false
  const host=url.hostname.slice(0,-'.chaoxing.com'.length)
  if (top) return url.origin===origin && route.test(url.pathname) && method==='GET'
  // 作业页把 jQuery 等脚本放在独立静态域。仅允许读取脚本与样式，不作为导航或上传目标。
  if (editorAssets.has(url.hostname)) return method==='GET' && /^\/mooc-ans\/[\w./-]+\.(?:js|css)$/.test(url.pathname)
  if (['GET','HEAD','OPTIONS'].includes(method)) return assets.has(host)
  if (host==='mooc1' && url.pathname==='/upload-ans/ueditorupload/attachment') return method==='POST'
  return method==='POST' && uploads.has(host) &&
    (host!=='mooc1' || /^\/(?:mooc-ans\/)?(?:mooc2\/work|work|upload|ueditor)\//.test(url.pathname))
}

const stop=()=>new StopScan('学习通要求人工验证或限流，请先在官方页面处理。')
const unmatched=(step:string)=>new SafeError('无法核实'+step+'，已停止。')
async function checkPage(page:Page) {
  const body=await page.locator('body').innerText({timeout:2500})
  if (await page.locator('.verify-mask:visible').count() ||
      /请完成(?:人机)?验证|访问过于频繁|请滑动滑块|安全验证|验证码|人脸识别/.test(body)) throw stop()
  if (/^(?:用户登录|登录|超星登录)/.test(await page.title())) throw new AuthError()
  return body
}
async function one(locator:Locator,step:string) {
  const count=await locator.count()
  if (count!==1) throw new SafeError(step+'应有 1 个，实际匹配 '+count+' 个，已停止。')
  return locator
}
async function inspect(page:Page,target:Target) {
  const url=new URL(page.url())
  const body=await checkPage(page)
  if (url.origin!==origin || route.exec(url.pathname)?.[1]!=='dowork' ||
      !/题量\s*[:：]\s*1(?!\d)/.test(body) || /倒计时|限时作答|剩余时间|考试中|已截止|已提交|补交|重做/.test(body)) throw unmatched('作业路径、单题题量或开放状态')
  const keys=[['workid',target.id],['courseid',target.course.courseid],['clazzid',target.course.clazzid]]
  const params=[...url.searchParams,...await page.locator('input[type=hidden]').evaluateAll(nodes=>
    nodes.map(n=>[n.getAttribute('name')||n.id,n.getAttribute('value')||'']))]
  for (const [key,expected] of keys) {
    const values=params.filter(([k])=>k.toLowerCase().replace('classid','clazzid')===key)
    if (!values.length || values.some(([,v])=>v!==expected)) throw unmatched('作业、课程或班级标识')
  }
  await one(page.getByText(target.work.title,{exact:true}).filter({visible:true}),'作业标题')
  const q=await one(page.locator('.questionLi, .question-item'),'题目')
  if (!await q.isVisible() || await q.locator('input[type=radio], input[type=checkbox], select').count()) throw unmatched('单题附件题型')
  return q
}

const fileControls='input[type=file]'
const attachmentButton='[title="附件"], [title="添加附件"], [title="上传附件"], .edui-for-attachment, .edui-for-insertfile'
const submitText=/^提\s*交(?:作业)?$/
const acceptText=/^(?:确\s*定|确\s*认|确定提交|确认提交)$/
const popup='.layui-layer:visible, [role=dialog]:visible, .popDiv:visible, .popbox:visible, .maskDiv:visible:not(:has(.popDiv:visible)), .popDivShow:visible'
async function editorBody(q:Locator) {
  const frame=q.locator('iframe[id^=ueditor_]')
  if (await frame.count()) return (await one(frame,'作答框')).contentFrame().locator('body')
  return q.locator('[contenteditable=true], textarea:visible')
}

const ueditorPanel='.edui-dialog.edui-for-attachment_new:visible'
const pickerUrl=origin+'/mooc-ans/mooc2/js/editor/dialogs/attachment_new/attachment.html'
async function localPicker(panel:Locator) {
  const frame=panel.locator('iframe')
  const body=frame.contentFrame().locator('body')
  // 只选本地上传页的首个选择器。隐藏的“继续添加”和云盘均不参与。
  const picker=body.locator('#uploadToastDiv:visible #popLocal_Upload:visible #pickfiles input[type=file]')
  await picker.waitFor({state:'attached',timeout:18000}).catch(()=>{
    throw new SafeError('本地上传窗口未就绪，未选择文件。')
  })
  if (!await body.evaluate((n,url)=>n.ownerDocument.location.origin+n.ownerDocument.location.pathname===url,pickerUrl) ||
      await body.locator('.uploadFileClass').count() || !await body.locator('#uploadDivId.current').isVisible())
    throw unmatched('本地文件选择窗口或已有上传列表')
  return picker
}

const uploadEndpoint=origin+'/upload-ans/ueditorupload/attachment'
async function uploadedId(receipt:Response|null,file:Attachment) {
  if (!receipt?.ok() || await receipt.finished()) throw new SafeError('未收到附件上传成功响应，未点击提交。')
  // attachmentNew.js 只有在 state 为 SUCCESS 时才插入附件。HTTP 200 也可能是错误说明。
  const data:unknown=await receipt.json().catch(()=>null)
  if (!data || typeof data!=='object' || !('state' in data) || data.state!=='SUCCESS')
    throw new SafeError('附件上传未返回明确成功状态，未点击提交。')
  if (!('original' in data) || data.original!==file.name ||
      !('fileType' in data) || typeof data.fileType!=='string' || !/^\.?pdf$/i.test(data.fileType) ||
      ('size' in data && Number(data.size)!==file.buffer.length) ||
      !('url' in data) || typeof data.url!=='string' || !URL.canParse(data.url,origin))
    throw unmatched('上传回执中的文件名称、类型或大小')
  // 仅解析本次响应的附件标识，不访问服务端给出的地址，也不向模型返回地址。
  const ids=new URL(data.url,origin).searchParams.getAll('objectId')
  if (ids.length!==1 || !ids[0].trim()) throw unmatched('上传回执中的附件标识')
  return ids[0]
}

async function checkInserted(editor:Locator,file:Attachment,id:string,wait=false) {
  const inserted=editor.locator('iframe.attach-iframe')
  if (wait) await inserted.first().waitFor({state:'attached',timeout:12000}).catch(()=>{
    throw new SafeError('未能核实作答区已插入附件，请本人检查草稿。')
  })
  await one(inserted,'学生作答区附件')
  if (!await inserted.evaluate((n,expected)=>n.getAttribute('module')==='insertAttach' &&
      n.getAttribute('filename')===expected.name && n.getAttribute('filetype')?.toLowerCase()==='pdf' &&
      n.getAttribute('objectid')===expected.id,{name:file.name,id}))
    throw new SafeError('作答区附件名称、类型或标识与上传回执不符，已停止。')
}

async function checkEmpty(q:Locator,editor:Locator) {
  if (await editor.count()) {
    await one(editor,'编辑器')
    if (await editor.evaluate(n=>!!((n.textContent||'').trim() || n.getAttribute('value') ||
        n.querySelector('a,img,iframe,video,audio,object,embed,table') || ('value' in n && n.value)))) throw unmatched('作答框为空，可能已有草稿')
  }
  if (await q.locator('.attachment,.attachment-list li,.file-item,.fileName,[data-objectid],textarea,input[type=text]').evaluateAll(
    nodes=>nodes.some(n=>n instanceof HTMLTextAreaElement || n instanceof HTMLInputElement
      ? !!n.value.trim() : !!(n.textContent?.trim() || n.querySelector('a,img') || n.getAttribute('data-objectid'))))) throw unmatched('其他作答控件为空，可能已有附件或草稿')
}

async function pickerFor(page:Page,q:Locator,target:Target,name:string,guard:()=>void) {
  const editor=await editorBody(q)
  await checkEmpty(q,editor)
  if ((await q.innerText()).includes(name)) throw unmatched('题目中已存在同名文件')
  let input=q.locator(fileControls)
  let panel:Locator|undefined
  let embedded=false
  if (!await input.count()) {
    const buttons=q.locator(attachmentButton).filter({visible:true})
    if (!await buttons.count()) throw new SafeError('未找到当前题的附件按钮，编辑器可能未加载完成，未选择文件。')
    const button=await one(buttons,'附件按钮')
    await button.click()
    const dialog=page.locator(ueditorPanel)
    await dialog.or(page.locator(popup)).first().waitFor({state:'visible'})
    if (await dialog.count()) {
      await one(editor,'本地上传对应的编辑器')
      input=await localPicker(await one(dialog,'本地附件窗口'))
      embedded=true
    } else {
      panel=await one(page.locator(popup),'附件窗口')
      const local=panel.getByText(/^(?:本地上传|本地文件|上传本地文件)$/)
      if (await local.count()) await local.click()
      input=panel.locator(fileControls)
      if (!await input.count() && await panel.locator('iframe').count()===1)
        input=panel.locator('iframe').contentFrame().locator(fileControls)
    }
  }
  await one(input,'文件选择控件')
  const accepts=(await input.getAttribute('accept'))?.toLowerCase()
  if (accepts && !/pdf|\*\/\*|application\/\*/.test(accepts)) throw unmatched('PDF 格式支持')
  await inspect(page,target)
  // 选择器加载期间，网页可能异步恢复历史草稿。
  if (embedded) await checkEmpty(q,editor)
  guard()
  return {q,editor,input,embedded,panel}
}

async function upload(page:Page,ready:Awaited<ReturnType<typeof pickerFor>>,file:Attachment,guard:()=>void) {
  const {q,editor,input,embedded,panel}=ready
  // 有的页面选择文件后立刻显示文件名。还必须收到实际文件上传请求的成功响应。
  const sent=page.waitForResponse(res=>{
    const r=res.request()
    const url=new URL(r.url())
    if (embedded && url.origin+url.pathname!==uploadEndpoint) return false
    return r.method()==='POST' && permitted(new URL(r.url()),'POST',false) &&
      /multipart\/form-data|application\/(?:pdf|octet-stream)/i.test(r.headers()['content-type']??'')
  },{timeout:25000}).catch(()=>null)
  await input.setInputFiles(file)
  if (embedded) {
    // 新版 WebUploader 选取文件后直接上传并自动关窗。只核对学生编辑器中的附件。
    const receipt=await sent
    guard()
    const id=await uploadedId(receipt,file)
    await checkInserted(editor,file,id,true)
    await page.locator(ueditorPanel).waitFor({state:'hidden'}).catch(()=>{throw unmatched('上传窗口已经关闭')})
    if (/上传中|上传失败|上传错误|格式不支持|文件过大/.test(await checkPage(page))) throw unmatched('新版附件上传状态')
    return ()=>checkInserted(editor,file,id)
  }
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
      /上传中|上传失败|上传错误|格式不支持|文件过大/.test(await checkPage(page))) throw unmatched('附件上传状态')
}

async function preparePicker(page:Page,target:Target,name:string,guard:()=>void) {
  page.setDefaultTimeout(6000)
  await page.goto(target.work.link,{waitUntil:'commit',timeout:30000})
  await page.locator('body:not([data-redirect])').waitFor({state:'attached',timeout:25000})
  guard()
  await checkPage(page)
  const current=()=>route.exec(new URL(page.url()).pathname)?.[1]
  if (['task','preview'].includes(current()??'')) {
    await page.waitForLoadState('domcontentloaded',{timeout:20000})
    if (/限时|倒计时|计时|人脸|考试|已截止|已提交|重做/.test(await checkPage(page))) throw unmatched('作业开始条件')
    await one(page.getByText(target.work.title,{exact:true}).filter({visible:true}),'开始页标题')
    await (await one(page.getByText(/^开始(?:答题|作答)$/).filter({visible:true}),'开始作答按钮')).click()
    await page.waitForURL(u=>route.exec(u.pathname)?.[1]==='dowork')
  }
  guard()
  await page.waitForLoadState('domcontentloaded',{timeout:25000})
  await page.locator('.questionLi, .question-item').first().waitFor({timeout:18000})
  const q=await inspect(page,target)
  if (await q.locator('.eidtDiv textarea[id^=answer]').count()) {
    // 网页脚本异步把普通文本框替换为富文本编辑器。
    await q.locator(attachmentButton).filter({visible:true}).or(q.locator(fileControls)).first()
      .waitFor({state:'attached',timeout:16000}).catch(()=>{})
    guard()
    await inspect(page,target)
  }
  guard()
  return pickerFor(page,q,target,name,guard)
}

export async function operate(page:Page,target:Target,file:Attachment,guard:()=>void) {
  const ready=await phase('选择文件前',()=>preparePicker(page,target,file.name,guard))
  const recheck=await phase('附件上传及作答区核验',()=>upload(page,ready,file,guard))
  await phase('附件核验通过后，提交前',async()=>{
    await inspect(page,target)
    await recheck?.()
  })
  await phase('页面提交与结果核验',()=>confirmPage(page,guard,recheck))
}

// 仅报告固定阶段和脱敏的错误原因，禁止把浏览器异常中的签名 URL 等带回调用方。
async function phase<T>(name:string,action:()=>Promise<T>) {
  try {return await action()}
  catch(e) {
    if (e instanceof StopScan || e instanceof AuthError) throw e
    throw new SafeError('【'+name+'】'+(e instanceof SafeError ? e.message : '网页操作中断，请核对作业状态。'))
  }
}

const incomplete=/未答|未完成|未做|未作答|空白|失败|不完整|还有.*题|上传中|未上传|未保存|未交齐|未提交成功/
const question=/(?:确认|确定|是否)(?:要|立即)?提交(?:本次)?(?:作业|答案)?(?:吗)?[？?]/
const successText=/^(?:恭喜[你您][，,！!]?\s*)?(?:[你您]的)?(?:作业)?(?:已成功提交|已?提交成功|提交作业成功)[！!。]?\s*(?:[，,、]?(?:请)?等待(?:老师|教师)批阅[！!。]?)?$/
const failureText=/提交失败|未提交成功|提交不成功|提交异常|作业已截止|附件上传失败/
const controls='button,a,[role=button],.dialog_affrim'
async function confirmPage(page:Page,guard:()=>void,recheck?:()=>Promise<void>) {
  guard()
  const primary=page.locator('.sub-button .completeBtn').filter({visible:true,hasText:submitText})
  const button=await one(await primary.count() ? primary :
    page.locator(controls).filter({visible:true,hasText:submitText}),'提交按钮')
  const dialog=page.locator(popup).filter({hasText:/提交/})
  const success=page.getByText(successText).filter({visible:true})
  const failure=page.getByText(failureText).filter({visible:true})
  const challenge=page.locator('.verify-mask:visible')
  if (await success.count() || await failure.count() || await dialog.count())
    throw unmatched('点击前的页面状态')
  const result=success.or(failure).or(challenge)
  let native=false,rejected=false
  const handle=async(d:Dialog)=>{
    const text=d.message().replace(/\s/g,'')
    let allowed=false
    try {
      guard()
      allowed=!native && d.type()==='confirm' && question.test(text) && !incomplete.test(text)
    } catch { /* 验证或取消时一律关闭 */ }
    native=true
    if (allowed) await d.accept().catch(()=>{rejected=true})
    else {rejected=true;await d.dismiss().catch(()=>{})}
  }
  page.on('dialog',handle)
  try {
    guard()
    await button.click()
    if (rejected) throw unmatched('原生确认窗口的内容或作答完整性')
    if (!native) {
      await dialog.or(result).first().waitFor({state:'visible',timeout:10000}).catch(async()=>{
        await checkPage(page)
        throw new SafeError('点击提交后未能识别确认窗口或结果，请核对作业和附件。')
      })
      await checkPage(page)
      if (await failure.count()) throw new SafeError('页面提示提交失败，已停止。')
      if (await dialog.count() && !await success.count()) {
        await one(dialog,'提交确认窗口')
        const text=(await dialog.innerText()).replace(/\s/g,'')
        if (incomplete.test(text)) throw unmatched('作答完整性或上传状态')
        if (native || !question.test(text)) throw unmatched('确认提交的问题')
        // poptoast 的标题也可能是“确认提交”。只认弹窗内可点击的操作控件。
        const choices=dialog.locator(controls).filter({visible:true})
        const choice=await one(choices.filter({hasText:acceptText}).or(choices.filter({hasText:submitText})),'确认提交按钮')
        await recheck?.()
        guard()
        await choice.click()
      }
    }
    await result.first().waitFor({state:'visible',timeout:15000}).catch(async()=>{
      await checkPage(page)
      throw new SafeError('已点击提交，未找到明确的成功提示，请核对作业和附件。')
    })
    guard()
    await checkPage(page)
    const url=new URL(page.url())
    if (rejected || await failure.count() || !await success.count() || url.origin!==origin ||
        !['dowork','prompt'].includes(route.exec(url.pathname)?.[1]??''))
      throw unmatched('提交成功回执')
  } finally {page.off('dialog',handle)}
}

export async function restrict(context:BrowserContext,page:Page,target:Target) {
  let blocked:SafeError|undefined
  // 路由转发不受浏览器每站连接数限制，富文本页面同时加载上百项资源时限制并发。
  const queue:Array<()=>void>=[]
  let active=0
  await context.routeWebSocket('**/*',socket=>socket.close())
  await context.route('**/*',async r=>{
    const req=r.request()
    const url=new URL(req.url())
    const top=req.isNavigationRequest() && !req.frame().parentFrame()
    if (/antispiderShowVerify|\/captcha/i.test(url.pathname)) blocked=stop()
    if (url.hostname==='passport2.chaoxing.com' && req.isNavigationRequest()) blocked=new AuthError()
    if ((top && req.frame()!==page.mainFrame()) || [...url.searchParams].some(([k,v])=>
        (/^workid$/i.test(k) && v!==target.id) || (/^courseid$/i.test(k) && v!==target.course.courseid) ||
        (/^cla(ss|zz)id$/i.test(k) && v!==target.course.clazzid))) blocked=unmatched('页面导航目标或请求中的课程、班级、作业标识')
    if (blocked || !permitted(url,req.method(),top)) return r.abort()
    if (editorAssets.has(url.hostname) && !['script','stylesheet'].includes(req.resourceType())) return r.abort()
    if (req.resourceType()==='image' && url.pathname.startsWith('/mooc-ans/mooc2/js/editor/themes/')) return r.abort()
    const asset=req.method()==='GET' && ['script','stylesheet'].includes(req.resourceType())
    const read=async()=>{
      if (active>=10) await new Promise<void>(resolve=>queue.push(resolve))
      else active++
      try {
        if (blocked || page.isClosed()) return null
        // Playwright 默认只拦截重定向的第一跳。每一跳均交回路由检查。
        return await r.fetch({maxRedirects:0,timeout:asset?8000:20000}).catch(()=>null)
      } finally {
        const next=queue.shift()
        if (next) next()
        else active--
      }
    }
    // 只在静态脚本或样式传输失败且没有 HTTP 响应时再取一次。作答、上传与提交不重发。
    let res=await read()
    if (!res && asset && !blocked && !page.isClosed()) res=await read()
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
      try {guard()} catch(block) {
        if (block instanceof StopScan || block instanceof AuthError || !(e instanceof SafeError)) throw block
      }
      if (!page.isClosed()) await checkPage(page).catch(err=>{if (err instanceof SafeError) throw err})
      throw e
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
    await browser.close().catch(()=>{})
  }
}
