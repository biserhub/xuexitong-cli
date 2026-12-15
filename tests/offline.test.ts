import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { allowOffline, clearOffline, offlineResult, publishOffline } from '../src/offline.ts'
import { readProtected } from '../src/security.ts'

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
  await assert.rejects(offlineResult(path,now+3*3600_000),/跨学期/)
  await assert.rejects(offlineResult(path,now-60_000),/过期/)
  await assert.rejects(offlineResult(path,now+24*3600_000),/过期/)
  await clearOffline(path)
  await assert.rejects(offlineResult(path,now),/没有可读/)
})
