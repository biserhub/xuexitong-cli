import { homedir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { hour, minute } from './cache.ts'
import { period } from './term.ts'
import { readProtected, SafeError, writeProtected } from './security.ts'

// 独立的只读结果。隔离任务不查找主机登录文件，也不需要恢复 Cookie。
export function offlinePath() {
  return join(homedir(),'.xuexitong-readonly','dot-homework-v1.dpapi')
}
export async function clearOffline(path=offlinePath()) {
  await rm(path,{force:true})
}

const timestamp=z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
const result=z.object({
  scope:z.literal('current'),complete:z.literal(true),includeDeadlines:z.literal(false),
  listsComplete:z.literal(true),stopped:z.null(),checked:z.number().int().positive(),
  total:z.number().int().positive(),oldestListAsOf:timestamp,asOf:timestamp,
  term:z.object({matchedBy:z.literal('本机确认名单'),period:z.string(),missingCount:z.literal(0)}),
  assignments:z.array(z.object({
    course:z.string().max(200),title:z.string().max(200),status:z.string().max(30),listAsOf:timestamp
  }))
}).refine(r=>r.checked===r.total)

export function allowOffline(name:string,args:unknown) {
  return name==='get_homework_deadlines' && z.strictObject({
    scope:z.literal('current').optional(),include_deadlines:z.literal(false).optional(),
    refresh:z.literal(false).optional(),resume:z.literal(false).optional()
  }).safeParse(args).success
}

// 先读完整清单，再由 Agent 根据请求决定是否联网。只适用于本学期未交摘要。
export function snapshotOnly(name:string,args:unknown) {
  return name==='get_homework_deadlines' && z.strictObject({
    scope:z.literal('current').optional(),include_deadlines:z.literal(false),
    refresh:z.literal(false).optional(),resume:z.literal(false).optional(),
    horizon_days:z.number().int().min(1).max(365).optional()
  }).safeParse(args).success
}

export async function publishOffline(value:unknown,path=offlinePath()) {
  const parsed=result.safeParse(value)
  if (!parsed.success) return false
  // 仅保存白名单字段，绝不持久化完整 MCP 返回或内部缓存。
  await writeProtected(path,parsed.data)
  return true
}

export async function offlineResult(path=offlinePath(),now=Date.now()) {
  const v=await readProtected(path).then(raw=>result.parse(raw)).catch(()=>{
    throw new SafeError('隔离任务没有可读的加密作业清单。需要获准的本机查询，不能据此判断是否登录。')
  })
  const age=now-Date.parse(v.oldestListAsOf.replace(' ','T')+':00+08:00')
  if (!Number.isFinite(age) || age<0 || age>=24*hour || v.term.period!==period(now))
    throw new SafeError('离线清单已过期或已跨学期，需要通过本机查询更新。')
  return {...v,offline:true,complete:false,source:'offline_snapshot',liveVerified:false,
    ageMinutes:Math.floor(age/minute),
    warning:'离线快照，仅反映清单所示时间的未交状态。请标明数据时间，不能据此确认当前状态或截止时间。'}
}

export async function readSummary(state:'host'|'isolated',stopped?:string,path=offlinePath(),now=Date.now()) {
  const refreshState=stopped?'paused':state==='isolated'?'requires_host':'on_demand'
  const flags={refreshState,stopped:stopped??null,resumeRequired:!!stopped}
  try {
    return {...await offlineResult(path,now),...flags}
  } catch (e) {
    if (!(e instanceof SafeError)) throw e
    return {...flags,offline:true,liveVerified:false,complete:false,listsComplete:false,
      source:'no_snapshot',oldestListAsOf:null,ageMinutes:null,
      warning:stopped || (state==='isolated'?'无有效清单，需要获准的本机查询。':
        '无有效清单。如需当前状态可传 refresh=true。无法判断是否已交。')}
  }
}
