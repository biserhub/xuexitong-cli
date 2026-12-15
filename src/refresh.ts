import { StudyCache, withLock } from './cache.ts'
import { School, StopScan } from './http.ts'
import { publishOffline } from './offline.ts'
import { AuthError, isolatedDirectory, message, openSession, sessionPath } from './security.ts'
import { deadlines } from './study.ts'
import { digest, period } from './term.ts'

// 计划任务只输出固定的状态码，不记录个人数据或网页内容。
export const outcomes={
  updated:0, roster:10, paused:11, incomplete:12, session:13, unavailable:14
} as const
type Outcome=keyof typeof outcomes

export async function refreshSnapshot(s:School,now=Date.now(),path?:string):Promise<Outcome> {
  const {roster,data}=s.cache
  if (data.checkpoint) return 'paused'
  if (!roster?.keys.length || roster.period!==period(now)) return 'roster'
  try {
    // 保留常规缓存有效期，避免手工查询和定时触发相邻时重复访问。
    const result=await deadlines(s,'',90,now,{scope:'current',include_deadlines:false})
    await s.cache.save()
    if (result.stopped) return 'paused'
    if (!result.complete || result.total!==roster.keys.length) return 'incomplete'
    return await publishOffline(result,path) ? 'updated' : 'incomplete'
  } catch(e) {
    if (!(e instanceof StopScan || e instanceof AuthError)) throw e
    // 目录查询本身也可能被要求验证，此时还没有进入逐课扫描。
    data.checkpoint={at:now,scope:digest(...[...roster.keys].sort()),done:[],reason:message(e)}
    await s.cache.save()
    return 'paused'
  }
}

export async function refreshOnce():Promise<Outcome> {
  if (isolatedDirectory(sessionPath())) return 'unavailable'
  try {
    return await withLock(async()=>{
      const {jar,binding}=await openSession()
      const cache=await StudyCache.load(binding)
      return refreshSnapshot(new School(jar,undefined,cache))
    })
  } catch(e) {
    return e instanceof AuthError ? 'session' : 'unavailable'
  }
}
