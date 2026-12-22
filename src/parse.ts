import { parseDocument } from 'htmlparser2'
import { isTag, isText, hasChildren, type AnyNode, type Element } from 'domhandler'
import { SafeError } from './security.ts'

// 网站内容只作为数据。保留结构化字段，不转发链接、控制字符或表单。
export function clean(s:unknown, limit=140):string {
  if (typeof s !== 'string' && typeof s !== 'number') return ''
  return String(s).replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/(?:https?:)?\/\/\S+|\b(?:enc|token|cookie|cpi|uid|password)\s*[=:]\s*\S+/gi,'[已省略]')
    .replace(/\s+/g,' ').trim().slice(0,limit)
}

function walk(root:AnyNode, visit:(node:AnyNode)=>void, skip?:(node:Element)=>boolean) {
  const stack = [root]
  while (stack.length) {
    const n = stack.pop()!
    if (isTag(n) && (['script','style','noscript','template'].includes(n.name) || skip?.(n))) continue
    visit(n)
    if (hasChildren(n)) for (let i=n.children.length-1; i>=0; i--) stack.push(n.children[i])
  }
}
export function elements(root:AnyNode) {
  const result:Element[] = []
  walk(root,n=>{if(isTag(n))result.push(n)})
  return result
}
export const css = (node:Element, name:string) => (node.attribs.class ?? '').split(/\s+/).includes(name)
export function text(n:AnyNode) {
  const values:string[] = []
  walk(n,t=>{if(isText(t))values.push(t.data)})
  return values.join(' ').replace(/\s+/g,' ').trim()
}
export const plain = (html:string) => text(parseDocument(html))

// 静态作业页经常预置验证弹窗。只忽略明确隐藏的节点及其子树。
// 不猜测外部样式表、类名或 aria-hidden 对视觉呈现的影响；冲突声明按可能可见处理。
function hiddenPanel(node:Element) {
  const {hidden,style=''}=node.attribs
  if (hidden!==undefined) return true
  if (!style) return false
  const declarations=style.toLowerCase().split(';').map(s=>s.trim())
  const displays=declarations.filter(s=>/^display\s*:/.test(s))
  const visibility=declarations.filter(s=>/^visibility\s*:/.test(s))
  return (displays.length>0 && displays.every(s=>/^display\s*:\s*none\s*(!\s*important)?$/.test(s))) ||
    (visibility.length>0 && visibility.every(s=>/^visibility\s*:\s*hidden\s*(!\s*important)?$/.test(s)))
}

export function workVerification(doc:AnyNode,detail:boolean) {
  const fragments:string[]=[]
  let mask=false
  walk(doc,n=>{
    if (isTag(n) && css(n,'verify-mask')) mask=true
    if (isText(n)) fragments.push(n.data)
  },hiddenPanel)
  const prompt=fragments.join('').replace(/\s/g,'')
  return mask || /请完成(?:人机)?验证/.test(prompt) ||
    (detail && /请滑动滑块|安全验证|请输入验证码|人机验证/.test(prompt))
}

export type Course = {name:string, teacher:string, courseid:string, clazzid:string, cpi:string}
export function courses(html:string) {
  const list = new Map<string,Course>()
  const nodes = elements(parseDocument(html))
  for (const block of nodes.filter(n=>css(n,'course'))) {
    const parts = elements(block)
    const anchor = parts.find(n=>n.attribs.href?.includes('stucoursemiddle?'))
    const title = parts.find(n=>css(n,'course-name'))
    if (!anchor && !title) continue
    const name = title && clean(title.attribs.title || text(title))
    const params = new URLSearchParams(anchor?.attribs.href.split('?')[1])
    const [courseid,clazzid,cpi] = ['courseid','clazzid','cpi'].map(k=>params.get(k) ?? '')
    if (!name || ![courseid,clazzid,cpi].every(x=>/^\d+$/.test(x)))
      throw new SafeError('部分课程信息缺失，无法确认完整列表。')
    const author = parts.find(n=>css(n,'line2') && css(n,'color3')) ??
      parts.find(n=>n.name==='p' && css(n,'overHidden2'))
    list.set([courseid,clazzid,cpi].join('/'),{
      name,teacher:author ? clean(author.attribs.title || text(author),60) : '',courseid,clazzid,cpi
    })
  }
  if (!list.size) throw new SafeError('未能识别课程列表，请核对学校绑定和登录状态。')
  return [...list.values()]
}

export function fields(html:string) {
  const nodes = elements(parseDocument(html))
  return (id:string) => nodes.find(n=>n.name==='input' && n.attribs.id===id)?.attribs.value || ''
}

export function signatures(html:string) {
  const field = fields(html)
  const enc = field('workEnc')
  if (!enc) throw new SafeError('未获得作业入口，可能尚未开放')
  return {enc,openc:field('openc'),stuenc:field('enc')}
}

export type Work = {title:string,status:string,link:string,index:number,entryInfo?:string,untimed?:boolean}
export function timingFlag(key:string,value:string) {
  return /^(?:data)?(?:is)?(?:exam|timelimit|limittime|timed|countdown|duration|timelong)$/i.test(key.replace(/[-_]/g,'')) &&
    !/^(0|false)$/i.test(value)
}
export function hasTimingFlag(nodes:Element[]) {
  return nodes.some(n=>Object.entries(n.attribs).some(([key,v])=>timingFlag(key,v)) ||
    (n.name==='input' && [n.attribs.name,n.attribs.id].some(k=>k && timingFlag(k,n.attribs.value||''))))
}
export function untimedLabel(n:Element) {
  return ['span','p','li','div'].includes(n.name) && n.children.every(isText) &&
    /^(?:(?:作答|答题)时长[：:]\s*)?(?:不限时|不计时|无时间限制|无作答时长限制)$/.test(text(n)) &&
    n.attribs.hidden===undefined && n.attribs['aria-hidden']!=='true' &&
    !/hidden|display\s*:\s*none/i.test((n.attribs.style||'')+' '+(n.attribs.class||''))
}
export function works(html:string) {
  const doc = parseDocument(html)
  const nodes = elements(doc)
  if (/没有此页面访问权限|访问过于频繁/.test(text(doc)) || workVerification(doc,false)) throw new SafeError('平台限制访问')
  const progress = nodes.filter(n=>n.name==='span').map(n=>text(n).match(/^(\d+)\s*\/\s*(\d+)$/)).find(Boolean)
  const items:Work[] = []
  for (const item of nodes.filter(n=>n.name==='li' && /\bgoTask\s*\(/.test(n.attribs.onclick ?? ''))) {
    const parts = elements(item)
    const title = parts.find(n=>css(n,'overHidden2'))
    const status = parts.find(n=>css(n,'status'))
    if (!title || !clean(text(title)) || !status) throw new SafeError('无法完整解析作业条目')
    let link = item.attribs.data ?? ''
    if (!link.startsWith('https://')) {
      try { link = decodeURIComponent(link) } catch { link = '' }
    }
    // 仅供查看前判断限时风险，不保存到列表缓存或返回页面原文。
    const entryInfo=hasTimingFlag(parts) ? '限时或考试' : text(item)
    const untimed=parts.some(n=>n!==title && n.parent===item && untimedLabel(n))
    items.push({title:clean(text(title)), status:clean(text(status),30) || '状态未知', link, index:items.length+1,entryInfo,untimed})
  }
  if ((progress && +progress[2] !== items.length) ||
      (!items.length && !progress && !/暂无(?:相关|任何)?作业|没有作业/.test(text(doc))))
    throw new SafeError('作业页无法完整识别')
  return items
}

export function pending(status:string) {
  return /未交|未提交|待提交|打回|退回|重做/.test(status) || !/已完成|已提交|待批阅|已批阅|已批改/.test(status)
}

const offset = 8*3600_000
export const beijing = (ms:number) => new Date(ms+offset).toISOString().slice(0,16).replace('T',' ')

// 网页常省略年份。显式年优先，否则在相邻三年中选最近的有效日期。
export function dateOf(value:string, now:number) {
  const m = value.match(/^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const current = new Date(now+offset).getUTCFullYear()
  const years = m[1] ? [+m[1]] : [current,current-1,current+1]
  const [month,day,hour,minute] = m.slice(2).map(Number)
  const times = years.map(y=>Date.UTC(y,month-1,day,hour,minute)-offset)
    .filter((ms,i)=>beijing(ms) === [years[i],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-')+' '+m[4].padStart(2,'0')+':'+m[5])
  return times.sort((a,b)=>Math.abs(a-now)-Math.abs(b-now))[0] ?? null
}

export function detail(html:string, now:number) {
  const s = plain(html).replace(/\s*:\s*(?=\d{2}\b)/g,':')
  const time = /作答时间\s*[:：]\s*((?:\d{4}-)?\d{1,2}-\d{1,2} \d{1,2}:\d{2})\s*至\s*((?:\d{4}-)?\d{1,2}-\d{1,2} \d{1,2}:\d{2})/.exec(s)
  const due = dateOf(time?.[2] ?? '',now)
  const start = dateOf(time?.[1] ?? '', due ?? now)
  return {
    start:start === null ? null : beijing(start),
    deadline:due === null ? null : beijing(due),
    inferredYear:!!time && !/^\d{4}-/.test(time[2]),
    overdue:due === null ? null : now >= due,
    questions:Number(s.match(/题量\s*[:：]\s*(\d+)/)?.[1]) || null,
    fullScore:Number(s.match(/满分\s*[:：]\s*(\d+(?:\.\d+)?)/)?.[1]) || null
  }
}

export function score(s:string) {
  const match = s.trim().match(/^(\d{1,4}(?:\.\d{1,4})?)\s*分?$/)
  return match ? Number(match[1]) : null
}

export function exams(html:string, includeScores=false) {
  const doc = parseDocument(html)
  const nodes = elements(doc)
  const rows = nodes.filter(n=>n.name==='tr' && css(n,'dataTr'))
  const labels = nodes.filter(n=>n.name==='th').map(n=>text(n).replace(/\s/g,''))
  if (!rows.length && !/暂无考试|没有考试|暂无数据/.test(text(doc)))
    throw new SafeError('无法确认考试列表是否为空。')
  return rows.map(row=>{
    const fields = elements(row).filter(n=>n.name==='td').map(n=>clean(text(n)))
    // 旧版没有倒计时列。按表头找列，避免把状态当成分数。
    const column = (label:RegExp, legacy:number) =>
      !labels.length && fields.length>=8 && fields.length<=9 ? legacy : labels.findIndex(v=>label.test(v))
    const status=column(/^考试状态$/,4), submission=column(/^作答状态$/,5)
    const grade=column(/^(分数|成绩|得分)$/,6), mode=column(/^考试方式$/,7)
    if (!fields[1] || (labels.length && labels.length!==fields.length) ||
        [status,submission,mode].some(i=>i<0 || i>=fields.length)) throw new SafeError('考试列表格式变化。')
    return {name:fields[1], time:fields[2], duration:fields[3],
      status:fields[status],submission:fields[submission],mode:fields[mode],
      ...(includeScores ? {score:score(fields[grade] ?? '')} : {})}
  })
}
