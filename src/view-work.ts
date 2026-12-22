import { createHmac } from 'node:crypto'
import { parseDocument } from 'htmlparser2'
import { isTag, type Element } from 'domhandler'
import { z } from 'zod'
import { SafeError, message } from './security.ts'
import { School, StopScan } from './http.ts'
import { homework, summary } from './homework.ts'
import { beijing, clean, css, detail, elements, hasTimingFlag, text, timingFlag, untimedLabel, type Course } from './parse.ts'
import { questionPart, questions } from './learning.ts'
import { resources } from './question-media.ts'
import { courseKey } from './term.ts'
import { minute } from './cache.ts'

export const viewSchema=z.strictObject({
  course:z.string().trim().min(1).max(200),index:z.number().int().positive(),title:z.string().trim().min(1).max(140),
  include_draft:z.boolean().default(false),include_images:z.boolean().default(false),
  download_attachments:z.boolean().default(false),offset:z.number().int().min(0).max(10000).default(0),
  limit:z.number().int().min(1).max(10).default(5),
  risk_ref:z.string().regex(/^\d{13}\.[0-9a-f]{64}$/).optional()
})
type View=z.output<typeof viewSchema>
class UnknownTiming extends Error {}
const mismatch=()=>new SafeError('无法唯一核对课程、班级或作业，已停止。')
const restricted=()=>new SafeError('疑似考试、限时、受限或非开放作业，已停止。')
const unlimited=/(?:(?:作答|答题)时长[：:])?(?:不限时|不计时|无时间限制|无作答时长限制)/g
function screen(value:string) {
  if (/考试|限时|计时|剩余时间|作答时长|答题时长|人脸识别|一旦开始|仅可进入|已截止|补交|重做|已提交/.test(value.replace(/\s/g,'').replace(unlimited,'')))
    throw restricted()
}

function idOf(url:URL,c:Course) {
  const ids:string[]=[]
  for (const [key,value] of url.searchParams) {
    if (/^workid$/i.test(key)) ids.push(value)
    if ((/^courseid$/i.test(key) && value!==c.courseid) ||
        (/^cla(ss|zz)id$/i.test(key) && value!==c.clazzid)) throw mismatch()
    if (timingFlag(key,value) || /exam/i.test(key) && !/^(0|false)$/i.test(value)) throw restricted()
    if (/^(action|method|_method|submit|save|upload|answer|callback|redirect)$/i.test(key)) throw mismatch()
  }
  if (ids.length!==1 || !/^[1-9]\d*$/.test(ids[0])) throw mismatch()
  return ids[0]
}

function inspect(html:string,c:Course,id:string,title:string,entered:boolean) {
  const doc=parseDocument(html)
  const ns=elements(doc)
  const body=text(doc)
  if (hasTimingFlag(ns)) throw restricted()
  for (const n of ns) {
    if (n.name!=='input' || n.attribs.type!=='hidden') continue
    const key=n.attribs.name || n.attribs.id || ''
    const value=n.attribs.value || ''
    if ((/^workid$/i.test(key) && value!==id) || (/^courseid$/i.test(key) && value!==c.courseid) ||
        (/^cla(ss|zz)id$/i.test(key) && value!==c.clazzid)) throw mismatch()
  }
  if (!ns.some(n=>!['html','head','title'].includes(n.name) &&
    questionPart(n) && clean(text(n),141)===title)) throw mismatch()
  const info=detail(html,Date.now())
  if (info.overdue || (info.start && info.start>beijing(Date.now()))) throw restricted()
  screen(body)
  const clear=ns.some(n=>untimedLabel(n) && questionPart(n) && text(n)!==title)
  // 只接受原页上的明确 GET 链接。没有直链时不模拟点击“开始作答”或构造地址。
  const links=entered ? [] : ns.filter(n=>n.name==='a' && /^(开始作答|开始答题|进入作答)$/.test(text(n)) &&
    n.attribs.href && !n.attribs.onclick && n.attribs.disabled===undefined && questionPart(n))
  const hasQuestions=ns.some(n=>(css(n,'questionLi') || css(n,'question-item') || css(n,'qtContent')) && questionPart(n))
  return {info,clear,links,hasQuestions}
}

function insideAnswer(node:Element,block:Element) {
  for (let n=node;n!==block && n.parent && isTag(n.parent);n=n.parent)
    if (n.attribs.contenteditable==='true' || /editor|draft|eidtDiv|studentAnswer|myAnswer/i.test(n.attribs.class||'')) return true
  return false
}

function draftField(node:Element,block:Element) {
  for (let n=node;n!==block && n.parent && isTag(n.parent);n=n.parent) {
    const a=n.attribs
    if (a.hidden!==undefined || a['aria-hidden']==='true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style||'') ||
        /token|password|analysis|standardAnswer|rightAnswer|correctAnswer|feedback|mark_answer|explain/i.test([a.name,a.id,a.class].join(' ')))
      return false
  }
  return true
}

function draft(block:Element) {
  const parts=elements(block).filter(n=>draftField(n,block))
  const inputs=parts.filter(n=>n.name==='input' && /^(checkbox|radio)$/.test(n.attribs.type))
  const fields=parts.filter(n=>n.name==='textarea' || n.attribs.contenteditable==='true')
  const content=fields.slice(0,20).map(n=>{
    const raw=text(n)
    return clean(n.name==='textarea' ? text(parseDocument(raw)) : raw,4001)
  }).filter(Boolean)
  return {text:content.map(s=>s.slice(0,4000)),truncated:inputs.length>100 || fields.length>20 || content.some(s=>s.length>4000),
    checkedPositions:inputs.slice(0,100).flatMap((n,i)=>n.attribs.checked!==undefined ? [i+1] : []),
    attachmentNames:parts.filter(n=>css(n,'attach-iframe') && insideAnswer(n,block))
      .slice(0,20).map(n=>clean(n.attribs.filename)).filter(Boolean)}
}

// 独立查看流程不接收答案、文件、URL 或提交预览编号。确认编号只绑定本次查看及当前会话。
export async function viewWork(s:School,c:Course,a:View) {
  if (s.cache.data.checkpoint) throw new SafeError('上轮查询中断，请先处理学习通验证。')
  if (a.course!==c.name) throw mismatch()
  const rows=await homework(s,c)
  const work=rows[a.index-1]
  if (!work || work.title!==a.title || rows.filter(w=>w.title===a.title).length!==1) throw mismatch()
  if (!/^(未交|未提交|待提交|未完成|未作答|待完成)$/.test(work.status)) throw restricted()
  screen(work.entryInfo??work.title)
  let clear=!!work.untimed
  const id=idOf(new URL(work.link),c)
  const base={course:c.name,teacher:c.teacher,...summary(work)}
  const {risk_ref,...scope}=a
  const challenge=(at:number)=>at+'.'+createHmac('sha256',s.cache.data.binding)
    .update(JSON.stringify([at,courseKey(c),id,work.status,scope])).digest('hex')
  let entered=false
  function guard(url:URL,entering:boolean) {
    if (idOf(url,c)!==id || entered) throw mismatch()
    if (!entering) return
    if (!clear) {
      const at=Number(risk_ref?.split('.')[0])
      if (!risk_ref || at>Date.now() || Date.now()-at>5*minute || risk_ref!==challenge(at))
        throw new UnknownTiming()
    }
    entered=true
  }
  try {
    let html=await s.viewWork(work.link,guard)
    let page=inspect(html,c,id,work.title,entered)
    if (!entered && page.links.length===1 && !page.hasQuestions) {
      const link=new URL(page.links[0].attribs.href,work.link)
      if (link.origin+link.pathname==='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork') {
        clear ||= page.clear
        html=await s.viewWork(link.href,guard)
        page=inspect(html,c,id,work.title,entered)
      }
    }
    const media=new Map<Element,number>()
    const drafts:({number:number}&ReturnType<typeof draft>)[]=[]
    const result=questions(html,a.offset,a.limit,page.info.questions,(block,number,images)=>{
      for (const image of images) {
        if (media.size>=100) break
        media.set(image,number)
      }
      for (const n of elements(block)) {
        if (media.size>=100) break
        if ((n.name==='img' || n.name==='a' || css(n,'attach-iframe')) && questionPart(n) && !insideAnswer(n,block)) media.set(n,number)
      }
      if (a.include_draft) drafts.push({number,...draft(block)})
    })
    const files=await resources(media,a)
    return {...base,entered,needsConfirmation:false,meta:page.info,...result,...files,
      ...(a.include_draft ? {drafts,draftWarning:'仅含本次 HTML 中可识别的草稿，空结果不代表没有历史草稿。'} : {}),
      accessNote:entered ? '已读取作答页，平台可能记录访问。未填写、保存、上传或提交。' :
        '仅取得预览。未点击开始作答，也未执行脚本。',
      mediaTruncated:media.size>=100}
  } catch(e) {
    if (entered) {
      const reason=message(e)+' 已尝试访问作答页，可能留下记录。请核对状态，勿自动重试。'
      throw e instanceof StopScan ? new StopScan(reason) : new SafeError(reason)
    }
    if (!(e instanceof UnknownTiming)) throw e
    return {...base,entered:false,needsConfirmation:true,risk_ref:challenge(Date.now()),
      warning:'尚未进入作答页。无法排除开始计时、记录访问或创建草稿。请先询问本人是否仍要查看，获准后五分钟内原参数加 risk_ref。禁止自动继续。'}
  }
}
