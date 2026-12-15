import { setTimeout as pause } from 'node:timers/promises'
import { fresh, hour, minute, type SavedItem, type Group } from './cache.ts'
import { School, StopScan } from './http.ts'
import { AuthError, SafeError, message } from './security.ts'
import { beijing, detail, pending, signatures, works, type Course, type Work } from './parse.ts'
import { courseKey, digest } from './term.ts'

export function menu(s:School,{courseid,clazzid,cpi}:Course) {
  return s.read('middle',{courseid,clazzid,cpi,ismooc2:'1',v:'2'})
}

export async function homework(s:School, course:Course, page?:string) {
  const {courseid,clazzid,cpi} = course
  const auth=signatures(page ?? await menu(s,course))
  return works(await s.read('homework',{
    courseId:courseid,classId:clazzid,cpi,ut:'s',...auth,t:String(Date.now()),isdisplaytable:'2'
  }))
}

export const summary=({title,index,status}:Pick<Work,'title'|'index'|'status'>)=>({title,index,status})
function identify(item:Work) {
  // 详情链接中的临时签名会变。没有可靠作业 ID 时宁可少复用，也不按列表序号猜测。
  let id:string|null=null
  try {
    const params=new URL(item.link).searchParams
    id=params.get('workId') ?? params.get('workid')
  } catch { /* 链接异常，详情查询仍受 HTTP 白名单约束 */ }
  return id && /^\d+$/.test(id) ? digest(id,item.title) : digest(item.link,item.title)
}

function reusable(row:SavedItem,now:number) {
  const p=row.preview
  return p && fresh(p.at,now,p.deadline ? 6*hour : 15*minute)
}

export function metadata(row:SavedItem,now:number) {
  if (!row.preview) throw new SafeError('尚未读取该作业详情。')
  const {at,...p}=row.preview
  return {...p,previewAsOf:beijing(at),overdue:p.deadline ? beijing(now)>=p.deadline : null}
}

async function fetchPreview(s:School,w:Work,now:number) {
  try {
    const {start,deadline,inferredYear,questions,fullScore}=detail(await s.detail(w.link),now)
    return {at:now,start,deadline,inferredYear,questions,fullScore,reason:deadline ? null : '预览未提供可识别的时间'}
  } catch(e) {
    if (e instanceof AuthError || e instanceof StopScan) throw e
    return {at:now,start:null,deadline:null,inferredYear:false,questions:null,fullScore:null,reason:message(e)}
  }
}

export type ReadPolicy={refresh?:boolean,resume?:boolean,include_deadlines?:boolean}
type Mode='list'|'pending'|number
function wanted(w:SavedItem,mode:Mode) {
  return mode==='pending' ? pending(w.status) : mode===w.index
}

async function readGroup(s:School,c:Course,mode:Mode,now:number,refresh:boolean,keep:boolean) {
  const key=courseKey(c)
  const previous=s.cache.data.groups[key]
  if (previous && !refresh && fresh(previous.at,now,keep ? 24*hour : 15*minute) &&
      previous.items.every(w=>!wanted(w,mode) || reusable(w,now) || (keep && w.preview))) {
    return {group:previous,fromCache:true,added:0,changed:0,requested:0}
  }
  const live=await homework(s,c)
  const old=new Map<string,SavedItem|null>()
  for (const item of previous?.items??[]) old.set(item.key,old.has(item.key)?null:item)
  const keys=live.map(identify)
  const seen=new Set<string>(),duplicates=new Set<string>()
  for (const k of keys) {
    if (seen.has(k)) duplicates.add(k)
    seen.add(k)
  }
  let added=0,changed=0,requested=0
  const items:SavedItem[]=live.map((w,i)=>{
    const k=keys[i]
    const prior=duplicates.has(k) ? undefined : old.get(k)
    const same=prior && prior.status===w.status
    if (!prior) added++
    else if (!same) changed++
    return {...summary(w),key:k,preview:!refresh && same && reusable(prior,now) ? prior.preview : undefined}
  })
  // 先替换整个列表，移除旧条目；中途遇到验证时也保留已读到的部分。
  const group={at:now,items}
  s.cache.data.groups[key]=group
  for (const w of items) {
    if (!wanted(w,mode) || w.preview) continue
    w.preview=await fetchPreview(s,live[w.index-1],now)
    requested++
  }
  return {group,fromCache:false,added,changed,requested}
}

export async function singleHomework(s:School,c:Course,mode:number|'list',refresh:boolean) {
  if (s.cache.data.checkpoint) throw new SafeError('上轮查询中断。请先完成验证，再用 get_homework_deadlines 续查。')
  const now=Date.now()
  const {group,fromCache}=await readGroup(s,c,mode,now,refresh,false)
  const base={course:c.name,asOf:beijing(group.at),fromCache}
  if (mode==='list') return {...base,assignments:group.items.map(summary)}
  const w=group.items[mode-1]
  if (!w) throw new SafeError('请核对列表中的作业序号。')
  return {...base,...summary(w),...metadata(w,now)}
}

export async function scan(s:School,scope:Course[],horizon:number,now:number,options:ReadPolicy) {
  const data=s.cache.data
  const checkpoint=data.checkpoint
  const blocked=checkpoint && !options.resume
  const withDates=options.include_deadlines!==false
  const scopeId=digest(...scope.map(courseKey).sort())
  const done=new Set<string>()
  const failed:{course:string,reason:string}[]=[]
  const rows:(ReturnType<typeof summary> & {course:string,listAsOf:string,deadline:string|null,
    overdue:boolean|null,inferredYear:boolean,previewAsOf:string|null,reason:string|null})[]=[]
  const unchecked:string[]=[]
  const stats={listsRead:0,listsReused:0,previewsRead:0,previewsReused:0,added:0,changed:0}
  const last=withDates ? beijing(now+horizon*24*hour).slice(0,10) : null
  let stopped=blocked ? checkpoint.reason : null
  let oldest=now
  function collect(c:Course,group:Group) {
    oldest=Math.min(oldest,group.at)
    for (const w of group.items) {
      if (!pending(w.status)) continue
      const info=withDates && w.preview ? metadata(w,now) : null
      if (last && info?.deadline && info.deadline.slice(0,10)>last) continue
      rows.push({course:c.name,...summary(w),listAsOf:beijing(group.at),
        deadline:info?.deadline??null,overdue:info?.overdue??null,inferredYear:info?.inferredYear??false,
        previewAsOf:info?.previewAsOf??null,reason:info?.reason??null})
    }
  }
  const matching=checkpoint?.scope===scopeId && fresh(checkpoint.at,now,24*hour)
  for (const c of scope) {
    const key=courseKey(c)
    const prior=data.groups[key]
    const completed=matching && checkpoint.done.includes(key)
    if (stopped) {
      if (completed && prior) {
        done.add(key)
        stats.listsReused++
        collect(c,prior)
      } else {
        unchecked.push(c.name)
        if (matching && checkpoint.partial===key && prior) collect(c,prior)
      }
      continue
    }
    try {
      if (stats.listsRead && (!prior || options.refresh || !fresh(prior.at,now,15*minute))) await pause(1000)
      const result=await readGroup(s,c,withDates?'pending':'list',now,!!options.refresh,!!completed)
      if (result.fromCache) stats.listsReused++
      else stats.listsRead++
      stats.added+=result.added
      stats.changed+=result.changed
      stats.previewsRead+=result.requested
      if (withDates) stats.previewsReused+=result.group.items.filter(w=>pending(w.status)&&w.preview).length-result.requested
      done.add(key)
      collect(c,result.group)
    } catch(e) {
      if (e instanceof AuthError || e instanceof StopScan) {
        stopped=message(e)
        unchecked.push(c.name)
        const partial=data.groups[key]
        data.checkpoint={at:now,reason:stopped,scope:scopeId,done:[...done],
          partial:partial && partial!==prior ? key : undefined}
        if (partial && partial!==prior) collect(c,partial)
      } else failed.push({course:c.name,reason:message(e)})
    }
    if (data.groups[key]!==prior || stopped) await s.cache.save()
  }
  if (!stopped && scope.length) delete data.checkpoint
  const rank=(v:boolean|null)=>v===null ? 2 : v ? 1 : 0
  rows.sort((a,b)=>rank(a.overdue)-rank(b.overdue) || (a.deadline??'').localeCompare(b.deadline??''))
  const unknown=withDates ? rows.filter(r=>!r.deadline).length : 0
  const listsComplete=!!scope.length && !stopped && !failed.length
  return {asOf:beijing(now),oldestListAsOf:rows.length||done.size ? beijing(oldest):null,through:last,
    checked:done.size,total:scope.length,listsComplete,includeDeadlines:withDates,
    complete:listsComplete && !unknown,stopped,unchecked,failed,unknown,stats,
    resumed:!!(options.resume && matching),resumeRequired:!!stopped,
    warning:!listsComplete?'课程未全部核实，不能判断全部已交':unknown?'部分截止时间未知':null,
    assignments:rows}
}
