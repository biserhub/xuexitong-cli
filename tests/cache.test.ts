import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CookieJar } from 'tough-cookie'
import { StudyCache, hour, minute, withLock } from '../src/cache.ts'
import { School, endpoints, type Transport } from '../src/http.ts'
import { courseKey, fromRoster, matchTerm, period, saveRoster } from '../src/term.ts'
import { deadlines, tools } from '../src/study.ts'
import { readProtected } from '../src/security.ts'
import { refreshSnapshot } from '../src/refresh.ts'
import { offlineResult } from '../src/offline.ts'

const now=Date.parse('2026-12-15T20:00+08:00')
const courses=['课程甲','课程乙','课程丙'].map((name,i)=>({name,courseid:String(i+1),clazzid:'8',cpi:'100',teacher:''}))
const catalog=courses.map(c=>'<div class="course"><a href="/stucoursemiddle?courseid='+c.courseid+
  '&clazzid=8&cpi=100"></a><span class="course-name">'+c.name+'</span></div>').join('')
const row=(id:number,status='未交',signature='secret')=>'<li onclick="goTask(this)" data="https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId='+
  id+'&enc='+signature+'"><p class="overHidden2">作业'+id+'</p><span class="status">'+status+'</span></li>'
const ok=(body:string)=>({status:200,body})
const limit={status:302,location:'https://mooc1.chaoxing.com/antispiderShowVerify.ac',body:''}
const preview=ok('满分：10 作答时间: 2026-12-01 08:00 至 2026-12-15 20:05')
function school(extra:Transport,cache=new StudyCache()) {
  const seen:string[]=[]
  const s=new School(new CookieJar(),async(u,h,b)=>{
    const k=u.origin+u.pathname
    seen.push(k)
    if (k===endpoints.base) return ok('')
    if (k===endpoints.courses) return ok(catalog)
    if (k===endpoints.middle) return ok('<input id="workEnc" value="secret">')
    return extra(u,h,b)
  },cache)
  return {s,seen}
}
const config={scope:'current' as const,include_deadlines:false}
test('定时刷新未设置名单、过期名单或中断未解除时零请求',async()=>{
  const {s,seen}=school(async()=>ok('暂无作业'))
  assert.equal(await refreshSnapshot(s,now),'roster')
  s.cache.roster={period:'2024-1',keys:[courseKey(courses[1])]}
  assert.equal(await refreshSnapshot(s,now),'roster')
  s.cache.roster.period=period(now)
  s.cache.data.checkpoint={at:now,reason:'需要验证',scope:'a'.repeat(64),done:[]}
  assert.equal(await refreshSnapshot(s,now),'paused')
  assert.deepEqual(seen,[])
})
test('课程目录先触发人工验证时也会暂停，后续调度不继续发请求',async()=>{
  let count=0
  const s=new School(new CookieJar(),async()=>{count++;return limit})
  s.cache.roster={period:period(now),keys:[courseKey(courses[0])]}
  assert.equal(await refreshSnapshot(s,now),'paused')
  assert.equal(await refreshSnapshot(s,now+hour),'paused')
  assert.equal(count,1)
})
test('定时刷新只查询指定课程列表，遇到异常保留上份完整快照',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dot-refresh-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'snapshot.dpapi')
  const ids:string[]=[]
  let response=ok(row(1))
  const {s,seen}=school(async u=>{
    ids.push(u.searchParams.get('courseId')!)
    return response
  })
  s.cache.roster={period:period(now),keys:[courseKey(courses[1])]}
  assert.equal(await refreshSnapshot(s,now,file),'updated')
  const first=await offlineResult(file,now)
  assert.equal(first.assignments.length,1)
  assert.equal(first.assignments[0].course,'课程乙')
  assert.equal(await refreshSnapshot(s,now+minute,file),'updated')
  assert.deepEqual(ids,['2'])
  assert.equal((await offlineResult(file,now+minute)).oldestListAsOf,first.oldestListAsOf)
  response=ok('暂无作业')
  assert.equal(await refreshSnapshot(s,now+hour,file),'updated')
  assert.equal((await offlineResult(file,now+hour)).assignments.length,0)
  const saved=await readFile(file)
  response=ok('无法解析')
  assert.equal(await refreshSnapshot(s,now+2*hour,file),'incomplete')
  response=limit
  assert.equal(await refreshSnapshot(s,now+3*hour,file),'paused')
  const count=seen.length
  assert.equal(await refreshSnapshot(s,now+4*hour,file),'paused')
  assert.equal(seen.length,count)
  assert.deepEqual(ids,['2','2','2','2'])
  assert.deepEqual(await readFile(file),saved)
})

test('无课表、无名单，拒绝把空匹配当成没有作业或扩大范围',async()=>{
  const {s,seen}=school(async()=>ok('暂无作业'))
  const result=await deadlines(s,'',90,now,config)
  assert.equal(result.total,0)
  assert.equal(result.complete,false)
  assert.deepEqual(seen,[endpoints.base,endpoints.courses])
  const single=await deadlines(s,'',90,now,{...config,course_names:['课程乙']})
  assert.equal(single.checked,1)
  await assert.rejects(deadlines(s,'',90,now,{course_names:['未知']}),/完整课程/)
})
test('本机名单按稳定标识匹配，跨学期需重选，明确的旧学期标签优先排除',()=>{
  const r={period:period(now),keys:[courseKey(courses[1])]}
  assert.equal(fromRoster([...courses].reverse(),r,now).selected[0].name,'课程乙')
  assert.equal(fromRoster(courses,r,Date.parse('2027-02-01T00:00+08:00')).selected.length,0)
  assert.equal(period(Date.parse('2027-01-31T23:59+08:00')),period(now))
  assert.equal(fromRoster([],r,now).missingCount,1)
  const v=matchTerm([{...courses[0],name:'课 2025-2026-2'},{...courses[1],name:'课 2026-2027第一学期'},courses[2]],
    {at:now,firstDate:null,schoolYear:'2026',semester:'1',maxWeek:1,unverifiedWeeks:[],names:['课 2025-2026-2','课程丙']})
  assert.equal(v.selected.length,2)
  assert.equal(v.otherTerms.length,1)
})
test('明确按课表匹配会查非当前周，短期内复用该课表',async()=>{
  const {s,seen}=school(async(u,_h,b)=>{
    assert.equal(u.href,endpoints.schedule)
    const week=new URLSearchParams(b).get('week')
    return ok(JSON.stringify({result:1,data:{curriculum:{schoolYear:2026,semester:1,currentWeek:1,maxWeek:2},
      lessonArray:week==='2'?[{name:'课程乙',dayOfWeek:1,beginNumber:1}]:[]}}))
  })
  for (let i=0;i<2;i++) {
    const v=JSON.stringify(await tools.list_courses.run(s,{scope:'timetable'}))
    assert.match(v,/"courses":\[\{"name":"课程乙"/)
  }
  assert.equal(seen.filter(x=>x===endpoints.schedule).length,2)
})
test('只查标题和状态不会打开预览，本学期名单不依赖课表，单课复用同一份列表',async()=>{
  const {s,seen}=school(async u=>u.pathname.endsWith('/list') ? ok(row(1)) : preview)
  s.cache.roster={period:period(Date.now()),keys:[courseKey(courses[0])]}
  const v=await tools.get_homework_deadlines.run(s,{include_deadlines:false})
  assert.match(JSON.stringify(v),/"previewsRead":0/)
  assert.equal(seen.length,4)
  const single=await tools.list_homework.run(s,{course:'课程甲'})
  assert.match(JSON.stringify(single),/"fromCache":true/)
  assert.equal(seen.length,4)
  assert.doesNotMatch(JSON.stringify(s.cache.data),/https|secret|workId/)
})
test('缓存命中不联网，跨截止时间重算过期；刷新、到期和状态变化精确失效',async()=>{
  let list=row(1)+row(2)
  const {s,seen}=school(async u=>u.pathname.endsWith('/list')?ok(list):preview)
  const read=(minutes:number,refresh=false)=>deadlines(s,'课程甲',90,now+minutes*minute,{refresh})
  const first=await read(0)
  assert.equal(first.stats.previewsRead,2)
  assert.equal(first.assignments[0].overdue,false)
  const calls=seen.length
  assert.equal((await read(6)).assignments[0].overdue,true)
  assert.equal(seen.length,calls)
  list=row(3)+row(1,'未交','rotated')+row(2,'已提交')
  const changed=await read(16)
  assert.deepEqual(changed.assignments.map(r=>r.title),['作业3','作业1'])
  assert.deepEqual(changed.stats,{listsRead:1,listsReused:0,previewsRead:1,previewsReused:1,added:1,changed:1})
  list=row(1,'打回')
  assert.equal((await read(32)).stats.previewsRead,1)
  assert.equal((await read(33,true)).stats.previewsRead,1)
  assert.equal((await read(400)).stats.previewsRead,1)
})
test('中断后不自动重试，显式续查只读剩余课程，结果保留之前的列表',async()=>{
  const ids:string[]=[]
  let block=true
  const {s,seen}=school(async u=>{
    const id=u.searchParams.get('courseId')!
    ids.push(id)
    return id==='2' && block ? limit : ok(row(+id))
  })
  const opts={...config,course_names:['课程甲','课程乙']}
  const a=await deadlines(s,'',90,now,opts)
  assert.equal(a.checked,1)
  assert.deepEqual(a.unchecked,['课程乙'])
  const calls=seen.length
  const paused=await deadlines(s,'',90,now+hour,{...opts,refresh:true})
  assert.equal(paused.resumeRequired,true)
  assert.equal(paused.assignments.length,1)
  assert.equal(seen.length,calls)
  block=false
  const b=await deadlines(s,'',90,now+hour,{...opts,resume:true})
  assert.equal(b.complete,true)
  assert.equal(b.resumed,true)
  assert.deepEqual(ids,['1','2','2'])
  assert.equal(b.assignments.length,2)
  assert.equal(s.cache.data.checkpoint,undefined)
})
test('详情中途验证时保留同课已查项，续查时复用预览',async()=>{
  let hit=false
  const ids:string[]=[]
  const {s}=school(async u=>{
    if (u.pathname.endsWith('/list')) return ok(row(1)+row(2))
    const id=u.searchParams.get('workId')!
    ids.push(id)
    if(id==='2'&&!hit){hit=true;return limit}
    return preview
  })
  const a=await deadlines(s,'课程甲',90,now)
  assert.equal(a.assignments.length,2)
  assert.equal(a.unknown,1)
  assert.equal(a.complete,false)
  const paused=await deadlines(s,'课程甲',90,now)
  assert.deepEqual(paused.assignments,a.assignments)
  const b=await deadlines(s,'课程甲',90,now+minute,{resume:true})
  assert.equal(b.complete,true)
  assert.deepEqual(ids,['1','2','2'])
})
test('并发写缓存互斥，失败后释放锁',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'xxt-lock-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'cache')
  await withLock(async()=>{await assert.rejects(withLock(async()=>1,path),/正在|正被/)},path)
  await assert.rejects(withLock(async()=>{throw Error('failed')},path))
  assert.deepEqual(await readdir(dir),[])
})
test('作业列表返回验证页时停止并加密保存中断记录，重启后不自动重试',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'xxt-stop-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'hw.dpapi'),binding='1'.repeat(64)
  const clock=Date.now()
  const a=school(async()=>ok('请完成验证'),new StudyCache(binding,file))
  const result=await deadlines(a.s,'课程甲',90,clock,config)
  assert.equal(result.resumeRequired,true)
  const b=school(async()=>ok('暂无作业'),await StudyCache.load(binding,file))
  const paused=await deadlines(b.s,'课程甲',90,clock+hour,config)
  assert.equal(paused.complete,false)
  assert.deepEqual(b.seen,[])
  const resumed=await deadlines(b.s,'课程甲',90,clock+hour,{...config,resume:true})
  assert.equal(resumed.complete,true)
  await b.s.cache.save()
  assert.equal((await StudyCache.load(binding,file)).data.checkpoint,undefined)
})
test('DPAPI 实际往返、重启、不同会话隔离、防篡改、缓存不含原始链接',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'xxt-cache-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'hw.dpapi'),binding='1'.repeat(64)
  const cache=new StudyCache(binding,file)
  const clock=Date.now()
  await saveRoster(join(dir,'term-v1.dpapi'),[courses[0]],clock)
  const {s}=school(async()=>ok(row(1)),cache)
  await deadlines(s,'课程甲',90,clock,config)
  const raw=await readFile(file)
  assert.equal(raw.includes('作业1'),false)
  assert.doesNotMatch(JSON.stringify(await readProtected(file)),/secret|https|workId/)
  const restored=await StudyCache.load(binding,file)
  const offline=school(async()=>{throw Error('offline')},restored)
  const b=await deadlines(offline.s,'',90,clock+minute,config)
  assert.deepEqual(offline.seen,[])
  assert.equal(b.assignments.length,1)
  assert.equal((await StudyCache.load('2'.repeat(64),file)).data.catalog,undefined)
  raw[raw.length-1]^=1
  await writeFile(file,raw)
  await assert.rejects(StudyCache.load(binding,file),/缓存无法验证/)
})
