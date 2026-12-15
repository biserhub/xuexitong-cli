import { parseDocument } from 'htmlparser2'
import { hasChildren, isTag, isText, type AnyNode, type Element } from 'domhandler'
import { clean, css, elements, fields, score, text, type Course } from './parse.ts'
import { SafeError } from './security.ts'
import type { School } from './http.ts'

const byClass = (ns:Element[], name:string) => ns.find(n=>css(n,name))

export function workScore(html:string) {
  const head=byClass(elements(parseDocument(html)),'detailsHead')
  if (!head) return null
  const result=byClass(elements(head),'resultNum')
  return result ? score(text(result)) : null
}

export function courseScore(html:string) {
  const ns=elements(parseDocument(html))
  const label=ns.find(n=>['span','th','dt','label','div'].includes(n.name) &&
    /^(我的总评成绩|课程总成绩|综合成绩|课程总评|我的总成绩)\s*[:：]?$/.test(text(n)))
  let next=label?.next
  while (next && isText(next) && !next.data.trim()) next=next.next
  return next && isTag(next) ? score(text(next)) : null
}

// 只遍历题干/选项区域。图片不跟随地址，避免请求带签名的资源或触发学习记录。
function questionText(root:Element) {
  const stack:AnyNode[]=[root]
  const out:string[]=[]
  let media=0
  while (stack.length) {
    const n=stack.pop()!
    if (isText(n)) out.push(n.data)
    if (isTag(n)) {
      if (['input','button','textarea','script','style','noscript','template'].includes(n.name) ||
          n.attribs.hidden!==undefined || /display\s*:\s*none/i.test(n.attribs.style||'') ||
          /answer|analysis|score|feedback|aiArea|explain/i.test(n.attribs.class||'')) continue
      if (['video','audio','img','iframe','object','svg','embed'].includes(n.name)) {
        media++
        out.push(' [图片或附件] ')
        continue
      }
      if (['br','p','div','li','td'].includes(n.name)) out.push(' ')
      if (n.name==='sup') out.push('^')
      if (n.name==='sub') out.push('_')
    }
    if (hasChildren(n)) for (let i=n.children.length-1;i>=0;i--) stack.push(n.children[i])
  }
  return {value:clean(out.join(''),4001),media}
}

export function questions(html:string, offset:number, limit:number, expected:number|null) {
  const ns=elements(parseDocument(html))
  let blocks=ns.filter(n=>css(n,'questionLi') || css(n,'question-item'))
  if (!blocks.length) blocks=ns.filter(n=>css(n,'mark_name') || css(n,'question-title'))
  const items=blocks.slice(offset,offset+limit).map((block,i)=>{
    const parts=elements(block)
    const stem=byClass(parts,'qtContent') ?? byClass(parts,'mark_name') ?? byClass(parts,'question-title')
    const body=stem ? questionText(stem) : {value:'',media:0}
    const choices=parts.filter(n=>css(n,'num_option')||css(n,'option-content')||css(n,'optionContent'))
    const options=choices.slice(0,20).map(questionText)
    const points=byClass(parts,'totalScore')
    return {number:offset+i+1,stem:body.value.slice(0,4000) || null,
      options:options.map(o=>o.value.slice(0,500)), media:body.media+options.reduce((n,v)=>n+v.media,0),
      truncated:body.value.length>4000 || options.some(o=>o.value.length>500) || choices.length>20,
      score:points ? score(text(points)) : null}
  })
  const visible=blocks.length
  return {expected,visible,items,nextOffset:offset+limit<visible ? offset+limit : null,
    warning:!visible ? '只读页面未提供可识别的题干。' :
      (expected!==null && expected!==visible) || items.some(q=>!q.stem || q.media || q.truncated)
        ? '题目可能不完整，图片、附件或截断内容请在学习通核对。' : null}
}

export async function mistakeList(s:School,c:Course,menu:string,keyword:string) {
  const field=fields(menu)
  const {courseid,clazzid,cpi}=c
  const page=await s.read('mistakes',{courseid,clazzid,cpi,ut:'s',t:String(Date.now()),
    enc:field('enc'),stuenc:field('enc'),userId:field('userId'),enc2:field('enc2')})
  const input=fields(page)
  const stuId=input('stuId')
  if (!/^\d+$/.test(stuId)) throw new SafeError('未获得本人的错题集入口。')
  const html=await s.read('wrongList',{courseid,clazzid,cpi,stuId,type:input('queType'),
    topicArr:input('topicArr'),pageNum:'1',index:'0',keyWord:keyword})
  const result=questions(html,0,10,null)
  if (!result.visible && !byClass(elements(parseDocument(html)),'empty-date'))
    throw new SafeError('无法识别错题列表，不能判断是否为空。')
  return {course:c.name,scope:'错题搜索首页，最多十题',items:result.items,
    warning:result.visible ? result.warning : null}
}

export function chapters(html:string) {
  const doc=parseDocument(html)
  const ns=elements(doc)
  const m=text(doc).match(/已完成任务点\s*[:：]\s*(\d+)\s*\/\s*(\d+)/)
  const progress=m && +m[1]<=+m[2] ? {done:+m[1],total:+m[2],remaining:+m[2]-Number(m[1])} : null
  const rows=[]
  for (const row of ns.filter(n=>css(n,'chapter_item'))) {
    const parts=elements(row)
    const section=byClass(parts,'catalog_sbar')
    const number=section ?? byClass(parts,'catalog_num')
    const name=byClass(parts,'clicktitle')
    if (!number || !name) continue
    const title=row.attribs.title || elements(name).find(n=>n.attribs.title)?.attribs.title || text(name)
    const count=byClass(parts,'catalog_points_yi')
    const pending=count && /^\d+$/.test(text(count)) ? Number(text(count)) : null
    const status=byClass(parts,'icon_yiwanc') ? '已完成' :
      /暂未开放/.test(text(row)) || parts.some(n=>n.attribs.title?.includes('暂未开放')) ? '未开放' :
      pending!==null && pending>0 ? '待完成' : '未知'
    rows.push({number:clean(text(number),32),title:clean(title,240),
      ...(section ? {level:1,status,pending:status==='待完成'?pending:null} : {level:0})})
  }
  if (!progress && !rows.length && !/暂无章节/.test(text(doc)))
    throw new SafeError('章节或任务点无法核实，请检查课程权限。')
  return {progress,rows}
}

export async function getChapters(s:School,c:Course,page:string) {
  const {courseid,clazzid,cpi}=c
  const field=fields(page)
  if (!field('enc')) throw new SafeError('未获得章节入口。')
  return chapters(await s.read('chapters',{courseid,clazzid,cpi,enc:field('enc'),openc:field('openc'),
    ut:'s',fromMiddle:'1',t:String(Date.now())}))
}
