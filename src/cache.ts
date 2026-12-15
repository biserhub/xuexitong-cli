import { open, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { missingSession, readProtected, SafeError, sessionPath, writeProtected } from './security.ts'
import { readRoster, type Roster } from './term.ts'

export const minute=60_000
export const hour=60*minute
export const fresh=(time:number,now:number,ttl:number)=>now>=time && now-time<ttl
export const cachePath=()=>join(dirname(sessionPath()),'homework-v1.dpapi')
export const rosterPath=()=>join(dirname(sessionPath()),'term-v1.dpapi')

const time=z.number().int().nonnegative()
const id=z.string().regex(/^\d+$/)
const hash=z.string().regex(/^[a-f0-9]{64}$/)
const course=z.object({name:z.string(),teacher:z.string(),courseid:id,clazzid:id,cpi:id})
const date=z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/).nullable()
const preview=z.object({at:time,start:date,deadline:date,inferredYear:z.boolean(),
  questions:z.number().nullable(),fullScore:z.number().nullable(),reason:z.string().nullable()})
const item=z.object({key:hash,title:z.string(),status:z.string(),index:z.number().int().positive(),
  preview:preview.optional()})
const group=z.object({at:time,items:z.array(item)})
const term=z.object({at:time,firstDate:z.string().nullable(),schoolYear:z.string(),semester:z.string(),
  names:z.array(z.string()),unverifiedWeeks:z.array(z.number()),maxWeek:z.number()})
const schema=z.object({
  version:z.literal(1),binding:hash,
  catalog:z.object({at:time,rows:z.array(course)}).optional(),
  term:term.optional(),
  groups:z.record(hash,group),
  checkpoint:z.object({at:time,reason:z.string(),scope:hash,done:z.array(hash),partial:hash.optional()}).optional()
})
type Data=z.infer<typeof schema>
export type Term=z.infer<typeof term>
export type SavedItem=z.infer<typeof item>
export type Group=z.infer<typeof group>

// 只存结构化摘要。写入前再次套用 schema，拒绝把页面、题干、链接或 Cookie 带到缓存。
export class StudyCache {
  roster?:Roster
  readonly data:Data
  private readonly path?:string
  private saved=''
  constructor(binding='0'.repeat(64),path?:string) {
    this.path=path
    this.data={version:1,binding,groups:{}}
  }
  static async load(binding:string,path=cachePath()) {
    const cache=new StudyCache(binding,path)
    cache.roster=await readRoster(join(dirname(path),'term-v1.dpapi'))
    try {
      const saved=schema.parse(await readProtected(path))
      if (saved.binding===binding) {
        Object.assign(cache.data,saved)
        cache.saved=JSON.stringify(saved)
      }
    } catch(e) {
      if ((e as NodeJS.ErrnoException).code!=='ENOENT')
        throw new SafeError('加密缓存无法验证，未发起查询。请在本机运行 npm run clear-cache 后重试。')
    }
    return cache
  }
  async save() {
    if (!this.path) return
    const now=Date.now()
    for (const [key,g] of Object.entries(this.data.groups))
      if (now-g.at>7*24*hour) delete this.data.groups[key]
    try {
      const parsed=schema.parse(this.data)
      const serialized=JSON.stringify(parsed)
      if (this.saved===serialized) return
      await writeProtected(this.path,parsed)
      this.saved=serialized
    }
    catch {throw new SafeError('未能安全保存加密缓存。请检查本机磁盘空间和权限。')}
  }
}

// stdio 和命令行可能在不同进程中同时运行。文件锁只保护本地读改写，不写入查询内容。
export async function withLock<T>(run:()=>Promise<T>,path=cachePath()) {
  const lock=path+'.lock'
  const acquire=()=>open(lock,'wx',0o600)
  let handle
  try {handle=await acquire()}
  catch(e) {
    if ((e as NodeJS.ErrnoException).code==='ENOENT') throw missingSession(path)
    if ((e as NodeJS.ErrnoException).code!=='EEXIST' || Date.now()-(await stat(lock)).mtimeMs<10*minute)
      throw new SafeError('本机缓存正被使用或不可写，请稍后重试。')
    await rm(lock)
    handle=await acquire()
  }
  try {return await run()}
  finally {await handle.close();await rm(lock,{force:true})}
}
