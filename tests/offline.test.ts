import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { allowOffline, clearOffline, offlineResult, publishOffline, readSummary, snapshotOnly } from '../src/offline.ts'
import { readProtected } from '../src/security.ts'

test('默认本学期摘要读取快照，显式刷新、续查、其他范围和截止时间保持独立',()=>{
  const name='get_homework_deadlines'
  const args={include_deadlines:false,refresh:false}
  assert.equal(snapshotOnly(name,args),true)
  assert.equal(snapshotOnly(name,{include_deadlines:false}),true)
  assert.equal(snapshotOnly(name,{...args,scope:'current',horizon_days:90,resume:false}),true)
  for(const extra of [{refresh:true},{scope:'all'},{resume:true},{course:'测试'},
    {course_names:['甲']},{include_deadlines:true}]) assert.equal(snapshotOnly(name,{...args,...extra}),false)
  assert.equal(snapshotOnly(name,{}),false)
  assert.equal(snapshotOnly('list_courses',args),false)
})
test('没有清单时不报零作业，暂停原因优先于刷新建议',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'xxt-no-report-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'missing.dpapi')
  const missing=await readSummary('host',undefined,path)
  assert.equal(missing.source,'no_snapshot')
  assert.equal(missing.complete,false)
  assert.equal('assignments' in missing,false)
  const blocked=await readSummary('host','验证中断',path)
  assert.equal(blocked.refreshState,'paused')
  assert.equal(blocked.warning,'验证中断')
  assert.equal(blocked.resumeRequired,true)
  assert.equal((await readSummary('isolated',undefined,path)).refreshState,'requires_host')
})

test('离线清单只允许默认范围的未交摘要，不能代替刷新或其他查询',()=>{
  const name='get_homework_deadlines'
  assert.equal(allowOffline(name,{include_deadlines:false}),true)
  assert.equal(allowOffline(name,{}),true)
  for (const data of [{refresh:true},{resume:true},{scope:'all'},{course:'物理'},
    {include_deadlines:true},{horizon_days:1},{course_names:['物理']},{path:'file'}])
    assert.equal(allowOffline(name,data),false)
  assert.equal(allowOffline('list_courses',{}),false)
})
test('离线清单加密、最小字段、数据时间、过期和跨学期保护',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'xxt-offline-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'report.dpapi')
  const stamp='2027-01-31 22:00'
  const now=Date.parse('2027-01-31T22:00:00+08:00')
  const report={scope:'current',complete:true,includeDeadlines:false,listsComplete:true,
    checked:1,total:1,stopped:null,asOf:stamp,oldestListAsOf:stamp,
    term:{matchedBy:'本机确认名单',period:'2026-1',missingCount:0},
    cookie:'secret',assignments:[{course:'测试',title:'测试作业',listAsOf:stamp,status:'未交',url:'secret'}]}
  assert.ok(await publishOffline(report,path))
  for(const delta of [{complete:false},{scope:'all'},{checked:0},{stopped:'要求验证'},{includeDeadlines:true}])
    assert.equal(await publishOffline({...report,...delta},path),false)
  assert.equal((await readFile(path)).includes('测试作业'),false)
  assert.doesNotMatch(JSON.stringify(await readProtected(path)),/secret|cookie|url/)
  const data=await offlineResult(path,now+60_000)
  assert.equal(data.offline,true)
  assert.equal(data.liveVerified,false)
  assert.equal(data.complete,false)
  assert.equal(data.oldestListAsOf,stamp)
  const stopped=await readSummary('host','验证中断',path,now+60_000)
  assert.equal(stopped.ageMinutes,1)
  assert.equal(stopped.stopped,'验证中断')
  assert.equal(stopped.refreshState,'paused')
  assert.equal((await readSummary('host',undefined,path,now+60_000)).refreshState,'on_demand')
  await assert.rejects(offlineResult(path,now+3*3600_000),/跨学期/)
  await assert.rejects(offlineResult(path,now-60_000),/过期/)
  await assert.rejects(offlineResult(path,now+24*3600_000),/过期/)
  await clearOffline(path)
  await assert.rejects(offlineResult(path,now),/没有可读/)
})
