import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Term } from './cache.ts'
import { beijing, type Course } from './parse.ts'
import { readProtected, writeProtected, SafeError } from './security.ts'

export type ScopeOptions={
  scope?:'all'|'current'|'timetable'
  course_names?:string[]
  refresh?:boolean
}

export const digest=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const courseKey=(c:Course)=>digest(c.courseid,c.clazzid,c.cpi)
export function period(now:number) {
  const [year,month]=beijing(now).split('-').map(Number)
  return month>=8 ? year+'-1' : month===1 ? (year-1)+'-1' : (year-1)+'-2'
}

const rosterSchema=z.object({period:z.string(),keys:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(60)})
export type Roster=z.infer<typeof rosterSchema>
export async function saveRoster(path:string,rows:Course[],now:number) {
  const data=rosterSchema.parse({period:period(now),keys:rows.map(courseKey)})
  await writeProtected(path,data)
  return data
}
export async function readRoster(path:string) {
  try {return rosterSchema.parse(await readProtected(path))}
  catch(e) {
    if ((e as NodeJS.ErrnoException).code==='ENOENT') return undefined
    throw new SafeError('本机学期名单损坏，请重新设置。')
  }
}
export function fromRoster(rows:Course[],roster:Roster,now:number) {
  const expired=roster.period!==period(now)
  const selected=expired ? [] : rows.filter(c=>roster.keys.includes(courseKey(c)))
  const missingCount=roster.keys.length-selected.length
  return {selected,matchedBy:'本机确认名单',period:roster.period,missingCount,
    warning:expired ? '已跨学期，请重新确认本机课程名单。' :
      missingCount ? '部分已选课程无法匹配，请核对本机课程名单。' : null}
}

const normalize=(s:string)=>s.normalize('NFKC').replace(/〔\d+〕$/,'').replace(/\s+/g,'').toLowerCase()
function label(name:string) {
  const m=normalize(name).match(/(20\d\d)[-–—/](20\d\d)(?:学年)?[-–—/第]?([12一二])(?:学期)?(?!\d)/)
  if (!m || Number(m[1])+1!==Number(m[2])) return null
  return m[1]+'-'+(/[1一]/.test(m[3])?'1':'2')
}
export function matchTerm(rows:Course[],term:Term) {
  const year=term.schoolYear.match(/^20\d\d/)?.[0]
  const sem=term.semester.match(/^(?:第)?([12一二])(?:学期)?$/)?.[1]
  const key=year && sem ? year+'-'+(/[1一]/.test(sem)?'1':'2') : null
  const names=new Set(term.names.map(normalize))
  const selected:Course[]=[],unmatched:string[]=[],otherTerms:string[]=[]
  for (const c of rows) {
    const marker=label(c.name)
    if (marker && key && marker!==key) otherTerms.push(c.name)
    else if ((marker && marker===key) || names.has(normalize(c.name))) selected.push(c)
    else unmatched.push(c.name)
  }
  const missing=term.names.filter(n=>!selected.some(c=>normalize(c.name)===normalize(n)))
  return {selected,matchedBy:term.maxWeek?'课表或明确的学期标签':'课程名中的学期标签',unmatched,otherTerms,missing,
    semester:term.semester,schoolYear:term.schoolYear,firstDate:term.firstDate,
    unverifiedWeeks:term.unverifiedWeeks,hasSchedule:term.names.length>0,
    warning:!selected.length ? '无法匹配本学期课程，未自动扫描全部。请传 course_names 指定课程。' :
      !term.maxWeek && unmatched.length ? '未设置本机名单，只覆盖明确标注学期的课程。' :
      (term.maxWeek && !term.names.length) || missing.length || term.unverifiedWeeks.length ?
      '课表为空或部分未匹配，结果只覆盖已识别课程。' : null}
}

export function explicit(rows:Course[],query:string,names?:string[]) {
  if (query && names) throw new SafeError('course 和 course_names 只能选一个。')
  if (names) {
    const wanted=new Set(names)
    const selected=rows.filter(c=>wanted.has(c.name))
    if (selected.length!==wanted.size) throw new SafeError('请使用 list_courses 中的完整课程显示名。')
    return selected
  }
  const exact=rows.filter(c=>c.name===query)
  const matches=exact.length ? exact : rows.filter(c=>c.name.includes(query))
  if (!matches.length) throw new SafeError('未找到相应课程，请先查询 list_courses。')
  return matches
}
