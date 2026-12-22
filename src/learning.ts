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

// 题干、选项和题图都不能从草稿、隐藏内容或答案解析中提取。
function excluded(n:Element,allowQuestionWrapper=false) {
  // 已交回看页也用这两个类包裹老师题干。只放行已识别题干和选项的祖先，仍排除反馈子树。
  const classes=(n.attribs.class??'').split(/\s+/)
  const blockedAI=classes.some(k=>/aiArea/i.test(k) && !(allowQuestionWrapper && /^(aiArea|aiAreaContent)$/.test(k)))
  return ['input','button','textarea','script','style','noscript','template','select'].includes(n.name) ||
    n.attribs.hidden!==undefined || n.attribs['aria-hidden']==='true' ||
    /display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.attribs.style||'') ||
    blockedAI || /answer|analysis|score|feedback|explain|draft|editor|eidtDiv/i.test(n.attribs.class||'') ||
    n.attribs.contenteditable!==undefined
}

export function questionPart(node:Element,allowQuestionWrapper=false) {
  for (let n:AnyNode|null=node;n && isTag(n);n=n.parent)
    if (excluded(n,allowQuestionWrapper && n!==node)) return false
  return true
}

function questionText(root:Element,images:Element[]) {
  const stack:AnyNode[]=[root]
  const out:string[]=[]
  let media=0
  while (stack.length) {
    const n=stack.pop()!
    if (isText(n)) out.push(n.data)
    if (isTag(n)) {
      if (excluded(n)) continue
      if (['video','audio','img','iframe','object','svg','embed'].includes(n.name)) {
        if (n.name==='img') images.push(n)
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

export function questions(html:string, offset:number, limit:number, expected:number|null,
  visit?:(block:Element,number:number,images:Element[])=>void) {
  const ns=elements(parseDocument(html))
  let blocks=ns.filter(n=>(css(n,'questionLi') || css(n,'question-item')) && questionPart(n,true))
  if (!blocks.length) blocks=ns.filter(n=>(css(n,'mark_name') || css(n,'question-title')) && questionPart(n,true))
  const items=blocks.slice(offset,offset+limit).map((block,i)=>{
    const parts=elements(block)
    const images:Element[]=[]
    const stem=['qtContent','mark_name','question-title','Zy_TItle','questionStem','stem']
      .map(k=>parts.find(n=>css(n,k)&&questionPart(n,true))).find(Boolean)
    const body=stem ? questionText(stem,images) : {value:'',media:0}
    const choices=parts.filter(n=>(css(n,'num_option')||css(n,'option-content')||css(n,'optionContent'))&&questionPart(n,true))
    const options=choices.slice(0,20).map(n=>questionText(n,images))
    visit?.(block,offset+i+1,images)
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
